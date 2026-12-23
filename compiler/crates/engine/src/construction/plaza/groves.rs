//! A paved spine and transverse walks divide the garden into raised, shaded islands.
//! Work from actual path edges so the seat landings meet both straight and angled paths.
use super::*;
use superspec_geometry::clipping::inset_profile;

/// Clearance behind a bed and the central transverse walk dimensions, in meters.
const PASSAGE: f64 = 1.6;
const HALF_WALK: f64 = 1.25;
const SIDE_CLEARANCE: f64 = 0.85;

impl Floor<'_> {
    pub(super) fn plant_groves(
        &mut self,
        ring: &[V3],
        wall: Front,
        road: Option<&Road>,
    ) -> Result<(), Diagnostic> {
        let mut fronts = Vec::new();
        if let Some(road) = road {
            walk_fronts(&road.ring, &mut fronts);
        } else {
            // Align an open park to its long frontage, even on a rotated survey.
            let (left, right) = verges::extent(ring, wall.start, wall.axis);
            let (low, high) = verges::extent(ring, wall.start, normal(wall.axis));
            if right - left < 16. || high - low < 15. {
                return Ok(());
            }
            let middle = (low + high) * 0.5;
            let walk = wall.bounds(left, right, middle - 1.65, middle + 1.65);
            for (i, part) in self.cuts(&walk).into_iter().enumerate() {
                if surface_area(&part) < 32. {
                    continue;
                }
                walk_fronts(&part[0], &mut fronts);
                self.occupy(&part);
                self.piece(
                    &format!("promenade-{i}"),
                    &part,
                    0.004,
                    0.004,
                    "plaza-stripe-stone",
                    false,
                );
            }
        }
        fronts.sort_by(|a, b| b.span.total_cmp(&a.span));
        for (i, front) in fronts.into_iter().take(12).enumerate() {
            let (_, reach) = verges::extent(ring, front.start, normal(front.axis));
            if reach < 6. {
                continue;
            }
            let bays = if front.span < 17. {
                1
            } else {
                2 * (front.span / 25.).round().clamp(1., 6.) as usize
            };
            let pitch = front.span / bays as f64;
            if bays > 1 {
                // Only the component that actually opens onto this walk may extend from it.
                let mid = front.span / 2.;
                let leg = front.bounds(mid - HALF_WALK, mid + HALF_WALK, 0., reach);
                let mouth = front.bounds(mid - HALF_WALK, mid + HALF_WALK, 0., 4.);
                if let Some(path) = self.cuts(&leg).into_iter().find(|p| encloses(p, &mouth)) {
                    self.occupy(&path);
                    self.piece(
                        &format!("garden-walk-{i}"),
                        &path,
                        0.004,
                        0.004,
                        "plaza-stripe-stone",
                        false,
                    );
                }
            }
            for j in 0..bays {
                let center = (j as f64 + 0.5) * pitch;
                let half = (pitch * 0.5 - HALF_WALK - SIDE_CLEARANCE).min(7.);
                let edge = Front::between(front.at(center - half, 0.), front.at(center + half, 0.));
                self.grove(i, j, edge)?;
            }
        }
        Ok(())
    }

    /// Fit the seating, soil and circulation together. Never clip a seat off its terrace.
    fn grove(&mut self, row: usize, bay: usize, f: Front) -> Result<(), Diagnostic> {
        let phase = (self.seed % 6) as usize + row + bay;
        // Stagger open turf across the promenade so a walk has places to stop
        // and sit on the grass, clear of the trees and raised planting edges.
        let lawn = (self.seed as usize % 4 + 2 * row + bay) % 4 == 1;
        let cafe = !lawn && self.density > 1 && phase % 3 == 0 && f.span >= 6.;
        let apron = if cafe { 2.7 } else { 1.5 };
        let room = |depth| {
            f.bounds(
                -SIDE_CLEARANCE,
                f.span + SIDE_CLEARANCE,
                0.,
                apron + depth + PASSAGE,
            )
        };
        let Some(depth) = [7.2, 5.4, 3.7, 2.8]
            .into_iter()
            .skip(3 - self.density)
            .find(|&depth| {
                let window = room(depth);
                self.free.iter().any(|p| encloses(p, &window))
            })
        else {
            return Ok(());
        };
        let back = apron + depth;
        // Lawn fills its whole module, including the usual furniture apron.
        let near = if lawn { 0. } else { apron };
        let end = f.span;
        let splay = (0.27 * end).min(depth * 0.48);
        let (a, b) = if phase % 2 == 0 {
            (splay, 0.48)
        } else {
            (0.48, splay)
        };
        let bed = vec![vec![
            f.at(a, near),
            f.at(end - b, near),
            f.at(end, near + b),
            f.at(end, back - a),
            f.at(end - a, back),
            f.at(b, back),
            f.at(0., back - b),
            f.at(0., near + a),
        ]];
        self.occupy(&vec![room(depth)]);
        let name = format!("grove-{row}-{bay}");
        if lawn {
            return self.plant_bed(&name, &[bed], f, 0.0);
        }
        let pad = vec![vec![
            f.start,
            f.at(end, 0.),
            f.at(end, apron + b),
            f.at(end - b, apron),
            f.at(a, apron),
            f.at(0., apron + a),
        ]];
        self.piece_aligned(
            &format!("{name}/landing"),
            &pad,
            0.012,
            0.012,
            "paving-tile",
            f,
        );
        self.piece(
            &format!("{name}/kerb"),
            &bed,
            0.16,
            0.16,
            "garden-kerb-concrete",
            true,
        );
        self.plant_bed(&name, &inset_profile(&bed, 0.14), f, 0.16)?;
        let count = (end / 4.9).round().max(1.) as usize;
        for i in 0..count {
            let x = (i as f64 + 0.5) * end / count as f64;
            let tree = if self.planting.shade && depth > 3.6 && (i + phase) % 3 != 1 {
                "shade-tree"
            } else if self.planting.pine && (i + phase) % 3 == 1 {
                "pine-tree"
            } else {
                "street-tree"
            };
            self.placement(
                &format!("{name}/{tree}-{i}"),
                tree,
                f.at(x, apron + depth * 0.5),
                0.164,
                360. * self.plant_noise(row, bay * count + i, 2),
                true,
            );
            let seat = if cafe { "cafe-table" } else { "bench" };
            self.placement(
                &format!("{name}/{seat}-{i}"),
                seat,
                f.at(x, apron * 0.5),
                0.012,
                f.angle(),
                false,
            );
        }
        // Lower bands follow the splayed outline, leaving the narrowest beds to trees.
        if depth >= 3.7 {
            let n = (end / 1.8).floor() as usize;
            for i in 0..n {
                let x = (i as f64 + 0.5) * end / n as f64;
                for (side, y) in [apron + 0.85, back - 0.85].into_iter().enumerate() {
                    let p = f.at(x, y);
                    if !fits(&bed, p, 0.78) || (i + side + phase) % 4 == 0 {
                        continue;
                    }
                    let shrub = if side == 1 && self.planting.dogwood {
                        "tall-shrub"
                    } else {
                        "shrub"
                    };
                    self.placement(
                        &format!("{name}/{shrub}-{side}-{i}"),
                        shrub,
                        p,
                        0.164,
                        f.angle(),
                        true,
                    );
                }
            }
        }
        Ok(())
    }
}

/// Orient straight runs so their left normal points from the paving into free space.
fn walk_fronts(walk: &[V3], fronts: &mut Vec<Front>) {
    let ccw = area(walk) > 0.;
    for (&a, &b) in walk.iter().zip(walk.iter().cycle().skip(1)) {
        if length(sub(a, b)) >= 9. {
            fronts.push(if ccw {
                Front::between(b, a)
            } else {
                Front::between(a, b)
            });
        }
    }
}
