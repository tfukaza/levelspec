//! Short, parallel handling positions for constrained shoulders in shallow freight yards.
use super::{
    linework::{Lines, bay_number},
    *,
};

struct CompactBay {
    frame: Front,
    pavement: Plot,
    half_length: f64,
    depth: f64,
    setback: f64,
    label: (f64, f64),
}

fn covered_area(plot: &Plot, ring: &[V3]) -> f64 {
    intersect_profile(plot, ring).iter().map(surface_area).sum()
}

impl Floor<'_> {
    fn shoulder_bay(
        &self,
        frame: Front,
        road: &Plot,
        length: f64,
        depth: f64,
    ) -> Option<CompactBay> {
        let half = length / 2.;
        let inside_lane = frame.bounds(-0.85, 0.85, -0.68, -0.42);
        if !encloses(road, &inside_lane) {
            return None;
        }
        for setback in [0.05, 0.30, 0.65, 1.00] {
            let back = setback + depth;
            let envelope = frame.bounds(-half, half, setback, back);
            let shoulder = [
                frame.at(-half - 1.15, -0.80),
                frame.at(half + 1.15, -0.80),
                frame.at(half + 1.15, back - 0.38),
                frame.at(half + 0.46, back + 0.31),
                frame.at(-half - 0.46, back + 0.31),
                frame.at(-half - 1.15, back - 0.38),
            ];
            // A 1.70 m opening has to connect the position to this piece of lane.
            // The road itself and the fitted shoulder must together cover the entire
            // passage; a keep-clear strip separating the two invalidates the bay.
            let access = frame.bounds(-0.85, 0.85, -0.60, setback + 0.12);
            let required = area(&access).abs() - covered_area(road, &access);
            if required < 0.04 {
                continue;
            }
            for free in &self.free {
                if !fits(free, frame.at(0., setback + depth / 2.), 0.10)
                    || !encloses(free, &envelope)
                {
                    continue;
                }
                for pavement in intersect_profile(free, &shoulder) {
                    if !encloses(&pavement, &envelope)
                        || covered_area(&pavement, &access) + 0.001 < required
                    {
                        continue;
                    }
                    let y = setback + depth * 0.50 - 0.23;
                    for x in [half + 0.51, -half - 0.51] {
                        if encloses(
                            &pavement,
                            &frame.bounds(x - 0.37, x + 0.37, y - 0.06, y + 0.53),
                        ) {
                            return Some(CompactBay {
                                frame,
                                pavement,
                                half_length: half,
                                depth,
                                setback,
                                label: (x, y),
                            });
                        }
                    }
                }
            }
        }
        None
    }

    pub(super) fn compact_loading(&mut self, road: &Road) -> Vec<Plot> {
        let corridor = vec![road.ring.clone()];
        let mut faces: Vec<_> = road
            .left
            .windows(2)
            .map(|s| Front::between(s[0], s[1]))
            .chain(road.right.windows(2).map(|s| Front::between(s[1], s[0])))
            .filter(|f| f.span > 0.6)
            .collect();
        // Prefer the best-aligned stretches before trying a local tangent on a bend.
        faces.sort_by(|a, b| b.span.total_cmp(&a.span));
        let mut footprints = Vec::new();
        let mut yellow = Lines::default();
        let mut white = Lines::default();
        let mut joints = Lines::default();
        for (slot, bay_length, depth) in
            [("freight-container", 6.55, 2.90), ("forklift", 3.75, 2.10)]
        {
            let mut found = None;
            'search: for &side in &faces {
                // Bound work on very long imported edges without widening the
                // station pitch. Ordinary parcel frontages are surveyed end-to-end.
                let survey = side.span.min(320.);
                let count = (survey / 1.25).ceil() as usize;
                for i in 0..count {
                    let station =
                        (side.span - survey) / 2. + survey * (i as f64 + 0.5) / count as f64;
                    let frame = Front {
                        start: side.at(station, 0.),
                        ..side
                    };
                    if [road.points()[0], *road.points().last().unwrap()]
                        .iter()
                        .any(|&end| length(sub(frame.start, end)) < bay_length / 2. + 1.)
                    {
                        continue;
                    }
                    if let Some(bay) = self.shoulder_bay(frame, &corridor, bay_length, depth) {
                        found = Some(bay);
                        break 'search;
                    }
                }
            }
            let Some(bay) = found else { continue };
            let index = footprints.len();
            let id = format!("compact-loading/{index}");
            let f = bay.frame;
            self.occupy(&bay.pavement);
            self.piece_aligned(
                &format!("{id}/apron"),
                &bay.pavement,
                0.004,
                0.004,
                "industrial-service-concrete",
                f,
            );
            self.placement(
                &format!("{id}/{slot}"),
                slot,
                f.at(0., bay.setback + bay.depth * 0.5),
                0.004,
                f.angle(),
                false,
            );
            let boundary = if slot == "freight-container" {
                &mut yellow
            } else {
                &mut white
            };
            for sign in [-1., 1.] {
                let x = sign * (bay.half_length - 0.065);
                for (y, inward) in [
                    (bay.setback + 0.065, 1.),
                    (bay.setback + bay.depth - 0.065, -1.),
                ] {
                    let corner = f.at(x, y);
                    boundary.stroke(&bay.pavement, corner, f.at(x - sign * 0.75, y), 0.115);
                    boundary.stroke(&bay.pavement, corner, f.at(x, y + inward * 0.42), 0.115);
                }
            }
            bay_number(
                f,
                &bay.pavement,
                &mut white,
                1 + index,
                bay.label.0,
                bay.label.1,
                0.46,
            );
            joints.slab_grid(&bay.pavement, f, [6., 4.], 0.042);
            footprints.push(bay.pavement);
        }
        joints.finish(
            self,
            "compact-loading/joints",
            0.010,
            "plaza-expansion-joint",
        );
        yellow.finish(
            self,
            "compact-loading/cargo-corners",
            0.014,
            "plaza-safety-paint",
        );
        white.finish(
            self,
            "compact-loading/position-paint",
            0.015,
            "plaza-traffic-white",
        );
        footprints
    }
}
