//! Continuous planting strips and work-yard staff walks use the parcel outline and its access gates.
use super::linework::Lines;
use super::walk_paths::WalkPaths;
use super::*;
use superspec_geometry::clipping::{inset_profile, simplify_profile};

#[derive(Default)]
struct WalkDetails {
    joints: Lines,
    iron: Lines,
    ribs: Lines,
    aisle: Lines,
    white: Lines,
}

pub(super) struct FrontagePlan {
    bed_depth: f64,
    outer: f64,
    bed_limit: Vec<Plot>,
    paths: WalkPaths,
}

fn extent(ring: &[V3], origin: V3, axis: V3) -> (f64, f64) {
    ring.iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &p| {
            let d = dot(sub(p, origin), axis);
            (lo.min(d), hi.max(d))
        })
}

pub(super) fn paving_profiles(plot: Plot) -> Vec<Plot> {
    let boundary = &plot[0];
    let touches = plot.iter().skip(1).flatten().any(|&point| {
        boundary
            .iter()
            .zip(boundary.iter().cycle().skip(1))
            .any(|(&a, &b)| distance_to(point, a, b) < 0.0001)
    });
    let sections = if touches {
        // A tapered walk can leave a drainage or planting cut tangent to the
        // edge of the paving. Open that cut at the millimetre construction grid.
        inset_profile(&plot, 0.001)
    } else {
        vec![plot]
    };
    sections
        .into_iter()
        .flat_map(|section| simplify_profile(&section, 0.00025))
        .collect()
}

impl Floor<'_> {
    pub(super) fn reserve_frontages(
        &mut self,
        ring: &[V3],
        walls: &[Front],
        has_road: bool,
    ) -> Option<FrontagePlan> {
        let area = area(ring).abs();
        if area < 55. {
            return None;
        }
        // Reserve the bed in one operation so convex corners do not leave diagonal seams
        // and a return around a projecting pier follows both sides of the pier.
        let wall = walls[0];
        let (lo, hi) = extent(ring, wall.start, normal(wall.axis));
        let short = hi - lo;
        let depth = (area.sqrt() * 0.059).clamp(1.25, 3.).min(short * 0.10);
        if depth < 0.85 {
            return None;
        }
        let site = vec![ring.to_vec()];
        let interior = inset_profile(&site, depth);
        if interior.is_empty() {
            return None;
        }
        let walk_width = (area.sqrt() * 0.078).clamp(2.6, 5.).min(short * 0.18);
        let outer = depth + walk_width;
        let aisle = outer - traffic::AISLE_OFFSET;
        let gates = self.source.points("walk-gates");
        let paths = if walk_width >= 2.6 && (has_road || !gates.is_empty()) {
            WalkPaths::fit(ring, aisle, &gates, &self.free)
        } else {
            WalkPaths::default()
        };
        // Reserve the walk before fitting freight pads, planting or furniture.
        // The small edge clearance keeps kerbs and paving joints off the paint.
        for path in &paths.surface {
            for opening in inset_profile(path, -0.025) {
                self.occupy(&opening);
            }
        }
        Some(FrontagePlan {
            bed_depth: depth,
            outer,
            bed_limit: interior,
            paths,
        })
    }

    pub(super) fn yard_frontages(
        &mut self,
        ring: &[V3],
        walls: &[Front],
        road: Option<&Road>,
        plan: Option<FrontagePlan>,
    ) -> Result<Vec<Front>, Diagnostic> {
        let Some(FrontagePlan {
            bed_depth: depth,
            outer,
            bed_limit,
            paths,
        }) = plan
        else {
            return Ok(Vec::new());
        };
        let site = vec![ring.to_vec()];
        let wall = walls[0];
        let aisle = outer - traffic::AISLE_OFFSET;
        let mut beds = self.free.clone();
        for core in bed_limit {
            beds = available_after_cut(beds, &core);
        }
        let access = road
            .map(|r| inset_profile(&[r.ring.clone()], -0.48))
            .unwrap_or_default();
        for opening in &access {
            beds = available_after_cut(beds, opening);
        }
        beds.sort_by(|a, b| surface_area(b).total_cmp(&surface_area(a)));
        let mut stations = Vec::<(V3, f64)>::new();
        for (i, bed) in beds
            .iter()
            .take(8)
            .filter(|p| surface_area(p) > 5.)
            .enumerate()
        {
            let id = format!("verge-{i}");
            self.occupy(bed);
            self.piece(
                &format!("{id}/kerb"),
                bed,
                0.16,
                0.16,
                "garden-kerb-concrete",
                true,
            );
            self.plant_bed(&id, &inset_profile(bed, 0.13), wall)?;
            let pitches: [f64; 4] = if self.planting.lawn {
                [0., 4.2, 3.05, 2.55]
            } else {
                [0., 5.6, 3.65, 2.9]
            };
            let pitch = pitches[self.density].max(walls.iter().map(|f| f.span).sum::<f64>() / 92.);
            for (j, &f) in walls.iter().enumerate().take(128) {
                let count = (f.span / pitch).round().clamp(1., 48.) as usize;
                for k in 0..count {
                    let x = (k as f64 + 0.5) * f.span / count as f64;
                    let phase = (k + j + (self.seed % 7) as usize) % 7;
                    let (slot, offset, clear): (&str, f64, f64) = match phase {
                        0 if depth > 2.5 => ("shade-tree", depth * 0.70, 1.80),
                        0 if self.planting.lawn => ("street-tree", depth * 0.53, 1.05),
                        3 if self.planting.pine && depth >= 1.25 && j % 2 == 0 => {
                            ("pine-tree", depth * 0.54, 1.34)
                        }
                        3 => ("street-tree", depth * 0.51, 1.05),
                        2 | 6 if self.planting.dogwood && depth >= 1.25 => {
                            ("tall-shrub", depth * 0.53, 0.74)
                        }
                        2 | 6 if self.planting.lawn => ("shrub", depth * 0.53, 0.62),
                        2 | 6 => ("verge-grass", depth * 0.34, 0.46),
                        _ => ("shrub", depth * 0.48, 0.68),
                    };
                    let available = |p| {
                        fits(bed, p, clear.min(0.55))
                            && !stations
                                .iter()
                                .any(|&(q, r)| length(sub(p, q)) < r + clear + 0.16)
                            && (slot != "shade-tree" || fits(&site, p, clear))
                            && (!matches!(slot, "shade-tree" | "pine-tree" | "street-tree")
                                || !road.is_some_and(|r| {
                                    r.ring
                                        .iter()
                                        .zip(r.ring.iter().cycle().skip(1))
                                        .any(|(&a, &b)| distance_to(p, a, b) < clear + 0.24)
                                }))
                    };
                    let tree = matches!(slot, "shade-tree" | "pine-tree" | "street-tree");
                    let variation = if self.planting.lawn {
                        if tree { 0.87 } else { 0.46 }
                    } else {
                        0.
                    };
                    let dx = (self.plant_noise(j, k, 0) - 0.5) * f.span / count as f64 * variation;
                    let dy = (self.plant_noise(j, k, 1) - 0.5) * depth * variation * 0.70;
                    let Some(p) = [1., 0.55, 0.]
                        .into_iter()
                        .map(|amount| f.at(x + dx * amount, offset + dy * amount))
                        .find(|&p| available(p))
                    else {
                        continue;
                    };
                    self.placement(
                        &format!("{id}/{slot}-{j}-{k}"),
                        slot,
                        p,
                        0.164,
                        if self.planting.lawn {
                            360. * self.plant_noise(j, k, 2)
                        } else {
                            ((self.seed % 360) as f64 + 137.5 * (k + j) as f64) % 360.
                        },
                        true,
                    );
                    stations.push((p, clear));
                    if !self.planting.lawn && slot == "shrub" && self.density > 1 && k % 2 == 0 {
                        let q = f.at(x + 1.05, depth * 0.72);
                        if fits(bed, q, 0.37)
                            && !stations.iter().any(|&(a, r)| length(sub(q, a)) < r + 0.38)
                        {
                            self.placement(
                                &format!("{id}/grass-{j}-{k}"),
                                "verge-grass",
                                q,
                                0.164,
                                (k * 53) as f64,
                                true,
                            );
                            stations.push((q, 0.38));
                        }
                    }
                }
            }
        }
        let mut receiving = Vec::new();
        let longest = walls.first().map_or(0., |wall| wall.span);
        let mut details = WalkDetails::default();
        for (i, &wall) in walls.iter().take(4).enumerate() {
            if outer - depth < 2.6 - 1e-9 || wall.span < (longest * 0.59).max(9.) {
                continue;
            }
            if road.is_some() {
                self.staff_walks.push(traffic::Landing { wall, aisle });
            }
            let window = wall.bounds(-outer, wall.span + outer, 0., outer);
            let mut walks: Vec<_> = self
                .cuts(&window)
                .into_iter()
                .flat_map(paving_profiles)
                .collect();
            // Polygon clipping returns pieces in world scan order. Their IDs
            // refer to runs along this particular wall, including after rotation.
            walks.sort_by_key(|walk| {
                (1000. * extent(&walk[0], wall.start, wall.axis).0).round() as i64
            });
            for walk in &walks {
                Self::walk_drains(walk, wall, outer, &mut details);
            }
            for (j, walk) in walks
                .into_iter()
                .filter(|p| surface_area(p) > 6.)
                .enumerate()
            {
                let name = format!("staff-walk-{i}-{j}");
                let (min, max) = extent(&walk[0], wall.start, wall.axis);
                self.walk_seats(&name, &walk, wall, depth, outer, min, max, &paths.surface);
                self.occupy(&walk);
                let paving = if self.paving_datum.is_some() && i == 0 {
                    "quay-stripe"
                } else {
                    "paving-tile"
                };
                self.piece_aligned(&name, &walk, 0.012, 0.012, paving, wall);
                Self::walk_details(
                    &walk,
                    wall,
                    depth,
                    outer,
                    min,
                    max,
                    paving == "paving-tile",
                    &mut details,
                );
                // Only the floor-facing, front-to-back drainage edge receives a loading apron.
                // Never aim an extension at a remote concave return.
                for (a, b) in walk[0].iter().zip(walk[0].iter().cycle().skip(1)) {
                    let delta = sub(*b, *a);
                    if length(delta) > 2.
                        && dot(sub(*a, wall.start), normal(wall.axis)) > outer - 0.08
                        && dot(sub(*b, wall.start), normal(wall.axis)) > outer - 0.08
                    {
                        receiving.push(Front::between(*a, *b));
                    }
                }
            }
            if self.paving_datum.is_none() || i != 0 {
                Self::walk_stencils(wall, aisle, &paths, &mut details.white);
            }
        }
        details.joints.finish(
            self,
            "staff-walks/paving-joints",
            0.0175,
            "plaza-expansion-joint",
        );
        details
            .iron
            .finish(self, "staff-walks/drains", 0.018, "service-metal");
        details
            .ribs
            .finish(self, "staff-walks/grate-bars", 0.0195, "plaza-stripe-stone");
        for path in paths.surface {
            if road.is_some() {
                self.staff_aisles.push(path.clone());
            }
            details.aisle.surface(path);
        }
        for edge in paths.edge_paint {
            details.white.surface(edge);
        }
        details.aisle.finish(
            self,
            "staff-walks/pedestrian-aisle",
            0.020,
            "plaza-pedestrian-oxide",
        );
        details.white.finish(
            self,
            "staff-walks/pedestrian-paint",
            0.021,
            "plaza-traffic-white",
        );
        if receiving.is_empty() {
            // On a small court without a staff walk, terminate against a kerb
            // or a long parcel edge where the clearance mask actually reaches it.
            for bed in beds.iter().take(8) {
                for (a, b) in bed[0].iter().zip(bed[0].iter().cycle().skip(1)) {
                    if length(sub(*b, *a)) >= 5. && receiving.len() < 32 {
                        receiving.push(Front::between(*a, *b));
                    }
                }
            }
            receiving.extend(walls.iter().copied().take(12));
        }
        Ok(receiving)
    }

    fn walk_seats(
        &mut self,
        id: &str,
        walk: &Plot,
        wall: Front,
        near: f64,
        far: f64,
        min: f64,
        max: f64,
        paths: &[Plot],
    ) {
        let span = max - min;
        let aisle = far - traffic::AISLE_OFFSET;
        let inner_edge = aisle - traffic::AISLE_HALF;
        // A road can split one long walk into separate pieces. Chainage belongs
        // to the wall, so the furniture and drainage retain phase across the cut.
        let spacing = [0., 12.6, 7.2, 5.4][self.density];
        let first = (min / spacing - 0.5).ceil();
        for k in 0..((span / spacing).ceil() as usize + 1).min(24) {
            let station = first + k as f64;
            let x = (station + 0.5) * spacing;
            if x >= max {
                break;
            }
            let table = (station + f64::from(self.seed % 2)).rem_euclid(2.) == 1.
                && inner_edge - near > 2.32;
            let (slot, y, half_length, half_depth) = if table {
                ("cafe-table", near + 1.18, 1.12, 1.12)
            } else {
                ("bench", (near + 1.18).min(inner_edge - 0.36), 0.98, 0.29)
            };
            let p = wall.at(x, y);
            // The seating pad is fitted beside the occupied walk corridor.
            let seat = wall.bounds(
                x - half_length,
                x + half_length,
                y - half_depth,
                y + half_depth,
            );
            if encloses(walk, &seat) && paths.iter().any(|path| fits(path, wall.at(x, aisle), 0.28))
            {
                self.placement(
                    &format!("{id}/{slot}-{k}"),
                    slot,
                    p,
                    0.012,
                    wall.angle(),
                    false,
                );
            }
        }
    }

    fn walk_drains(walk: &Plot, wall: Front, far: f64, details: &mut WalkDetails) {
        let (min, max) = extent(&walk[0], wall.start, wall.axis);
        // Continuous slotted trench on the hardstand side of the walk. Removable
        // grate panels meet on the same 1.8 m stations as the stone courses.
        let y = far - 0.23;
        let panel = ((max - min) / 128. / 1.8).ceil().max(1.) * 1.8;
        for drain in intersect_profile(walk, &wall.bounds(min, max, y - 0.14, y + 0.14)) {
            let (start, end) = extent(&drain[0], wall.start, wall.axis);
            // A road or bend can clip the trench. Keep runs that accommodate
            // a grate panel and avoid stamping a fragment into the junction.
            if end - start < panel || surface_area(&drain) < panel * 0.21 {
                continue;
            }
            let first = (start / panel).floor() * panel;
            for k in 0..=((end - start) / panel).ceil() as usize {
                for rib in 0..10 {
                    let x = first + (k as f64 + f64::from(rib) / 10.) * panel;
                    if x > start && x < end {
                        // A heavier band identifies the joint between removable panels.
                        let width = if rib == 0 { 0.095 } else { 0.052 };
                        details.ribs.stroke(
                            &drain,
                            wall.at(x, y - 0.113),
                            wall.at(x, y + 0.113),
                            width,
                        );
                    }
                }
            }
            details.iron.surface(drain);
        }
    }

    fn walk_details(
        walk: &Plot,
        wall: Front,
        near: f64,
        far: f64,
        min: f64,
        max: f64,
        pavers: bool,
        details: &mut WalkDetails,
    ) {
        let span = max - min;
        details.joints.stroke(
            walk,
            wall.at(min, far - 0.44),
            wall.at(max, far - 0.44),
            0.045,
        );
        if !pavers {
            return;
        }
        let rows = ((far - near) / 0.86).round().clamp(2., 6.) as usize;
        let pitch = (far - near) / rows as f64;
        // A half-bond is laid in the wall's local axes; all clipping occurs after layout.
        for row in 0..rows {
            let y0 = near + row as f64 * pitch;
            if row > 0 {
                details
                    .joints
                    .stroke(walk, wall.at(min, y0), wall.at(max, y0), 0.035);
            }
            let x0 = (min / 1.8).floor() * 1.8 + if row % 2 == 0 { 0. } else { 0.90 };
            for k in 0..((span / 1.8).ceil() as usize + 2).min(130) {
                let x = x0 + k as f64 * 1.8;
                details
                    .joints
                    .stroke(walk, wall.at(x, y0), wall.at(x, y0 + pitch), 0.035);
            }
        }
    }
    fn walk_stencils(wall: Front, aisle: f64, paths: &WalkPaths, paint: &mut Lines) {
        // Stamp a group once per frontage and only on a straight run long
        // enough to carry the complete marking.
        for k in 1..=(((wall.span - 0.95) / 14.4).floor() as usize).min(48) {
            let x = k as f64 * 14.4;
            if !paths.clear_of_junctions(wall.at(x, aisle)) {
                continue;
            }
            let Some(path) = paths.surface.iter().find(|path| {
                [-0.87, 0.87]
                    .into_iter()
                    .all(|dx| fits(path, wall.at(x + dx, aisle), 0.65))
            }) else {
                continue;
            };
            for dx in [-0.43, 0., 0.43] {
                paint.stroke(
                    path,
                    wall.at(x + dx - 0.36, aisle - 0.51),
                    wall.at(x + dx + 0.36, aisle + 0.51),
                    0.115,
                );
            }
        }
    }
}

pub(super) fn attached_apron(
    floor: &Floor<'_>,
    front: Front,
    from: f64,
    to: f64,
    near: f64,
    back: f64,
    pad: &Plot,
    receivers: &[Front],
) -> Plot {
    let axis = normal(front.axis);
    let span = to - from;
    let limit = back + (span * 1.1).clamp(8., 38.);
    let original = surface_area(pad);
    let mut best = pad.clone();
    let mut coverage = 0.0f64;
    for &target in receivers {
        let inward = normal(target.axis);
        let slope = dot(axis, inward);
        if slope.abs() < 0.20 {
            continue;
        }
        let depth = |x| dot(sub(target.start, front.at(x, 0.)), inward) / slope;
        let a = from - 1.0;
        let b = to + 1.0;
        if depth(a).min(depth(b)) > limit || depth(a).max(depth(b)) < back + 1.2 {
            continue;
        }
        let window = vec![
            front.at(from, near.min(0.3)),
            front.at(to, near.min(0.3)),
            front.at(b, near + 1.8),
            front.at(b, depth(b).clamp(back, limit)),
            front.at(a, depth(a).clamp(back, limit)),
            front.at(a, near + 1.8),
        ];
        for candidate in floor.cuts(&window) {
            let size = surface_area(&candidate);
            if size < original + 8. || size > original * 5.4 {
                continue;
            }
            let mut contact = 0.0f64;
            for (p, q) in candidate[0].iter().zip(candidate[0].iter().cycle().skip(1)) {
                if dot(sub(*p, target.start), inward).abs() > 0.07
                    || dot(sub(*q, target.start), inward).abs() > 0.07
                {
                    continue;
                }
                let x = dot(sub(*p, target.start), target.axis);
                let y = dot(sub(*q, target.start), target.axis);
                contact += (x.max(y).min(target.span) - x.min(y).max(0.)).max(0.);
            }
            if contact > coverage.max((0.25 * span).max(2.)) {
                // Candidate has to include the actual occupied row, not a detached piece of the clipping window.
                if fits(&candidate, front.at((from + to) * 0.5, near + 2.85), 0.6) {
                    coverage = contact;
                    best = candidate;
                }
            }
        }
    }
    best
}
