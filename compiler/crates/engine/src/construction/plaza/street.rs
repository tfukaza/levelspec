//! Road-side walks use the same surveyed ribbon as the crossing and its curbs.
use super::{linework::Lines, route::sidewalk_width, *};
use superspec_geometry::clipping::intersect_profiles;

const CROSSING_HALF: f64 = 1.05;
const SURFACE: f64 = 0.004;

impl Floor<'_> {
    pub(super) fn street_details(&mut self, road: &Road, width: f64) -> Result<(), Diagnostic> {
        let curb = self.source.number("curb-height", 0.10);
        let half = width / 2.;
        let walks = &road.sidewalks;
        let lane = vec![road.ring.clone()];
        let ranges = [
            (-half - sidewalk_width(self.source, 1), -half),
            (half, half + sidewalk_width(self.source, 0)),
        ];
        let segments: Vec<_> = road
            .points()
            .windows(2)
            .map(|s| Front::between(s[0], s[1]))
            .collect();
        let mut cuts: Vec<Plot> = Vec::new();
        for (index, point) in self.source.points("crossings").into_iter().enumerate() {
            let crossing = segments
                .iter()
                .map(|&run| {
                    let station = dot(sub(point, run.start), run.axis).clamp(0., run.span);
                    Front {
                        start: run.at(station, 0.),
                        ..run
                    }
                })
                .min_by(|a, b| length(sub(a.start, point)).total_cmp(&length(sub(b.start, point))))
                .unwrap();
            let crossing_fail = || {
                self.source.fail("AML_FLOOR", format!("Street crossing {} needs a straight width of road and two unobstructed sidewalks.", index + 1))
            };
            if length(sub(crossing.start, point)) > 0.15 {
                return Err(crossing_fail());
            }
            let landings =
                ranges.map(|(near, far)| crossing.bounds(-CROSSING_HALF, CROSSING_HALF, near, far));
            let full = crossing.bounds(-CROSSING_HALF, CROSSING_HALF, ranges[0].0, ranges[1].1);
            if !ranges.iter().all(|&(a, b)| b - a >= 1.2)
                || !self.free.iter().any(|p| encloses(p, &full))
                || !walks
                    .iter()
                    .rev()
                    .zip(&landings)
                    .all(|(pieces, landing)| pieces.iter().any(|p| encloses(p, landing)))
                || cuts.iter().any(|p| !intersect_profile(p, &full).is_empty())
            {
                return Err(crossing_fail());
            }
            cuts.push(vec![full]);
            let id = format!("street/crossing-{index}");
            let mut stripes = Lines::default();
            for i in -2..=2 {
                let x = f64::from(i) * 0.4;
                stripes.fill(&lane, &crossing.bounds(x - 0.10, x + 0.10, -half, half));
            }
            stripes.finish(self, &format!("{id}/stripes"), 0.016, "plaza-traffic-white");
            for ((near, far), mut points) in ranges.into_iter().zip(landings) {
                let side = if near >= 0. { "left" } else { "right" };
                let z = |p| {
                    let y = dot(sub(p, crossing.start), normal(crossing.axis)).abs();
                    SURFACE + curb * ((y - half) / (far - near)).clamp(0., 1.)
                };
                for point in &mut points {
                    point[2] = z(*point);
                }
                if curb > 0. {
                    self.children.push(generated(
                        self.source,
                        "terrain",
                        format!("{}/{id}/{side}-ramp", self.source.id),
                        [
                            ("points", Value::Points(points)),
                            ("triangles", Value::Triangles(vec![[0, 1, 2], [0, 2, 3]])),
                            ("material", text("paving-tile")),
                        ],
                    ));
                }
                let mut dots = Lines::default();
                let mut tile = Lines::default();
                let sign = if near >= 0. { 1. } else { -1. };
                let tile_edges = [sign * (half + 0.06), sign * (half + 0.58)];
                tile.surface(vec![crossing.bounds(
                    -0.97,
                    0.97,
                    tile_edges[0].min(tile_edges[1]),
                    tile_edges[0].max(tile_edges[1]),
                )]);
                tile.finish_on(
                    self,
                    &format!("{id}/{side}-warning-tile"),
                    |p| z(p) + 0.001,
                    "plaza-stripe-stone",
                );
                for row in 0..5 {
                    for col in -9..=9 {
                        let center = crossing.at(
                            f64::from(col) * 0.10,
                            sign * (half + 0.12 + f64::from(row) * 0.10),
                        );
                        dots.tactile_stud(center);
                    }
                }
                dots.finish_on(
                    self,
                    &format!("{id}/{side}-tactile"),
                    |p| z(p) + 0.001,
                    "plaza-safety-paint",
                );
            }
        }
        for (i, side) in ["left", "right"].into_iter().enumerate() {
            let pieces = if curb > 0. {
                let usable = walks[i]
                    .iter()
                    .flat_map(|walk| {
                        self.free
                            .iter()
                            .flat_map(|free| intersect_profiles(walk, free))
                    })
                    .collect();
                cuts.iter().fold(usable, |parts: Vec<Plot>, cut| {
                    parts
                        .into_iter()
                        .flat_map(|p| difference_profile(&p, cut))
                        .collect()
                })
            } else {
                walks[i].clone()
            };
            for (part, piece) in pieces
                .into_iter()
                .flat_map(verges::paving_profiles)
                .enumerate()
            {
                self.piece(
                    &format!("street/{side}-sidewalk-{part}"),
                    &piece,
                    SURFACE + curb,
                    (SURFACE + curb).max(0.008),
                    "paving-tile",
                    curb > 0.,
                );
                self.children
                    .last_mut()
                    .unwrap()
                    .attributes
                    .insert("building-walk-surface".into(), Value::Boolean(true));
            }
        }
        if self.source.boolean("bollards", false) {
            let mut count = 0;
            let mut distance = 0.;
            let mut next = 1.9;
            for segment in segments {
                while next < distance + segment.span && count < 128 {
                    for (side, sign) in [1., -1.].into_iter().enumerate() {
                        if sidewalk_width(self.source, side) < 1.65 {
                            continue;
                        }
                        let point = segment.at(next - distance, sign * (half + 0.27));
                        if walks[side].iter().any(|p| fits(p, point, 0.13))
                            && self.free.iter().any(|p| fits(p, point, 0.16))
                            && !cuts.iter().any(|p| {
                                inside(point, &p[0])
                                    || (0..p[0].len()).any(|j| {
                                        distance_to(point, p[0][j], p[0][(j + 1) % p[0].len()])
                                            < 0.6
                                    })
                            })
                        {
                            self.placement(
                                &format!("street/bollard-{count}"),
                                "bollard",
                                point,
                                SURFACE + curb,
                                segment.angle(),
                                false,
                            );
                            count += 1;
                        }
                    }
                    next += 3.8;
                }
                distance += segment.span;
            }
        }
        Ok(())
    }
}
