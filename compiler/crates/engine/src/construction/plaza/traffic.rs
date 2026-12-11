//! Industrial traffic follows road chainage. Crossings continue actual staff aisles.
use super::{linework::Lines, *};
use superspec_geometry::math::stations;

pub(super) const AISLE_HALF: f64 = 0.72;
pub(super) const AISLE_OFFSET: f64 = 1.18;

pub(super) struct Landing {
    pub(super) wall: Front,
    pub(super) aisle: f64,
}

struct RoadStations<'a> {
    points: &'a [V3],
    cuts: Vec<f64>,
}

impl RoadStations<'_> {
    fn frame(&self, station: f64) -> Front {
        let i = self
            .cuts
            .partition_point(|s| *s < station)
            .clamp(1, self.points.len() - 1);
        let segment = Front::between(self.points[i - 1], self.points[i]);
        Front {
            start: segment.at((station - self.cuts[i - 1]).clamp(0., segment.span), 0.),
            ..segment
        }
    }
}

struct Crossing {
    wall: Front,
    aisle: f64,
    from: f64,
    to: f64,
    station: f64,
    // Portion of road chainage occupied by this skew crossing.
    approach: f64,
}

/// Intersect the road outline with the centre of the pedestrian aisle.
/// A concave road may intersect it repeatedly; take the two edges immediately
/// bracketing this particular intersection with the road centreline.
fn road_interval(ring: &[V3], wall: Front, aisle: f64, x: f64) -> Option<(f64, f64)> {
    let mut ends = (f64::NEG_INFINITY, f64::INFINITY);
    let depth = |p| dot(sub(p, wall.start), normal(wall.axis)) - aisle;
    for (&a, &b) in ring.iter().zip(ring.iter().cycle().skip(1)) {
        let (ya, yb) = (depth(a), depth(b));
        if (ya > 0.) == (yb > 0.) {
            continue;
        }
        let k = dot(sub(lerp(a, b, ya / (ya - yb)), wall.start), wall.axis);
        if k < x {
            ends.0 = ends.0.max(k);
        } else {
            ends.1 = ends.1.min(k);
        }
    }
    (ends.0.is_finite() && ends.1.is_finite()).then_some(ends)
}

fn crossings(
    road: &Road,
    stations: &RoadStations<'_>,
    walks: &[Landing],
    aisles: &[Plot],
    width: f64,
) -> Vec<Crossing> {
    let mut found = Vec::<Crossing>::new();
    for (index, landing) in walks.iter().enumerate() {
        let wall = landing.wall;
        let aisle = landing.aisle;
        if walks[..index]
            .iter()
            .any(|w| w.wall.start == wall.start && w.wall.axis == wall.axis)
        {
            continue;
        }
        for (i, segment) in road.points().windows(2).enumerate() {
            let along = Front::between(segment[0], segment[1]);
            let incidence = dot(along.axis, normal(wall.axis));
            // Crossing nearly along a traffic lane gives excessively long exposure.
            if incidence.abs() < 0.48 {
                continue;
            }
            let target = (aisle - dot(sub(along.start, wall.start), normal(wall.axis))) / incidence;
            if !(0.0..=along.span).contains(&target) {
                continue;
            }
            let x = dot(sub(along.at(target, 0.), wall.start), wall.axis);
            let Some((from, to)) = road_interval(&road.ring, wall, aisle, x) else {
                continue;
            };
            if to - from > width * 2.3 {
                continue;
            }
            // Test the full width of the two landings. Sampling the centre alone
            // would accept a narrow wedge between a gate and a planted verge.
            let landed = |direction: f64| {
                [-0.6, 0., 0.6].into_iter().all(|offset| {
                    let Some((a, b)) = road_interval(&road.ring, wall, aisle + offset, x) else {
                        return false;
                    };
                    let p = wall.at(
                        if direction < 0. { a - 0.55 } else { b + 0.55 },
                        aisle + offset,
                    );
                    aisles.iter().any(|aisle| fits(aisle, p, 0.09))
                })
            };
            let station = stations.cuts[i] + target;
            if landed(-1.) && landed(1.) && found.iter().all(|c| (c.station - station).abs() > 10.)
            {
                let skew = dot(along.axis, wall.axis).abs();
                let approach = 0.82 / incidence.abs() + (to - from) * skew * 0.5;
                found.push(Crossing {
                    wall,
                    aisle,
                    from,
                    to,
                    station,
                    approach,
                });
            }
        }
    }
    found
}

fn hold_line(lines: &mut Lines, plot: &Plot, frame: Front, half: f64) {
    let reach = half - 0.27;
    let bar = frame.bounds(-0.13, 0.13, -reach, reach);
    if bar.iter().all(|&p| fits(plot, p, 0.04)) {
        lines.fill(plot, &bar);
    }
}

impl Floor<'_> {
    pub(super) fn terminal_traffic(&mut self, road: &Road, plot: &Plot) -> Vec<Plot> {
        let stations = RoadStations {
            points: road.points(),
            cuts: stations(road.points()),
        };
        let end = *stations.cuts.last().unwrap();
        let width = self.source.number("path-width", 6.);
        let half = width / 2.;
        let crossings = crossings(
            road,
            &stations,
            &self.staff_walks,
            &self.staff_aisles,
            width,
        );
        let mut white = Lines::default();
        for c in &crossings {
            let n = ((c.to - c.from) / 0.72).round().clamp(2., 36.) as usize;
            let stripe_pitch = (c.to - c.from) / n as f64;
            // Carry zebra bars right up to an oblique shoulder using the fitted road as the mask.
            for k in -2..n as i32 + 2 {
                let x = c.from + (f64::from(k) + 0.5) * stripe_pitch;
                white.fill(
                    plot,
                    &c.wall.bounds(
                        x - stripe_pitch * 0.24,
                        x + stripe_pitch * 0.24,
                        c.aisle - AISLE_HALF,
                        c.aisle + AISLE_HALF,
                    ),
                );
            }
            if c.station > c.approach + 2.0 {
                hold_line(
                    &mut white,
                    plot,
                    stations.frame(c.station - c.approach - 1.2),
                    half,
                );
            }
        }
        // A one-way yard control line sits inside the exit opening. A nearby
        // staff crossing already controls this approach and needs no second bar.
        let gate = end - (0.45 * width).max(1.7);
        let has_exit_line = !road.continues_at_exit
            && end > 10.
            && crossings
                .iter()
                .all(|c| (gate - c.station).abs() > c.approach + 4.);
        if has_exit_line {
            hold_line(&mut white, plot, stations.frame(gate), half);
        }
        white.finish(self, "route/traffic-paint", 0.014, "plaza-traffic-white");
        // Cut shoulders at the same confirmed pedestrian openings. The mask
        // extends past each oblique shoulder; paint stays on this fitted road.
        crossings
            .iter()
            .map(|c| {
                vec![c.wall.bounds(
                    c.from - 2.,
                    c.to + 2.,
                    c.aisle - AISLE_HALF - 0.08,
                    c.aisle + AISLE_HALF + 0.08,
                )]
            })
            .collect()
    }
}
