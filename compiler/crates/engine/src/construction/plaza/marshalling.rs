//! Fit vehicle stands and freight staging to the remaining hardstand and its approaches.
use super::{
    linework::{Lines, stand_number},
    *,
};
use superspec_geometry::clipping::{inset_profile, intersect_profiles, union_profiles};

struct Row {
    plot: usize,
    frame: Front,
    count: usize,
}

// Clearance envelopes for a 20-foot load and for a line of pallet loads.
const STAGING_SIZES: [[f64; 2]; 2] = [[7.25, 3.05], [5.2, 2.65]];
const APPROACH_RADIUS: f64 = 0.86;

struct Staging {
    frame: Front,
    width: f64,
    pavement: Plot,
    approach: V3,
    reversed: bool,
}

fn reached_from_road(plot: &Plot, road: &Plot) -> Vec<Plot> {
    union_profiles(road, plot)
        .iter()
        .flat_map(|region| inset_profile(region, APPROACH_RADIUS))
        .filter(|region| {
            intersect_profiles(region, road)
                .iter()
                .any(|part| surface_area(part) > 0.05)
        })
        .collect()
}

fn find_staging(
    plot: &Plot,
    road: &Plot,
    walls: &[Front],
    earlier: &[Staging],
    [length_m, width]: [f64; 2],
) -> Option<Staging> {
    let reachable = reached_from_road(plot, road);
    if reachable.is_empty() {
        return None;
    }
    let boundary = &plot[0];
    let mut edges: Vec<_> = boundary
        .iter()
        .zip(boundary.iter().cycle().skip(1))
        .map(|(&a, &b)| Front::between(a, b))
        .filter(|edge| {
            edge.span >= length_m + 1.8
                && walls
                    .iter()
                    .any(|wall| dot(wall.axis, edge.axis).abs() > 0.998)
        })
        .collect();
    edges.sort_by(|a, b| b.span.total_cmp(&a.span));
    for edge in edges.into_iter().take(16) {
        let usable = (edge.span - length_m - 0.36).min(240.);
        let steps = (usable / 0.65).ceil() as usize;
        for i in 0..=steps {
            let x = 0.18 + i as f64 * usable / steps as f64;
            let frame = Front {
                start: edge.at(x, 0.22),
                span: length_m,
                ..edge
            };
            let bay = frame.bounds(0., length_m, 0., width);
            if !fits(plot, frame.at(length_m / 2., width / 2.), 0.2) || !encloses(plot, &bay) {
                continue;
            }
            for (reversed, mouth, direction) in [(false, length_m, 1.), (true, 0., -1.)] {
                let approach = frame.at(mouth + direction * 1.05, width / 2.);
                let entry = [mouth - direction * 0.35, mouth + direction * 1.05];
                let opening = frame.bounds(
                    entry[0].min(entry[1]),
                    entry[0].max(entry[1]),
                    width / 2. - APPROACH_RADIUS,
                    width / 2. + APPROACH_RADIUS,
                );
                if !reachable.iter().any(|region| fits(region, approach, 0.))
                    || !encloses(plot, &opening)
                {
                    continue;
                }
                // Test the opening with the bay occupied. An empty painted pad
                // must not be the only way to reach this or another position.
                let pavement = vec![bay.clone()];
                let remainder = available_after_cut(vec![plot.clone()], &pavement);
                let connected = remainder
                    .iter()
                    .flat_map(|part| reached_from_road(part, road))
                    .collect::<Vec<_>>();
                let accessible = |p| connected.iter().any(|region| fits(region, p, 0.));
                if accessible(approach)
                    && earlier
                        .iter()
                        .filter(|bay| fits(plot, bay.approach, 0.))
                        .all(|bay| accessible(bay.approach))
                {
                    return Some(Staging {
                        frame,
                        width,
                        pavement,
                        approach,
                        reversed,
                    });
                }
            }
        }
    }
    None
}

fn head_hatch(f: Front, paint: &mut Lines, x: f64, width: f64) {
    let hatch = vec![f.bounds(x, x + 0.72, 0., width)];
    paint.stroke(&hatch, f.at(x + 0.66, 0.), f.at(x + 0.66, width), 0.12);
    let mut y = -0.72;
    while y < width {
        paint.stroke(&hatch, f.at(x, y), f.at(x + 0.72, y + 0.72), 0.10);
        y += 0.40;
    }
}

pub(super) struct Turnout {
    end: Front,
    mouth: f64,
    pavement: Plot,
}

impl Turnout {
    fn receiving_row(&self, plots: &[Plot], limit: usize) -> Option<Row> {
        let end = self.end;
        for count in (2..=limit).rev() {
            let width = count as f64 * 3.65;
            if width > end.span + 3. {
                continue;
            }
            for offset in [0., 1.8, -1.8, 3.6, -3.6] {
                let frame = Front {
                    start: end.at((end.span - width) * 0.5 + offset, self.mouth + 13.45),
                    axis: scale(normal(end.axis), -1.),
                    span: 13.,
                };
                let stand = frame.bounds(0., 13.3, 0., width);
                let aisle = frame.bounds(13.3, 18.2, 0., width);
                for (i, plot) in plots.iter().enumerate() {
                    if !encloses(plot, &stand) {
                        continue;
                    }
                    // The curved changing surface at the mouth is drivable on both sides.
                    let clear: f64 = [plot, &self.pavement]
                        .into_iter()
                        .flat_map(|p| intersect_profile(p, &aisle))
                        .map(|p| surface_area(&p))
                        .sum();
                    if clear >= area(&aisle).abs() - 0.005 {
                        return Some(Row {
                            plot: i,
                            frame,
                            count,
                        });
                    }
                }
            }
        }
        None
    }
}

impl Floor<'_> {
    pub(super) fn marshalling(
        &mut self,
        walls: &[Front],
        head: Option<&Turnout>,
        road: Option<&Road>,
        staging: bool,
    ) {
        let mut best = head.and_then(|turnout| turnout.receiving_row(&self.free, self.density + 2));
        for (plot_index, plot) in self.free.iter().enumerate() {
            if surface_area(plot) < 170. {
                continue;
            }
            let ring = &plot[0];
            for (&a, &b) in ring.iter().zip(ring.iter().cycle().skip(1)) {
                let edge = Front::between(a, b);
                if edge.span < 7.5 || !walls.iter().any(|w| dot(w.axis, edge.axis).abs() > 0.998) {
                    continue;
                }
                let max = ((edge.span - 0.7) / 3.65)
                    .floor()
                    .min((self.density + 2) as f64) as usize;
                for count in (2..=max).rev() {
                    if best.as_ref().is_some_and(|r| r.count >= count) {
                        break;
                    }
                    let extent = count as f64 * 3.65;
                    let slack = (edge.span - extent - 0.7).max(0.);
                    let steps = (slack / 1.5).ceil().clamp(1., 40.) as usize;
                    for x in (0..=steps).map(|i| 0.35 + slack * i as f64 / steps as f64) {
                        // Admit the entire block and a clear transverse access aisle together.
                        if encloses(plot, &edge.bounds(x, x + extent, 0.30, 18.9)) {
                            best = Some(Row {
                                plot: plot_index,
                                frame: Front {
                                    start: edge.at(x + extent, 0.45),
                                    axis: normal(edge.axis),
                                    span: 13.0,
                                },
                                count,
                            });
                            break;
                        }
                    }
                }
            }
        }
        let Some(row) = best else {
            if staging && let Some(road) = road {
                self.freight_staging(walls, road);
            }
            return;
        };
        let mut white = Lines::default();
        let mut amber = Lines::default();
        let plot = &self.free[row.plot];
        let f = row.frame;
        // The trailer row is a separate reinforced pour against its receiving frontage.
        // Run its joints in the direction of the rails, with their own finish and datum.
        let casting = intersect_profile(
            plot,
            &f.bounds(-0.48, 13.8, -0.26, row.count as f64 * 3.65 + 0.26),
        );
        let mut joints = Lines::default();
        for zone in &casting {
            joints.slab_grid(zone, f, [6.4, 3.65], 0.045);
        }
        for i in 0..row.count {
            let y = i as f64 * 3.65;
            let run: Vec<_> = (0..=18)
                .map(|k| {
                    let t = k as f64 / 18.;
                    f.at(1.1 + 11.8 * t, y + 1.82 + (t * t) * 0.18)
                })
                .collect();
            self.tire_wear.tire_sweep(plot, &run, 1.8);
            white.stroke(plot, f.at(0.40, y + 0.16), f.at(13., y + 0.16), 0.14);
            white.stroke(plot, f.at(0.40, y + 3.49), f.at(13., y + 3.49), 0.14);
            let stop = Front {
                start: f.at(0., y + 0.34),
                ..f
            };
            head_hatch(stop, &mut amber, 0.22, 2.97);
            stand_number(f, plot, &mut white, b'P', i + 1, [3.2, y + 1.12], 1.36);
        }
        for (i, zone) in casting.iter().enumerate() {
            self.occupy(zone);
            self.piece_aligned(
                &format!("marshalling/casting-{i}"),
                zone,
                0.004,
                0.004,
                "plaza-transfer-slab",
                f,
            );
        }
        joints.finish(self, "marshalling/joints", 0.007, "plaza-expansion-joint");
        amber.finish(self, "marshalling/head-stops", 0.010, "plaza-safety-paint");
        white.finish(
            self,
            "marshalling/stand-lines",
            0.011,
            "plaza-traffic-white",
        );
    }

    fn freight_staging(&mut self, walls: &[Front], road: &Road) {
        let road = vec![road.ring.clone()];
        let mut stands: Vec<Staging> = Vec::new();
        for _ in 0..self.density.min(3) {
            let Some(stand) = STAGING_SIZES.into_iter().find_map(|size| {
                self.free
                    .iter()
                    .filter(|plot| surface_area(plot) >= size[0] * size[1] + 4.)
                    .find_map(|plot| find_staging(plot, &road, walls, &stands, size))
            }) else {
                break;
            };
            self.occupy(&stand.pavement);
            stands.push(stand);
        }
        let mut white = Lines::default();
        let mut amber = Lines::default();
        for (i, stand) in stands.iter().enumerate() {
            let f = stand.frame;
            let width = stand.width;
            let pad = &stand.pavement;
            self.piece_aligned(
                &format!("staging/stand-{i}"),
                pad,
                0.004,
                0.004,
                "industrial-service-concrete",
                f,
            );
            for y in [0.13, width - 0.13] {
                white.stroke(pad, f.at(0.13, y), f.at(f.span - 0.13, y), 0.13);
            }
            // Orient the stencil and the hatched head together, facing the open end.
            let label = if stand.reversed {
                Front {
                    start: f.at(f.span, width),
                    axis: scale(f.axis, -1.),
                    ..f
                }
            } else {
                f
            };
            let stop = Front {
                start: label.at(0., 0.20),
                ..label
            };
            head_hatch(stop, &mut amber, 0.16, width - 0.40);
            stand_number(
                label,
                pad,
                &mut white,
                b'S',
                i + 1,
                [f.span - 1.45, (width - 0.95) / 2.],
                0.95,
            );
        }
        amber.finish(self, "staging/head-hatching", 0.010, "plaza-safety-paint");
        white.finish(self, "staging/stand-lines", 0.011, "plaza-traffic-white");
    }
}

impl Floor<'_> {
    /// A wing has a convex end wall and two reentrant shoulders. Set its
    /// turnout into the existing kerb and taper its mouth into the main yard.
    pub(super) fn turnout_ends(&mut self, ring: &[V3]) -> Option<Turnout> {
        let n = ring.len();
        let point = |i: usize| ring[i % n];
        let concave = |i: usize| {
            superspec_geometry::math::orient(point(i + n - 1), point(i), point(i + 1)) < -0.01
        };
        let mut made = 0;
        let mut turning_head = None;
        let mut wings: Vec<_> = (0..n).collect();
        wings.sort_by(|&a, &b| {
            length(sub(point(b), point(b + 1))).total_cmp(&length(sub(point(a), point(a + 1))))
        });
        for i in wings {
            if !concave(i + n - 1) || concave(i) || concave(i + 1) || !concave(i + 2) {
                continue;
            }
            let wall = Front::between(point(i), point(i + 1));
            if wall.span < 8. {
                continue;
            }
            let depth = dot(sub(point(i + n - 1), wall.start), normal(wall.axis))
                .min(dot(sub(point(i + 2), wall.start), normal(wall.axis)));
            if depth < 4. || wall.span > 2.65 * depth {
                continue;
            }
            let limit = (depth + 3.2).min(18.);
            let mut outline = vec![wall.at(-2., 0.), wall.at(wall.span + 2., 0.)];
            for k in 0..=12 {
                let t = k as f64 / 12.;
                let along = (wall.span + 2.) - (wall.span + 4.) * t;
                let mouth = limit + 2.8 * (4. * t * (1. - t));
                outline.push(wall.at(along, mouth));
            }
            let Some(pocket) = self
                .cuts(&outline)
                .into_iter()
                .max_by(|a, b| surface_area(a).total_cmp(&surface_area(b)))
            else {
                continue;
            };
            if surface_area(&pocket) < 22. {
                continue;
            }
            let id = format!("turnout-{made}");
            // The wider wing is the turning head. A second, narrower wing remains
            // in the main concrete field, with a kerb-end exclusion for vehicles.
            if made == 0 {
                let radius = (0.34 * wall.span).min(limit * 0.58);
                let arc: Vec<_> = (0..=32)
                    .map(|k| {
                        let angle = std::f64::consts::PI * k as f64 / 32.;
                        wall.at(
                            wall.span * 0.5 + radius * superspec_geometry::math::cos(angle),
                            limit + 0.4 - radius * superspec_geometry::math::sin(angle),
                        )
                    })
                    .collect();
                self.tire_wear.tire_sweep(&pocket, &arc, 1.75);
                turning_head = Some(Turnout {
                    end: wall,
                    mouth: limit + 2.8,
                    pavement: pocket.clone(),
                });
                self.occupy(&pocket);
                self.piece_aligned(
                    &format!("{id}/surface"),
                    &pocket,
                    0.003,
                    0.003,
                    "plaza-traffic-asphalt",
                    wall,
                );
            }
            let mut yellow = Lines::default();
            let mut white = Lines::default();
            let inset = superspec_geometry::clipping::inset_profile(&pocket, 0.25);
            for inset_plot in &inset {
                let silhouette = &inset_plot[0];
                let depth_at = |p: V3| dot(sub(p, wall.start), normal(wall.axis));
                let head = silhouette
                    .iter()
                    .copied()
                    .map(depth_at)
                    .fold(f64::INFINITY, f64::min);
                let exclusion = wall.bounds(-2., wall.span * 0.49, head, head + 2.2);
                for wedge in intersect_profile(inset_plot, &exclusion) {
                    for (a, b) in wedge[0].iter().zip(wedge[0].iter().cycle().skip(1)) {
                        yellow.stroke(&wedge, *a, *b, 0.18);
                    }
                    for k in 0..((wall.span / 0.72).ceil() as usize).min(60) {
                        let x = k as f64 * 0.72 - 2.;
                        yellow.stroke(&wedge, wall.at(x, head), wall.at(x + 2.2, head + 2.2), 0.17);
                    }
                }
                for (&a, &b) in silhouette.iter().zip(silhouette.iter().cycle().skip(1)) {
                    let edge = Front::between(a, b);
                    if depth_at(a).max(depth_at(b)) > limit - 0.7 || edge.span < 2. {
                        continue;
                    }
                    white.stroke(&pocket, a, b, 0.10);
                }
            }
            yellow.finish(
                self,
                &format!("{id}/kerb-exclusion"),
                0.009,
                "plaza-safety-paint",
            );
            white.finish(self, &format!("{id}/edge"), 0.008, "plaza-traffic-white");
            made += 1;
            if made == 2 {
                break;
            }
        }
        turning_head
    }
}
