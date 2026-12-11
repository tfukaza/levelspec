//! The road frontage is the survey line for loading positions, corner castings and slab joints.
use super::linework::{Lines, bay_number};
use super::*;
#[path = "apron_shoulder.rs"]
mod shoulder;

#[derive(Clone, Copy)]
struct Bay {
    x: f64,
    y: f64,
    half_length: f64,
    half_depth: f64,
}

impl Bay {
    fn fits(self, f: Front, plot: &Plot, clearance: f64) -> bool {
        let dx = self.half_length + clearance;
        let dy = self.half_depth + clearance;
        let window = f.bounds(self.x - dx, self.x + dx, self.y - dy, self.y + dy);
        encloses(plot, &window)
    }

    fn corners(self, f: Front, plot: &Plot, paint: &mut Lines) {
        for sx in [-1., 1.] {
            for sy in [-1., 1.] {
                let x = self.x + sx * self.half_length;
                let y = self.y + sy * self.half_depth;
                let a = f.at(x, y);
                paint.stroke(plot, a, f.at(x - sx * 1.52, y), 0.17);
                paint.stroke(plot, f.at(x, y + sy * 0.085), f.at(x, y - sy * 0.69), 0.17);
            }
        }
    }
}

fn slab_joints(floor: &mut Floor<'_>, f: Front, plot: &Plot, origin: V3) {
    let frame = Front { start: origin, ..f };
    let mut joints = Lines::default();
    joints.slab_grid(plot, frame, [6., 4.], 0.042);
    joints.finish(floor, "loading/slab-joints", 0.011, "plaza-expansion-joint");
}

fn hatch_walk_junction(f: Front, back: f64, plot: &Plot, walks: &[Front], paint: &mut Lines) {
    let ring = &plot[0];
    for (i, &tip) in ring.iter().enumerate() {
        if dot(sub(tip, f.start), normal(f.axis)) < back + 6. {
            continue;
        }
        let Some(walk) = walks
            .iter()
            .find(|w| distance_to(tip, w.start, w.at(w.span, 0.)) < 0.06)
        else {
            continue;
        };
        let a = sub(ring[(i + ring.len() - 1) % ring.len()], tip);
        let b = sub(ring[(i + 1) % ring.len()], tip);
        if length(a).min(length(b)) < 5.5 {
            continue;
        }
        let a = scale(a, 1. / length(a));
        let b = scale(b, 1. / length(b));
        // Only a genuinely acute, convex nose attached to a staff edge earns a keep-clear marking.
        if dot(a, b) < 0.43 || dot(a, walk.axis).abs().max(dot(b, walk.axis).abs()) < 0.995 {
            continue;
        }
        let mut triangle = vec![tip, add(tip, scale(a, 5.2)), add(tip, scale(b, 5.2))];
        if area(&triangle) < 0. {
            triangle.reverse();
        }
        if !encloses(plot, &triangle) {
            continue;
        }
        let Some(pocket) = superspec_geometry::clipping::inset_profile(&[triangle], 0.22)
            .into_iter()
            .next()
        else {
            continue;
        };
        if surface_area(&pocket) < 4. {
            continue;
        }
        let edge = Front {
            start: tip,
            ..*walk
        };
        // Bars are stationed parallel to the walk. The inset die follows both actual edges.
        for (&a, &b) in pocket[0].iter().zip(pocket[0].iter().cycle().skip(1)) {
            paint.stroke(plot, a, b, 0.13);
        }
        for row in -7..=7 {
            let depth = f64::from(row) * 0.66;
            paint.stroke(&pocket, edge.at(-5.3, depth), edge.at(5.3, depth), 0.22);
        }
        return;
    }
}

impl Floor<'_> {
    pub(super) fn loading(
        &mut self,
        f: Front,
        near: f64,
        receivers: &[Front],
        road: Option<&Road>,
    ) -> Option<Plot> {
        let span = f.span.min(36.);
        let from = (f.span - span) * 0.5;
        let to = from + span;
        let back = near + 5.8;
        let window = vec![
            f.at(from, near.min(0.3)),
            f.at(to, near.min(0.3)),
            f.at(to + 1.6, back - 1.2),
            f.at(to + 1., back),
            f.at(from - 1.2, back),
            f.at(from - 2., back - 1.),
        ];
        let pad = self
            .cuts(&window)
            .into_iter()
            .max_by(|a, b| surface_area(a).total_cmp(&surface_area(b)))?;
        if surface_area(&pad) < 18. {
            return None;
        }
        let plot = verges::attached_apron(self, f, from, to, near, back, &pad, receivers);
        let (plot, shoulders) = shoulder::fit(self, f, from, to, road, plot);
        let plot = verges::paving_profiles(plot)
            .into_iter()
            .max_by(|a, b| surface_area(a).total_cmp(&surface_area(b)))?;
        let faces_inward = near == 0.;
        let aisle = 4.4;
        let approach_fits = |bay: Bay| {
            !faces_inward
                || self.free.iter().any(|p| {
                    encloses(
                        p,
                        &f.bounds(
                            bay.x - bay.half_length,
                            bay.x + bay.half_length,
                            back - 0.2,
                            back + aisle,
                        ),
                    )
                })
        };
        let make_slot = |x, y| Bay {
            x,
            y,
            half_length: 3.28,
            half_depth: 1.47,
        };
        let cargo = (span >= 20.)
            .then(|| {
                [from + 4., to - 4.]
                    .into_iter()
                    .map(|x| make_slot(x, near + 2.85))
                    .find(|b| b.fits(f, &plot, 0.12) && approach_fits(*b))
            })
            .flatten();
        let left = from
            + if cargo.is_some_and(|b| b.x < from + 5.) {
                8.
            } else {
                0.
            };
        let right = to
            - if cargo.is_some_and(|b| b.x > to - 5.) {
                8.
            } else {
                0.
            };
        let width = [0., 6.4, 4.9, 4.3][self.density];
        let count = ((right - left) / width).floor().clamp(1., 7.) as usize;
        let row_start = (left + right - count as f64 * width) * 0.5;
        let mut lifts = Vec::new();
        for i in 0..count {
            let x = row_start + (i as f64 + 0.5) * width;
            let bay = Bay {
                x,
                y: near + if faces_inward { 2.77 } else { 3.16 },
                half_length: (width * 0.5 - 0.20).min(2.1),
                half_depth: 1.88,
            };
            if bay.fits(f, &plot, 0.14) && approach_fits(bay) {
                lifts.push((i, bay));
            }
        }
        if lifts.is_empty() && cargo.is_none() {
            return None;
        }
        if faces_inward {
            let (lo, hi) = cargo
                .iter()
                .chain(lifts.iter().map(|(_, b)| b))
                .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), b| {
                    (lo.min(b.x - b.half_length), hi.max(b.x + b.half_length))
                });
            let approach = f.bounds(lo, hi, back - 0.2, back + aisle);
            let receiver = self.free.iter().find(|p| encloses(p, &approach))?;
            let middle = (lo + hi) * 0.5;
            // Keep an entrance to the working aisle from at least one side of the lot.
            // Reserving these areas also keeps subsequent gardens or tables clear of parked equipment.
            let entrance = [
                f.bounds(
                    middle - aisle / 2.,
                    middle + aisle / 2.,
                    back + aisle,
                    back + 2. * aisle,
                ),
                f.bounds(lo - aisle, lo, back, back + aisle),
                f.bounds(hi, hi + aisle, back, back + aisle),
            ]
            .into_iter()
            .find(|window| encloses(receiver, window))?;
            self.occupy(&vec![approach]);
            self.occupy(&vec![entrance]);
        }
        self.occupy(&plot);
        let datum = f.at(from, near);
        self.piece_aligned(
            "loading/apron",
            &plot,
            0.004,
            0.004,
            "industrial-service-concrete",
            Front { start: datum, ..f },
        );
        slab_joints(self, f, &plot, datum);
        let aisle: Vec<_> = (0..=28)
            .map(|i| {
                let t = i as f64 / 28.;
                f.at(from + span * t, back + 2.1 + 1.2 * (2. * t - 1.).powi(2))
            })
            .collect();
        self.tire_wear.tire_sweep(&plot, &aisle, 1.65);

        let mut yellow = Lines::default();
        let mut white = Lines::default();
        let first = 10 + (self.seed % 7) as usize * 10;
        let addresses = lifts.len() + usize::from(cargo.is_some());
        let write_address = |paint: &mut Lines, index: usize, x: f64| {
            let (frame, number) = if faces_inward {
                (
                    Front {
                        start: f.at(x, back - 0.18),
                        axis: scale(f.axis, -1.),
                        ..f
                    },
                    first + addresses - 1 - index,
                )
            } else {
                (
                    Front {
                        start: f.at(x, near + 0.18),
                        ..f
                    },
                    first + index,
                )
            };
            bay_number(frame, &plot, paint, number, 0., 0., 0.89);
        };
        if let Some(b) = cargo {
            self.placement(
                "loading/freight-container-0",
                "freight-container",
                f.at(b.x, b.y),
                0.004,
                f.angle(),
                false,
            );
            b.corners(f, &plot, &mut yellow);
            write_address(&mut white, if b.x < left { 0 } else { lifts.len() }, b.x);
        }
        for (index, &(i, b)) in lifts.iter().enumerate() {
            let x0 = b.x - b.half_length;
            let x1 = b.x + b.half_length;
            let y0 = b.y - b.half_depth;
            let y1 = b.y + b.half_depth;
            for x in [x0, x1] {
                white.stroke(&plot, f.at(x, y0), f.at(x, y1), 0.13);
            }
            let stop = if faces_inward { y0 } else { y1 };
            white.stroke(&plot, f.at(x0 - 0.065, stop), f.at(x1 + 0.065, stop), 0.13);
            write_address(
                &mut white,
                usize::from(cargo.is_some_and(|b| b.x < left)) + index,
                b.x,
            );
            if lifts.len() < 3 || index != (self.seed as usize % lifts.len()) {
                let slot = if (i + (self.seed % 3) as usize) % 3 == 0 {
                    "pallets"
                } else {
                    "forklift"
                };
                self.placement(
                    &format!("loading/{slot}-{i}"),
                    slot,
                    f.at(b.x, b.y),
                    0.004,
                    f.angle() + if faces_inward { -90. } else { 90. },
                    false,
                );
            }
        }
        // A tapered apron may have room for a second stacking block. Reserve a four-metre
        // handling aisle; never crop a corner casting, or number an unusable position.
        for row in 0..2 {
            for col in 0..(span / 7.3).floor() as usize {
                let slot = make_slot(
                    from + 3.65 + 7.3 * col as f64,
                    back + 6.3 + 4.6 * row as f64,
                );
                if slot.fits(f, &plot, 1.25) {
                    slot.corners(f, &plot, &mut yellow);
                    bay_number(
                        f,
                        &plot,
                        &mut yellow,
                        first + (row + 1) * 10 + col,
                        slot.x,
                        slot.y - 2.44,
                        0.72,
                    );
                }
            }
        }
        // Hatched shoulder between the freight slot and equipment parking.
        if let Some(b) = cargo {
            let x = b.x
                + if b.x < (left + right) * 0.5 {
                    3.79
                } else {
                    -3.79
                };
            let shoulder = f.bounds(x - 0.36, x + 0.36, near + 1.16, near + 4.61);
            if encloses(&plot, &shoulder) {
                for (a, b) in shoulder.iter().zip(shoulder.iter().cycle().skip(1)) {
                    yellow.stroke(&plot, *a, *b, 0.12);
                }
                for y in 0..5 {
                    let y0 = near + 1.25 + y as f64 * 0.67;
                    yellow.stroke(&plot, f.at(x - 0.32, y0), f.at(x + 0.32, y0 + 0.53), 0.14);
                }
            }
        }
        hatch_walk_junction(f, back, &plot, receivers, &mut yellow);
        for shoulder in &shoulders {
            shoulder.hatch(f, &mut yellow);
        }
        yellow.finish(self, "loading/safety-paint", 0.016, "plaza-safety-paint");
        white.finish(self, "loading/bay-markings", 0.017, "plaza-traffic-white");
        for (i, x) in [from + 0.22, to - 0.22].into_iter().enumerate() {
            let p = f.at(
                x,
                if faces_inward {
                    back - 0.27
                } else {
                    near + 0.27
                },
            );
            if fits(&plot, p, 0.22) {
                self.placement(
                    &format!("loading/bollard-{i}"),
                    "bollard",
                    p,
                    0.004,
                    f.angle(),
                    false,
                );
            }
        }
        Some(plot)
    }
}
