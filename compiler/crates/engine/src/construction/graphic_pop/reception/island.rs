//! Fit a pair of continuous counter arcs around an accessible staff aisle.
use super::{
    DESK_SIGN, FitZone, InteriorOutput, OPAL_WHITE, OPERATOR_CHAIR, Point, Rect, Run, add,
    collision, collision_prism, dot, json, left, point_margin, scale, square, sub, visual, xyz,
};

const STATION: &str = "@standard/tokyo-y2k/sculpted-white/reception-island-station.geometry.json";
const TERMINAL: &str = "@standard/tokyo-y2k/furniture/translucent-crt.geometry.json";
const GUEST_AISLE: f64 = 0.92;
// The collision annulus follows the corresponding model worktop and endpoints.
const DEPTH: f64 = 0.58;
const HALF_SWEEP: f64 = 53.;
const CHAIR_STATION: f64 = 0.85;
const CHAIR_PROXY: f64 = 0.255;

#[derive(Clone, Copy)]
struct Island {
    center: Point,
    along: Point,
    front: Point,
    radius: f64,
}

impl Island {
    fn from_center(self, along: f64, front: f64) -> Point {
        add(
            self.center,
            add(scale(self.along, along), scale(self.front, front)),
        )
    }

    fn facing(self) -> f64 {
        self.along[1].atan2(self.along[0]).to_degrees()
    }

    fn opposite(self) -> Self {
        Self {
            along: scale(self.along, -1.),
            front: scale(self.front, -1.),
            ..self
        }
    }
}

fn clears_rectangle(center: Point, radius: f64, [min, max]: Rect) -> bool {
    let nearest = [
        center[0].clamp(min[0], max[0]),
        center[1].clamp(min[1], max[1]),
    ];
    let delta = sub(center, nearest);
    dot(delta, delta) >= radius * radius
}

fn layout(
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    fitted: &[Rect],
) -> Option<Island> {
    walls.iter().copied().find_map(|wall| {
        [1.58, 1.52, 1.46].into_iter().find_map(|radius| {
            let clear = radius + GUEST_AISLE;
            let end = clear + 0.08;
            if wall.span < 2. * end {
                return None;
            }
            [0.25, 0.75, 0.36, 0.64, 0.50]
                .into_iter()
                .find_map(|fraction| {
                    let station = (wall.span * fraction).clamp(end, wall.span - end);
                    let center = wall.point(station, clear + 0.02);
                    (point_margin(outline, center, clear)
                        && zone
                            .keep_clear
                            .iter()
                            .chain(fitted)
                            .all(|&shape| clears_rectangle(center, clear, shape)))
                    .then_some(Island {
                        center,
                        along: scale(wall.along, -1.),
                        front: left(wall.along),
                        radius,
                    })
                })
        })
    })
}

fn place_station(output: &mut InteriorOutput, zone: &FitZone<'_>, station: Island, suffix: &str) {
    let radius = station.radius;
    let yaw = station.facing();
    // The recessed staff-facing curve needs a surface bake. Probes leave
    // discontinuities across the inside of the arc.
    visual(
        output,
        zone.source,
        &format!("reception-island-{suffix}"),
        STATION,
        xyz(station.center, zone.floor),
        yaw,
        false,
        &json!({"outerRadius":radius}),
        "surface",
    );

    let half = HALF_SWEEP.to_radians();
    let sweep = (0..=28).map(|step| -half + 2. * half * f64::from(step) / 28.);
    let at = |angle: f64, radius| station.from_center(radius * angle.sin(), radius * angle.cos());
    collision_prism(
        output,
        zone,
        &format!("reception-island-{suffix}-collision"),
        sweep
            .clone()
            .map(|angle| at(angle, radius))
            .chain(sweep.rev().map(|angle| at(angle, radius - DEPTH))),
        1.07,
    );

    let chair = station.from_center(0., CHAIR_STATION);
    visual(
        output,
        zone.source,
        &format!("reception-operator-{suffix}"),
        OPERATOR_CHAIR,
        xyz(chair, zone.floor),
        yaw + 180.,
        false,
        &json!({"shellTint":OPAL_WHITE,"linerTint":"#a1b7c8"}),
        "probes",
    );
    collision(
        output,
        zone.source,
        &format!("reception-operator-{suffix}-collision"),
        square(chair, CHAIR_PROXY),
        zone.floor,
        0.86,
    );
}

pub(super) fn fit(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    fitted: &[Rect],
) -> bool {
    let Some(island) = layout(zone, outline, walls, fitted) else {
        return false;
    };
    place_station(output, zone, island, "arrival");
    let return_station = island.opposite();
    place_station(output, zone, return_station, "return");

    visual(
        output,
        zone.source,
        "reception-island-legend",
        DESK_SIGN,
        xyz(
            island.from_center(0.22, island.radius - 0.109),
            zone.floor + 1.07,
        ),
        island.facing() - 8.,
        false,
        &json!({"bodyTint":"#557b97","legendTint":"#ebf6fc"}),
        "probes",
    );
    visual(
        output,
        zone.source,
        "reception-island-terminal",
        TERMINAL,
        xyz(
            return_station.from_center(0., return_station.radius - 0.402),
            zone.floor + 0.755,
        ),
        island.facing(),
        false,
        &json!({"cabinetTint":"#799db6","bezelTint":"#e4eff5","shellOpacity":0.88}),
        "probes",
    );
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::construction::graphic_pop::{ring, runs};

    #[test]
    fn ring_fits_a_split_reception_but_leaves_a_shallow_room_to_the_wall_counter() {
        let source =
            superspec_aml::architecture::parse(r#"<architecture version="1" id="fit"/>"#).unwrap();
        let make = |depth: f64| FitZone {
            source: &source.root,
            outline: vec![[-6.74, -0.22], [3.52, -0.22], [3.52, depth], [-6.74, depth]],
            walls: vec![[[3.512, depth - 0.008], [-6.732, depth - 0.008]]],
            keep_clear: vec![[[-2.125, -0.145], [-0.375, 1.385]]],
            windows: Vec::new(),
            floor: 0.371,
            ceiling: 3.491,
            commons: true,
            klali_showcase: false,
        };
        let full = make(6.13);
        let waiting = [[[-6.732, 3.70], [-3.41, 6.122]]];
        let island =
            layout(&full, &ring(&full.outline), &runs(&full), &waiting).expect("clear ring");
        assert!(island.center[0] > 0.80 && island.center[0] < 1.04);
        assert!(island.center[1] > 3.50 && island.center[1] < 3.70);
        // The narrow point of both gap chords and the chair backs clear a 0.7 m player.
        assert!(2. * (island.radius - DEPTH) * (90. - HALF_SWEEP).to_radians().sin() > 1.18);
        assert!(2. * (CHAIR_STATION - CHAIR_PROXY) > 1.18);

        let shallow = make(4.20);
        assert!(layout(&shallow, &ring(&shallow.outline), &runs(&shallow), &[]).is_none());
    }
}
