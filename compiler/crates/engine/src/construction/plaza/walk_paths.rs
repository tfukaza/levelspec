//! Lay out a centerline graph, then draw its connected surface and edge paint.
use super::curves::{Bend, CURB_CHORD_ERROR};
use super::traffic::AISLE_HALF;
use super::*;
use superspec_geometry::{
    clipping::{fillet_profile, inset_profile, intersect_profiles, union_solid_rings},
    math::{cos, sin},
};

const CORNER_RADIUS: f64 = 0.42;
const WALK_BEND_RADIUS: f64 = 2.6;

#[derive(Clone, Copy)]
struct PathNode {
    position: V3,
    half_width: f64,
}

#[derive(Default)]
struct Network {
    nodes: Vec<PathNode>,
    edges: Vec<[usize; 2]>,
}

struct Connection {
    edge: usize,
    depth: f64,
    lateral: f64,
    junction: PathNode,
}

#[derive(Default)]
pub(super) struct WalkPaths {
    pub(super) surface: Vec<Plot>,
    pub(super) edge_paint: Vec<Plot>,
    junctions: Vec<V3>,
}

fn sweep(a: PathNode, b: PathNode) -> Vec<V3> {
    let axis = normal(Front::between(a.position, b.position).axis);
    let along = |p: PathNode, side| add(p.position, scale(axis, side * p.half_width));
    vec![along(a, -1.), along(b, -1.), along(b, 1.), along(a, 1.)]
}

fn fits_ribbon(points: &[V3], plot: &Plot) -> bool {
    points
        .iter()
        .all(|&point| fits(plot, point, AISLE_HALF + 0.02))
}

fn rounded_loop(boundary: &[V3], site: &Plot, free: &[Plot]) -> Vec<V3> {
    let mut sample_budget =
        (superspec_geometry::profile::MAX_PROFILE_VERTICES / 4).saturating_sub(boundary.len());
    let mut centerline = Vec::new();
    for (i, &corner) in boundary.iter().enumerate() {
        let before = boundary[(i + boundary.len() - 1) % boundary.len()];
        let after = boundary[(i + 1) % boundary.len()];
        let bend = Bend::at(before, corner, after);
        let radius = WALK_BEND_RADIUS.min(bend.radius_limit(0.43));
        let arc = [radius, radius * 0.75, radius * 0.55]
            .into_iter()
            .find_map(|radius| {
                if bend.turn.abs() < std::f64::consts::PI / 24. || radius < AISLE_HALF + 0.20 {
                    return None;
                }
                let arc = bend.sample(radius, AISLE_HALF, sample_budget)?;
                let [first, last] = [arc[0], *arc.last().unwrap()];
                let original = [
                    first,
                    lerp(first, corner, 0.5),
                    corner,
                    lerp(corner, last, 0.5),
                    last,
                ];
                // Preserve usable width where a walk already clears a reservation.
                // A route already aimed into a road opening can still be clipped there.
                if fits_ribbon(&arc, site)
                    && !free
                        .iter()
                        .any(|plot| fits_ribbon(&original, plot) && !fits_ribbon(&arc, plot))
                {
                    Some(arc)
                } else {
                    None
                }
            });
        if let Some(arc) = arc {
            sample_budget -= arc.len() - 1;
            centerline.extend(arc);
        } else {
            centerline.push(corner);
        }
    }
    centerline
}

fn through_frontage(ring: &[V3], gates: &[V3]) -> Vec<V3> {
    let mut guide = ring.to_vec();
    while guide.len() >= 6 {
        let count = guide.len();
        let pocket = (0..count).find_map(|start| {
            let at = |step| guide[(start + step) % count];
            let front = Front::between(at(0), at(1));
            let across = normal(front.axis);
            for step in 2..count - 2 {
                let point = sub(at(step), front.start);
                let inset = dot(point, across);
                if inset > 0.002
                    || inset < -WALK_BEND_RADIUS - AISLE_HALF
                    || dot(point, front.axis) > front.span + 2. * WALK_BEND_RADIUS
                    || gates
                        .iter()
                        .any(|&p| distance_to(p, at(step - 1), at(step)) < 0.002)
                {
                    break;
                }
                let next = Front::between(at(step), at(step + 1));
                if inset.abs() < 0.002 && dot(front.axis, next.axis) > 0.9999 {
                    // The two arms share a frontage. Keep its walking line
                    // straight through a small outward planting or service bay.
                    return Some((start, step));
                }
            }
            None
        });
        let Some((start, end)) = pocket else { break };
        guide.rotate_left(start);
        guide.drain(1..=end);
    }
    guide
}

impl Network {
    fn add_node(&mut self, position: V3, half_width: f64) -> usize {
        let id = self.nodes.len();
        self.nodes.push(PathNode {
            position,
            half_width,
        });
        id
    }

    fn add_loop(&mut self, ring: Vec<V3>) {
        let first = self.nodes.len();
        for point in ring {
            self.add_node(point, AISLE_HALF);
        }
        let last = self.nodes.len() - 1;
        self.edges.extend((first..last).map(|n| [n, n + 1]));
        self.edges.push([last, first]);
    }

    fn connect_gate(&mut self, gate: &[V3], wall: Front, aisle: f64, free: &[Plot]) -> Option<V3> {
        let inward = normal(wall.axis);
        let project = |p| dot(sub(p, wall.start), wall.axis).clamp(0., wall.span);
        let [a, b] = [project(gate[0]), project(gate[1])];
        let half_width = (a - b).abs() * 0.5;
        if half_width <= 0.001 {
            return None;
        }
        let position = wall.at((a + b) * 0.5, 0.);
        let end = PathNode {
            position,
            half_width,
        };

        // Join the exact opening to a reachable centerline edge. Splitting that
        // edge creates the shared node at which the approach and perimeter meet.
        let (connection, approach) = self
            .connections(position, wall, aisle)
            .into_iter()
            .find_map(|candidate| {
                let run = (candidate.depth * 0.4).min(0.85);
                // Linear interpolation of this cubic has error at most
                // max(|offset''|) / (8 * count²), with max(|offset''|) = 6 * |lateral|.
                let count = (0.75 * candidate.lateral.abs() / CURB_CHORD_ERROR)
                    .sqrt()
                    .ceil()
                    .clamp(1., 96.) as u32;
                let mut points = vec![end];
                points.extend((0..=count).map(|i| {
                    let t = f64::from(i) / f64::from(count);
                    let offset = candidate.lateral * t * t * (3. - 2. * t);
                    let depth = run + (candidate.depth - run) * t;
                    PathNode {
                        position: add(
                            position,
                            add(scale(inward, depth), scale(wall.axis, offset)),
                        ),
                        half_width: end.half_width
                            + t * (candidate.junction.half_width - end.half_width),
                    }
                }));
                let landing: Vec<_> = points
                    .windows(2)
                    .map(|pair| sweep(pair[0], pair[1]))
                    .collect();
                free.iter()
                    .any(|plot| landing.iter().all(|face| encloses(plot, face)))
                    .then_some((candidate, points))
            })?;
        let [a, b] = self.edges[connection.edge];
        let target = if length(sub(connection.junction.position, self.nodes[a].position)) < 0.001 {
            a
        } else if length(sub(connection.junction.position, self.nodes[b].position)) < 0.001 {
            b
        } else {
            let id = self.add_node(connection.junction.position, connection.junction.half_width);
            self.edges[connection.edge] = [a, id];
            self.edges.push([id, b]);
            id
        };
        // Extend both edges of the ribbon past the slab so the seam stays open.
        let mut last = self.add_node(add(position, scale(inward, -1.0)), half_width);
        for node in &approach[1..approach.len() - 1] {
            let next = self.add_node(node.position, node.half_width);
            self.edges.push([last, next]);
            last = next;
        }
        self.edges.push([last, target]);
        Some(self.nodes[target].position)
    }

    fn connections(&self, origin: V3, wall: Front, aisle: f64) -> Vec<Connection> {
        let inward = normal(wall.axis);
        let mut targets = Vec::new();
        for (edge, &[a, b]) in self.edges.iter().enumerate() {
            let [a, b] = [self.nodes[a], self.nodes[b]];
            let a_from_gate = sub(a.position, origin);
            let axis = sub(b.position, a.position);
            let normal_hit = -dot(a_from_gate, wall.axis) / dot(axis, wall.axis);
            // On skew parcels the seam normal may miss the inset walk.
            // A nearby point can still be reached with a tangent entry.
            let projected = dot(sub(scale(inward, aisle), a_from_gate), axis) / dot(axis, axis);
            for station in [normal_hit, projected.clamp(0., 1.), 0., 1.] {
                if !(0. ..=1.).contains(&station) {
                    continue;
                }
                let position = lerp(a.position, b.position, station);
                let sightline = sub(position, origin);
                let depth = dot(sightline, inward);
                let lateral = dot(sightline, wall.axis);
                if depth <= 0.05 || lateral.abs() > (depth * 0.85).max(0.12) {
                    continue;
                }
                targets.push(Connection {
                    edge,
                    depth,
                    lateral,
                    junction: PathNode {
                        position,
                        half_width: a.half_width + station * (b.half_width - a.half_width),
                    },
                });
            }
        }
        targets.sort_by(|a, b| {
            (a.depth + 1.55 * a.lateral.abs()).total_cmp(&(b.depth + 1.55 * b.lateral.abs()))
        });
        targets
    }

    fn footprint(self) -> Vec<Plot> {
        let mut rays = vec![Vec::new(); self.nodes.len()];
        let mut pieces = Vec::with_capacity(self.edges.len() + self.nodes.len());
        for &[a, b] in &self.edges {
            let [u, v] = [self.nodes[a], self.nodes[b]];
            if length(sub(u.position, v.position)) < 0.00001 {
                continue;
            }
            let axis = Front::between(u.position, v.position).axis;
            rays[a].push(axis);
            rays[b].push(scale(axis, -1.));
        }
        let mut offsets = Vec::with_capacity(self.nodes.len());
        for (ray, node) in rays.into_iter().zip(&self.nodes) {
            // Arc samples share the same cross-section on both adjoining spans.
            // Reserve the larger circular pad for branches and constrained turns.
            if let [a, b] = ray.as_slice()
                && dot(*a, *b) < -0.94
                && let Ok(axis) = unit(sub(*a, *b))
            {
                let offset = normal(axis);
                offsets.push(Some(scale(offset, node.half_width / dot(axis, *a))));
                continue;
            }
            offsets.push(None);
            if ray.len() >= 2 {
                let circle = (0..64)
                    .map(|k| {
                        let angle = std::f64::consts::TAU * f64::from(k) / 64.;
                        add(
                            node.position,
                            scale([cos(angle), sin(angle), 0.], node.half_width),
                        )
                    })
                    .collect();
                pieces.push(circle);
            }
        }
        for [a, b] in self.edges {
            let [u, v] = [self.nodes[a], self.nodes[b]];
            if length(sub(u.position, v.position)) < 0.00001 {
                continue;
            }
            let left = normal(Front::between(u.position, v.position).axis);
            let edge_offset = |node: usize| {
                offsets[node].map_or_else(
                    || scale(left, self.nodes[node].half_width),
                    |offset| {
                        if dot(offset, left) < 0. {
                            scale(offset, -1.)
                        } else {
                            offset
                        }
                    },
                )
            };
            let [start, end] = [edge_offset(a), edge_offset(b)];
            pieces.push(vec![
                sub(u.position, start),
                sub(v.position, end),
                add(v.position, end),
                add(u.position, start),
            ]);
        }
        union_solid_rings(pieces)
            .into_iter()
            .flat_map(|region| fillet_profile(&region, CORNER_RADIUS))
            .collect()
    }
}

fn fitted(regions: &[Plot], free: &[Plot], minimum: f64) -> Vec<Plot> {
    regions
        .iter()
        .flat_map(|outline| {
            free.iter()
                .flat_map(|plot| intersect_profiles(outline, plot))
        })
        .filter(|plot| surface_area(plot) >= minimum)
        .collect()
}

impl WalkPaths {
    pub(super) fn fit(ring: &[V3], aisle: f64, gates: &[V3], free: &[Plot]) -> Self {
        let mut graph = Network::default();
        let site = vec![ring.to_vec()];
        let guide = through_frontage(ring, gates);
        for inner in inset_profile(&[guide], aisle) {
            for boundary in inner {
                graph.add_loop(rounded_loop(&boundary, &site, free));
            }
        }
        let mut junctions = Vec::new();
        for gate in gates.chunks_exact(2) {
            let Some((&a, &b)) = ring
                .iter()
                .zip(ring.iter().cycle().skip(1))
                .find(|&(&a, &b)| gate.iter().all(|&p| distance_to(p, a, b) < 0.002))
            else {
                continue;
            };
            junctions.extend(graph.connect_gate(gate, Front::between(a, b), aisle, free));
        }
        let outline = graph.footprint();
        let mut paint = Vec::new();
        for plot in &outline {
            let mut border = inset_profile(plot, 0.095);
            for interior in inset_profile(plot, 0.155) {
                border = border
                    .into_iter()
                    .flat_map(|edge| difference_profile(&edge, &interior))
                    .collect();
            }
            paint.extend(border);
        }
        let surface = fitted(&outline, free, 1.);
        Self {
            edge_paint: fitted(&paint, &surface, 0.0005),
            surface,
            junctions,
        }
    }

    pub(super) fn clear_of_junctions(&self, point: V3) -> bool {
        self.junctions.iter().all(|&p| length(sub(p, point)) > 1.8)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn covers(plots: &[Plot], point: V3) -> bool {
        plots.iter().any(|plot| fits(plot, point, 0.))
    }

    #[test]
    fn a_straight_frontage_passes_a_short_outward_plot_without_moving_its_gate() {
        let ring = [
            [0., 0., 0.],
            [18., 0., 0.],
            [18., 20., 0.],
            [0., 20., 0.],
            [0., 14., 0.],
            [-3., 14., 0.],
            [-3., 10., 0.],
            [0., 10., 0.],
        ];
        let straight = through_frontage(&ring, &[]);
        assert_eq!(straight.len(), 4);
        assert!(straight.iter().all(|p| p[0] >= 0.));
        let gate = [[-3., 11.2, 0.], [-3., 12.64, 0.]];
        assert_eq!(through_frontage(&ring, &gate), ring);
    }

    #[test]
    fn a_bend_does_not_gain_radius_at_the_expense_of_an_open_walk_width() {
        let site = vec![vec![
            [0., 0., 0.],
            [30., 0., 0.],
            [30., 20., 0.],
            [0., 20., 0.],
        ]];
        let mask = vec![vec![
            [24.9, 3.61, 0.],
            [26.38, 3.61, 0.],
            [26.38, 5., 0.],
            [24.9, 5., 0.],
        ]];
        let free = difference_profile(&site, &mask);
        let original = [
            [2.865, 2.865, 0.],
            [27.135, 2.865, 0.],
            [27.135, 17.135, 0.],
            [2.865, 17.135, 0.],
        ];
        let path = rounded_loop(&original, &site, &free);
        assert!(path.contains(&original[1]));
        assert!(fits_ribbon(&path, &free[0]));
    }

    #[test]
    fn a_perimeter_bend_uses_a_tangent_arc_at_walkway_scale() {
        let site = vec![vec![
            [0., 0., 0.],
            [30., 0., 0.],
            [30., 20., 0.],
            [0., 20., 0.],
        ]];
        let corners = [[3., 3., 0.], [27., 3., 0.], [27., 17., 0.], [3., 17., 0.]];
        let path = rounded_loop(&corners, &site, std::slice::from_ref(&site));
        assert!(!path.contains(&corners[1]));
        let corner: Vec<_> = path
            .iter()
            .filter(|p| p[0] >= 24.4 && p[1] <= 5.6)
            .collect();
        assert!(corner.len() >= 45);
        for &p in corner {
            assert!((length(sub(p, [24.4, 5.6, 0.])) - 2.6).abs() < 1e-8);
        }
    }

    #[test]
    fn skew_gate_keeps_both_shoulders_and_paint_registered_through_the_seam() {
        let west = vec![[0., 0., 0.], [40., 0., 0.], [48., 40., 0.], [0., 40., 0.]];
        let east = vec![[40., 0., 0.], [80., 0., 0.], [80., 40., 0.], [48., 40., 0.]];
        let gate = [40.56, 2.8, 0.];
        let tangent = unit([0.2, 1., 0.]).unwrap();
        let bounds = [-0.735, 0.735].map(|x| add(gate, scale(tangent, x)));
        for (ring, sign) in [(west, 1.), (east, -1.)] {
            let walk = WalkPaths::fit(&ring, 4.3, &bounds, &[vec![ring.clone()]]);
            assert_eq!(
                walk.surface.len(),
                1,
                "the gate and the perimeter are one surface"
            );
            for depth in [0.02, 0.4, 0.7] {
                let center = add(gate, scale(normal(tangent), depth * sign));
                assert!(covers(&walk.surface, center));
                assert!(!covers(&walk.edge_paint, center));
                for offset in [-0.61, 0.61] {
                    let edge = add(center, scale(tangent, offset));
                    assert!(covers(&walk.surface, edge));
                    assert!(covers(&walk.edge_paint, edge));
                }
            }
        }
    }

    #[test]
    fn tee_blends_the_inner_corner_without_painting_across_through_traffic() {
        let ring = vec![[0., 0., 0.], [30., 0., 0.], [30., 20., 0.], [0., 20., 0.]];
        let walk = WalkPaths::fit(
            &ring,
            3.,
            &[[30., 9.28, 0.], [30., 10.72, 0.]],
            &[vec![ring.clone()]],
        );
        assert_eq!(walk.surface.len(), 1);
        assert!(covers(&walk.surface, [27.80, 10.80, 0.]));
        assert!(!covers(&walk.surface, [28.18, 11.18, 0.]));
        for x in [26.9, 27.1, 27.7, 28.2, 29.8] {
            assert!(!covers(&walk.edge_paint, [x, 10., 0.]));
        }
    }
}
