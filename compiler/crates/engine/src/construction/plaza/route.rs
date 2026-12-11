//! Meter-width corridors join authored gates; cap endpoints lie on their actual boundary edges.
use super::curves::Bend;
use super::*;
use std::f64::consts::PI;
use std::ops::{Range, RangeInclusive};
use superspec_geometry::{
    clipping::intersect_profile,
    math::{crossing, inside, orient},
};

pub(super) fn distance_to(p: V3, a: V3, b: V3) -> f64 {
    length(sub(p, nearest_on_segment(p, a, b)))
}

fn nearest_on_segment(p: V3, a: V3, b: V3) -> V3 {
    let d = sub(b, a);
    let t = (dot(sub(p, a), d) / dot(d, d)).clamp(0., 1.);
    add(a, scale(d, t))
}

fn walls(ring: &[V3]) -> impl Iterator<Item = (V3, V3)> + '_ {
    ring.iter()
        .copied()
        .zip(ring.iter().copied().cycle().skip(1))
        .take(ring.len())
}

fn segment_fits(
    a: V3,
    b: V3,
    ring: &[V3],
    half: f64,
    gate_edges: [usize; 2],
    gates: &[V3],
) -> bool {
    if !inside(lerp(a, b, 0.5), ring) {
        return false;
    }
    walls(ring).enumerate().all(|(i, (p, q))| {
        if crossing(a, b, p, q) {
            return false;
        }
        if gate_edges
            .iter()
            .zip(gates)
            .any(|(&e, &g)| e == i && (a == g || b == g))
        {
            return true;
        }
        [
            distance_to(a, p, q),
            distance_to(b, p, q),
            distance_to(p, a, b),
            distance_to(q, a, b),
        ]
        .into_iter()
        .all(|d| d >= half - 0.001)
    })
}

fn guide(ring: &[V3], gates: &[V3], edges: [usize; 2], half: f64) -> Option<Vec<V3>> {
    let clear = |a, b| segment_fits(a, b, ring, half, edges, gates);
    if clear(gates[0], gates[1]) {
        return Some(gates.to_vec());
    }
    // A sufficient-clearance visibility graph through the inside offsets of reflex corners.
    let mut guides = gates.to_vec();
    for i in 0..ring.len() {
        let (a, b, c) = (
            ring[(i + ring.len() - 1) % ring.len()],
            ring[i],
            ring[(i + 1) % ring.len()],
        );
        if orient(a, b, c) >= -0.0001 {
            continue;
        }
        let before = normal(unit(sub(b, a)).ok()?);
        let after = normal(unit(sub(c, b)).ok()?);
        let miter = scale(
            add(before, after),
            (half + 0.4) / (1. + dot(before, after)).max(0.04),
        );
        let p = add(b, miter);
        if inside(p, ring) && guides.len() < 66 {
            guides.push(p);
        }
    }
    let mut lengths = vec![f64::INFINITY; guides.len()];
    let mut preceding = vec![0; guides.len()];
    let mut visited = vec![false; guides.len()];
    lengths[0] = 0.;
    loop {
        let i = (0..guides.len())
            .filter(|&i| !visited[i] && lengths[i].is_finite())
            .min_by(|&i, &j| lengths[i].total_cmp(&lengths[j]))?;
        if i == 1 {
            break;
        }
        visited[i] = true;
        for j in 0..guides.len() {
            let trial = lengths[i] + length(sub(guides[i], guides[j]));
            if !visited[j] && trial < lengths[j] && clear(guides[i], guides[j]) {
                lengths[j] = trial;
                preceding[j] = i;
            }
        }
    }
    let mut path = vec![gates[1]];
    let mut i = 1;
    while i != 0 {
        i = preceding[i];
        path.push(guides[i]);
    }
    path.reverse();
    Some(path)
}

const NO_CLEAR_ROUTE: &str = "The crossing cannot maintain its width within this parcel. Move the gates away from corners, narrow path-width, or supply an interior centerline.";
const MAX_CENTERLINE_POINTS: usize = superspec_geometry::profile::MAX_PROFILE_VERTICES / 2;

pub(super) struct Road {
    points: Vec<V3>,
    pub left: Vec<V3>,
    pub right: Vec<V3>,
    pub ring: Vec<V3>,
    pub edge_paint: [Vec<V3>; 2],
    pub continues_at_exit: bool,
    pub sidewalks: [Vec<Plot>; 2],
}

pub(super) fn road(source: &Node, ring: &[V3], width: f64) -> Result<Road, Diagnostic> {
    let fail = || source.fail("AML_FLOOR", NO_CLEAR_ROUTE);
    let mut gates = source.points("gates");
    if gates.len() != 2 {
        return Err(fail());
    }
    let mut explicit = source.points("centerline");
    let gate_span = if explicit.is_empty() {
        None
    } else {
        let start = explicit
            .iter()
            .position(|p| p == &gates[0])
            .ok_or_else(fail)?;
        let end = explicit
            .iter()
            .position(|p| p == &gates[1])
            .ok_or_else(fail)?;
        if start >= end {
            return Err(fail());
        }
        Some(start..=end)
    };
    let mut gate_edges = [0; 2];
    for (slot, gate) in gates.iter_mut().enumerate() {
        gate_edges[slot] = walls(ring)
            .position(|(a, b)| distance_to(*gate, a, b) < 0.002)
            .ok_or_else(|| {
                source.fail("AML_FLOOR", "Each crossing gate must lie on a parcel edge.")
            })?;
        let e = gate_edges[slot];
        // AML normalizes survey points and gates separately to millimetres. A
        // collinear gate on a diagonal may therefore arrive slightly off its edge.
        *gate = nearest_on_segment(*gate, ring[e], ring[(e + 1) % ring.len()]);
    }
    if let Some(span) = gate_span {
        explicit[*span.start()] = gates[0];
        explicit[*span.end()] = gates[1];
        let continues = [*span.start() > 0, *span.end() < explicit.len() - 1];
        let reach = if source.text("use") == Some("road") {
            width + sidewalk_width(source, 0).max(sidewalk_width(source, 1))
        } else {
            width
        };
        let corners = interior_corners(&explicit, &span, continues, reach);
        let rounded = fillets(ring, &explicit, width, true, corners);
        let surveyed = ribbon(source, ring, width, gate_edges, explicit, Some(span))?;
        if let Some(rounded) = rounded
            && let Some(start) = rounded.iter().position(|p| *p == gates[0])
            && let Some(end) = rounded.iter().rposition(|p| *p == gates[1])
            && let Ok(fitted) = ribbon(source, ring, width, gate_edges, rounded, Some(start..=end))
            && surveyed.same_gate_caps(&fitted, continues)
        {
            return Ok(fitted);
        }
        return Ok(surveyed);
    }
    if let Ok(road) = ribbon(source, ring, width, gate_edges, gates.clone(), None) {
        return Ok(road);
    }
    let path = guide(ring, &gates, gate_edges, width / 2.).ok_or_else(fail)?;
    if let Some(rounded) = fillets(ring, &path, width, false, 1..path.len() - 1)
        && let Ok(fitted) = ribbon(source, ring, width, gate_edges, rounded, None)
    {
        return Ok(fitted);
    }
    ribbon(source, ring, width, gate_edges, path, None)
}

fn interior_corners(
    path: &[V3],
    gates: &RangeInclusive<usize>,
    continues: [bool; 2],
    width: f64,
) -> Range<usize> {
    let mut from = *gates.start() + 1;
    let mut to = *gates.end();
    // Adjacent parcels carry the same original survey through the seam. Keep
    // the curbs in that approach on their original chords, including the
    // neighbor of the first corner eligible for rounding.
    if continues[0] {
        let mut clear = 2. * width;
        while from < to && clear > 0. {
            clear -= length(sub(path[from], path[from - 1]));
            from += 1;
        }
    }
    if continues[1] {
        let mut clear = 2. * width;
        while from < to && clear > 0. {
            clear -= length(sub(path[to], path[to - 1]));
            to -= 1;
        }
    }
    from..to
}

fn fillets(
    ring: &[V3],
    path: &[V3],
    width: f64,
    surveyed: bool,
    corners: Range<usize>,
) -> Option<Vec<V3>> {
    let half = width / 2.;
    let minimum_radius = half + 0.10;
    let mut remaining = MAX_CENTERLINE_POINTS.checked_sub(path.len())?;
    let mut rounded = vec![path[0]];
    for (index, bend) in path.windows(3).enumerate() {
        if !corners.contains(&(index + 1)) {
            rounded.push(bend[1]);
            continue;
        }
        let curve = Bend::at(bend[0], bend[1], bend[2]);
        // Small direction changes between closely surveyed stations already
        // describe a bend at the input's available precision.
        let min_turn = if surveyed && curve.run() < (width * 0.2).min(0.6) {
            PI / 6.
        } else {
            PI / 45.
        };
        if curve.turn.abs() < min_turn {
            rounded.push(bend[1]);
            continue;
        }
        // Two neighbouring fillets can share the same leg. Each keeps at
        // least half of that leg available to its neighbour or gate.
        let mut radius = (width * 1.7).min(curve.radius_limit(0.43));
        let mut fitted = false;
        while radius >= minimum_radius {
            if let Some(arc) = curve.sample(radius, half, remaining)
                && arc
                    .windows(2)
                    .all(|s| segment_fits(s[0], s[1], ring, half, [0; 2], &[]))
            {
                remaining -= arc.len() - 1;
                rounded.extend(arc);
                fitted = true;
                break;
            }
            if radius <= minimum_radius {
                break;
            }
            radius = minimum_radius.max(radius * 0.65);
        }
        if !fitted {
            rounded.push(bend[1]);
        }
    }
    rounded.push(*path.last()?);
    (rounded.len() > path.len()).then_some(rounded)
}

fn ribbon(
    source: &Node,
    ring: &[V3],
    width: f64,
    gate_edges: [usize; 2],
    path: Vec<V3>,
    gate_span: Option<RangeInclusive<usize>>,
) -> Result<Road, Diagnostic> {
    let fail = || source.fail("AML_FLOOR", NO_CLEAR_ROUTE);
    if !(2..=MAX_CENTERLINE_POINTS).contains(&path.len()) {
        return Err(source.fail(
            "AML_FLOOR",
            format!("A plaza centerline needs 2–{MAX_CENTERLINE_POINTS} points."),
        ));
    }
    let gate_span = gate_span.unwrap_or(0..=path.len() - 1);
    let continues = [*gate_span.start() > 0, *gate_span.end() < path.len() - 1];
    let shares_gate = continues.contains(&true);
    let bad_extension = || {
        source.fail("AML_FLOOR", "A shared gate needs a centerline continuation beyond the gate edge, long enough to cut both curbs.")
    };
    let mut shared_walls = [None; 2];
    for slot in (0..2).filter(|&slot| continues[slot]) {
        let e = gate_edges[slot];
        let wall = [ring[e], ring[(e + 1) % ring.len()]];
        let (gate, extension) = if slot == 0 {
            (path[*gate_span.start()], &path[..*gate_span.start()])
        } else {
            (path[*gate_span.end()], &path[*gate_span.end() + 1..])
        };
        if extension.iter().any(|&p| orient(wall[0], wall[1], p) >= 0.) {
            return Err(bad_extension());
        }
        shared_walls[slot] = Some((wall, gate));
    }
    // A shared gate must carry the centerline directly into the parcel.
    let local_gates = [path[*gate_span.start()], path[*gate_span.end()]];
    if shares_gate
        && path[gate_span.clone()].windows(2).any(|s| {
            !inside(lerp(s[0], s[1], 0.5), ring)
                || walls(ring).enumerate().any(|(i, (a, b))| {
                    // The gate was projected onto its own wall. Roundoff
                    // must not turn that endpoint contact into a crossing.
                    !gate_edges
                        .iter()
                        .zip(local_gates)
                        .any(|(&edge, gate)| edge == i && s.contains(&gate))
                        && crossing(s[0], s[1], a, b)
                })
        })
    {
        return Err(fail());
    }
    let directions: Vec<_> = path
        .windows(2)
        .map(|s| unit(sub(s[1], s[0])).map_err(|_| fail()))
        .collect::<Result<_, _>>()?;
    let mut left = Vec::new();
    let mut right = Vec::new();
    let mut corner_caps = Vec::new();
    for (i, &p) in path.iter().enumerate() {
        let a = directions[i.saturating_sub(1)];
        let b = directions[i.min(directions.len() - 1)];
        let denom = 1. + dot(a, b);
        if denom < 0.15 {
            return Err(fail());
        }
        let mut offset = scale(normal(add(a, b)), 0.5 * width / denom);
        if (i == 0 && !continues[0]) || (i == path.len() - 1 && !continues[1]) {
            let e = gate_edges[usize::from(i != 0)];
            let edge = unit(sub(ring[(e + 1) % ring.len()], ring[e])).map_err(|_| fail())?;
            let facing = dot(normal(b), edge);
            if facing.abs() < 0.08 {
                return Err(fail());
            }
            offset = scale(edge, 0.5 * width / facing);
            // A gate close to a convex corner can open across two boundary edges. Only
            // this cap may lose area; any interior pinch still invalidates the road.
            for cap in [add(p, offset), sub(p, offset)] {
                if distance_to(cap, ring[e], ring[(e + 1) % ring.len()]) <= 0.002 {
                    continue;
                }
                let k = if dot(sub(cap, ring[e]), edge) < 0. {
                    e
                } else {
                    (e + 1) % ring.len()
                };
                if orient(
                    ring[(k + ring.len() - 1) % ring.len()],
                    ring[k],
                    ring[(k + 1) % ring.len()],
                ) <= 0.
                {
                    return Err(fail());
                }
                corner_caps.push((p, length(offset) + 0.002));
            }
        }
        left.push(add(p, offset));
        right.push(sub(p, offset));
    }
    // Offset paint from the continuous curb before clipping it to the parcel.
    let edge_paint = [&left, &right].map(|curb| curb_paint(curb, &path, width));
    let sidewalk_curbs =
        (source.text("use") == Some("road")).then(|| [left.clone(), right.clone()]);
    for (slot, (wall, gate)) in shared_walls
        .into_iter()
        .enumerate()
        .filter_map(|(slot, item)| item.map(|shared| (slot, shared)))
    {
        let a = cut_curb(&mut left, wall, slot == 1).ok_or_else(bad_extension)?;
        let b = cut_curb(&mut right, wall, slot == 1).ok_or_else(bad_extension)?;
        if dot(sub(a, gate), sub(b, gate)) >= 0. {
            return Err(bad_extension());
        }
    }
    let mut strip = right.clone();
    strip.extend(left.iter().rev().copied());
    if area(&strip) <= 0. || superspec_geometry::triangulate(vec![strip.clone()], &[], &[]).is_err()
    {
        return Err(fail());
    }
    let mut overlap = intersect_profile(&[ring.to_vec()], &strip);
    if overlap.len() != 1 || overlap[0].len() != 1 {
        return Err(fail());
    }
    let fitted = overlap.pop().unwrap().pop().unwrap();
    if (area(&fitted).abs() - area(&strip)).abs() > 0.002
        && difference_profile(&[strip], &[ring.to_vec()])
            .iter()
            .any(|part| {
                !corner_caps
                    .iter()
                    .any(|&(gate, radius)| part[0].iter().all(|&v| length(sub(v, gate)) <= radius))
            })
    {
        return Err(fail());
    }
    let sidewalks = if let Some(walks) = sidewalk_curbs {
        std::array::from_fn(|i| {
            sidewalk_band(
                ring,
                &fitted,
                &path,
                &walks[i],
                width,
                sidewalk_width(source, i),
            )
        })
    } else {
        [Vec::new(), Vec::new()]
    };
    Ok(Road {
        points: if shares_gate {
            path[gate_span].to_vec()
        } else {
            path
        },
        left,
        right,
        ring: fitted,
        edge_paint,
        continues_at_exit: continues[1],
        sidewalks,
    })
}

pub(super) fn sidewalk_width(source: &Node, side: usize) -> f64 {
    source.number(["sidewalk-left", "sidewalk-right"][side], 1.8)
}

fn sidewalk_band(
    site: &[V3],
    road: &[V3],
    path: &[V3],
    curb: &[V3],
    width: f64,
    walk: f64,
) -> Vec<Plot> {
    use superspec_geometry::clipping::{intersect_profiles, union_solid_rings};
    if walk == 0. {
        return Vec::new();
    }
    let outer: Vec<_> = curb
        .iter()
        .zip(path)
        .map(|(&edge, &axis)| add(edge, scale(sub(edge, axis), 2. * walk / width)))
        .collect();
    let strips = curb
        .windows(2)
        .zip(outer.windows(2))
        .map(|(a, b)| vec![a[0], a[1], b[1], b[0]])
        .collect();
    let parcel = vec![site.to_vec()];
    let lane = vec![road.to_vec()];
    union_solid_rings(strips)
        .into_iter()
        .flat_map(|p| intersect_profiles(&parcel, &p))
        .flat_map(|p| difference_profile(&p, &lane))
        .filter(|p| surface_area(p) > 0.03)
        .collect()
}

// Intersect the already offset curb with the common gate edge. In particular,
// the two curbs of a skew bend meet that edge at different survey stations.
fn cut_curb(curb: &mut Vec<V3>, [a, b]: [V3; 2], at_exit: bool) -> Option<V3> {
    if at_exit {
        curb.reverse();
    }
    let mut distances = curb.iter().map(|&p| orient(a, b, p));
    let mut previous = distances.next()?;
    for (i, distance) in distances.enumerate() {
        if previous < 0. && distance >= 0. {
            let cut = lerp(curb[i], curb[i + 1], previous / (previous - distance));
            // Wider sidewalk continuations can cross the infinite supporting
            // line earlier in the neighboring parcel. The gate lies on the
            // finite wall, so only that wall's intersection cuts the curb.
            if distance_to(cut, a, b) <= 0.002 {
                curb.drain(..=i);
                if distance > 1e-10 {
                    curb.insert(0, cut);
                }
                if at_exit {
                    curb.reverse();
                }
                return Some(cut);
            }
        }
        previous = distance;
    }
    None
}

fn curb_paint(curb: &[V3], centerline: &[V3], width: f64) -> Vec<V3> {
    let pairs = curb.iter().copied().zip(centerline.iter().copied());
    let mut band: Vec<_> = pairs.clone().map(|(p, c)| lerp(p, c, 0.025)).collect();
    band.extend(pairs.rev().map(|(p, c)| lerp(p, c, 0.025 + 0.20 / width)));
    if area(&band) < 0. {
        band.reverse();
    }
    band
}

impl Road {
    pub(super) fn points(&self) -> &[V3] {
        &self.points
    }

    fn same_gate_caps(&self, adjusted: &Self, continues: [bool; 2]) -> bool {
        [&self.left, &self.right]
            .into_iter()
            .zip([&adjusted.left, &adjusted.right])
            .all(|(a, b)| {
                (!continues[0] || a.first() == b.first()) && (!continues[1] || a.last() == b.last())
            })
    }

    /// Join short samples of the same bend into a frontage long enough to work.
    /// The chord only lays out the bay row. The surveyed shoulder clips the slab.
    pub(super) fn frontages(&self) -> Vec<Front> {
        let mut runs = Vec::new();
        let mut start = 0;
        let points = self.points();
        while start + 1 < points.len() {
            let mut end = start + 1;
            while end + 1 < points.len() && end - start < 128 {
                let chord = Front::between(points[start], points[end + 1]);
                if chord.span < 0.02
                    || points[start + 1..=end]
                        .iter()
                        .any(|&p| dot(sub(p, chord.start), normal(chord.axis)).abs() > 0.46)
                    || dot(
                        chord.axis,
                        Front::between(points[end], points[end + 1]).axis,
                    ) < 0.93
                {
                    break;
                }
                end += 1;
            }
            runs.push(Front::between(points[start], points[end]));
            start = end;
        }
        runs.sort_by(|a, b| b.span.total_cmp(&a.span));
        runs
    }
}
