//! Sculpted White reception millwork fitted to the finished walls.
mod island;

use super::{
    FitZone, InteriorOutput, LAVA_LAMP, Mount, Point, Rect, Run, Value, add, bounds, collision,
    dot, json, left, length, overlaps, point_margin, quantize, scale, spotlight, sub, text, vector,
    visual, xyz,
};
use std::f64::consts::FRAC_PI_2;
use superspec_types::diagnostic::Diagnostic;

const CURVED_WALL: &str = "@standard/tokyo-y2k/sculpted-white/curved-wall.geometry.json";
const BANQUETTE: &str = "@standard/tokyo-y2k/furniture/curved-banquette.geometry.json";
const END_SHELF: &str = "@standard/tokyo-y2k/sculpted-white/banquette-end-shelf.geometry.json";
const OPAL: &str = "@standard/tokyo-y2k/sculpted-white/recessed-opal-light.geometry.json";
const WAITING_TABLE: &str = "@standard/tokyo-y2k/furniture/retro-squircle-table.geometry.json";
const VISITOR_CHAIR: &str = "@standard/tokyo-y2k/furniture/ring-back-visitor-chair.geometry.json";
const RECEPTION_DESK: &str = "@standard/tokyo-y2k/furniture/reception-desk.geometry.json";
const OPERATOR_CHAIR: &str = "@standard/tokyo-y2k/furniture/opal-swivel-chair.geometry.json";
const DESK_SIGN: &str = "@standard/tokyo-y2k/sculpted-white/reception-desk-sign.geometry.json";
const CERAMIC: &str = "@standard/tokyo-y2k/sculpted-white/reception-ceramic.geometry.json";
const PUBLICATIONS: &str =
    "@standard/tokyo-y2k/sculpted-white/reception-publications.geometry.json";

const END_WIDTH: f64 = 0.72;
const END_DEPTH: f64 = 0.66;
const SEAT_DEPTH: f64 = 0.65;
const BACK_HEIGHT: f64 = 0.81;
const CURVE_STATIONS: usize = 24;
const JOIN_REVEAL: f64 = 0.003;
const OPAL_WHITE: &str = "#e6edf2";
const COOL_PLASTER: &str = "#eef2f6";
const MIST_BLUE: &str = "#abc1d2";

#[derive(Clone, Copy)]
struct Nook {
    corner: Point,
    end_axis: Point,
    start_axis: Point,
    radius: f64,
    reserve: Rect,
}

impl Nook {
    fn point(self, end: f64, start: f64) -> Point {
        add(
            self.corner,
            add(scale(self.end_axis, end), scale(self.start_axis, start)),
        )
    }

    fn arc(self, angle: f64, inset: f64) -> Point {
        let (sin, cos) = angle.sin_cos();
        self.point(
            self.radius - (self.radius - inset) * cos,
            self.radius - (self.radius - inset) * sin,
        )
    }

    fn shelf(self) -> Mount {
        Mount {
            origin: self.point(self.radius + JOIN_REVEAL, END_DEPTH + 0.002),
            along: self.end_axis,
            back: scale(self.start_axis, -1.),
        }
    }
}

fn fit_nook(zone: &FitZone<'_>, outline: &[[f64; 3]], walls: &[Run]) -> Option<Nook> {
    for &end_wall in walls {
        let nominal = end_wall.point(end_wall.span, 0.);
        for &start_wall in walls {
            if dot(left(end_wall.along), start_wall.along) < 0.99 {
                continue;
            }
            // Finished faces may terminate short of their intersection because
            // the physical partition is measured on its center line.
            let delta = sub(start_wall.start, nominal);
            let corner = add(nominal, scale(end_wall.along, dot(delta, end_wall.along)));
            if length(sub(corner, nominal)) > super::FACE_CORNER_LIMIT
                || length(sub(corner, start_wall.start)) > super::FACE_CORNER_LIMIT
            {
                continue;
            }
            let end_axis = scale(end_wall.along, -1.);
            let start_axis = start_wall.along;
            let across = dot(sub(end_wall.start, corner), end_axis);
            let along = dot(
                sub(start_wall.point(start_wall.span, 0.), corner),
                start_axis,
            );
            let radius = quantize((across - END_WIDTH - 0.10).min(along - 0.10).min(2.30));
            if radius < 1.55 {
                continue;
            }
            let opposite = add(
                corner,
                add(
                    scale(end_axis, radius + END_WIDTH + 0.10),
                    scale(start_axis, radius + 0.10),
                ),
            );
            let reserve = bounds(corner, opposite);
            let candidate = Nook {
                corner,
                end_axis,
                start_axis,
                radius,
                reserve,
            };
            if fits_rectangle(zone, outline, reserve) {
                return Some(candidate);
            }
        }
    }
    None
}

fn collision_prism(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    name: &str,
    points: impl IntoIterator<Item = Point>,
    height: f64,
) {
    if !output.collidable {
        return;
    }
    let profile = output.add(
        zone.source,
        "profile",
        &format!("{name}-plan"),
        [(
            "points",
            Value::Points(points.into_iter().map(|p| xyz(p, 0.)).collect()),
        )],
    );
    output.add(
        zone.source,
        "extrusion",
        name,
        [
            ("profile", text(&profile)),
            ("position", vector([0., 0., zone.floor])),
            ("distance", Value::Number(height)),
            ("visible", Value::Boolean(false)),
            ("building-role", text(name)),
        ],
    );
}

fn fitted_waiting(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    nook: Nook,
) -> Result<Option<Rect>, Diagnostic> {
    let height = quantize(zone.ceiling - zone.floor);
    let start = nook.arc(0., 0.);
    let [x, y] = scale(nook.start_axis, -1.);
    let yaw = y.atan2(x).to_degrees();
    visual(
        output,
        zone.source,
        "curved-reception-wall",
        CURVED_WALL,
        xyz(start, zone.floor),
        yaw,
        false,
        // Seat the closed cap in the plaster so it cannot share the underside plane.
        &json!({"radius":nook.radius, "height":height + 0.002, "thickness":0.14, "plasterTint":COOL_PLASTER}),
        "surface",
    );
    visual(
        output,
        zone.source,
        "fitted-reception-banquette",
        BANQUETTE,
        xyz(nook.arc(0., JOIN_REVEAL), zone.floor),
        yaw,
        false,
        &json!({"radius":nook.radius - JOIN_REVEAL, "seatDepth":SEAT_DEPTH, "backHeight":BACK_HEIGHT,
            "shellTint":OPAL_WHITE, "upholsteryTint":MIST_BLUE, "seamTint":"#879dab",
            "toeGlow":true, "toeTint":"#ecf5fc", "toeOutput":0.42}),
        "surface",
    );

    let angles = (0..=CURVE_STATIONS).map(|step| FRAC_PI_2 * step as f64 / CURVE_STATIONS as f64);
    collision_prism(
        output,
        zone,
        "curved-reception-wall-collision",
        std::iter::once(nook.corner).chain(angles.clone().map(|angle| nook.arc(angle, 0.))),
        height,
    );
    collision_prism(
        output,
        zone,
        "curved-reception-banquette-collision",
        angles
            .clone()
            .map(|angle| nook.arc(angle, SEAT_DEPTH - 0.03))
            .chain(angles.rev().map(|angle| nook.arc(angle, 0.012))),
        0.44,
    );

    let shelf = nook.shelf();
    visual(
        output,
        zone.source,
        "banquette-end-shelf",
        END_SHELF,
        xyz(shelf.origin, zone.floor),
        shelf.yaw(),
        false,
        &json!({"width":END_WIDTH,"depth":END_DEPTH,"height":BACK_HEIGHT,"caseTint":OPAL_WHITE,"lampOutput":0.76}),
        "surface",
    );
    let shelf_shape = shelf.footprint(END_WIDTH, END_DEPTH);
    collision(
        output,
        zone.source,
        "banquette-end-shelf-collision",
        shelf_shape,
        zone.floor,
        BACK_HEIGHT,
    );
    visual(
        output,
        zone.source,
        "reception-shelf-ceramic",
        CERAMIC,
        shelf.point([END_WIDTH * 0.54, 0.26, BACK_HEIGHT], zone.floor),
        shelf.yaw(),
        false,
        &json!({"glazeTint":"#6e94af"}),
        "probes",
    );
    let mut lamp_palette =
        super::lamp_palette::LampPalette::new(&zone.source.id, "reception-end-shelf");
    visual(
        output,
        zone.source,
        "reception-shelf-lava-lamp",
        LAVA_LAMP,
        shelf.point([END_WIDTH * 0.23, 0.25, BACK_HEIGHT], zone.floor),
        shelf.yaw(),
        false,
        &lamp_palette.next(),
        "probes",
    );
    // The molded case starts 34 mm above the floor, with a 187 mm recess sill.
    visual(
        output,
        zone.source,
        "reception-recess-lava-lamp",
        LAVA_LAMP,
        shelf.point([END_WIDTH * 0.50, 0.15, 0.221], zone.floor),
        shelf.yaw(),
        false,
        &lamp_palette.next(),
        "probes",
    );
    output.light(
        zone.source,
        "reception-end-shelf-light",
        spotlight(
            shelf.point([END_WIDTH * 0.50, 0.089, BACK_HEIGHT - 0.153], zone.floor),
            shelf.vector([0., 0.31, -(1_f64 - 0.31 * 0.31).sqrt()]),
            [0.96, 0.985, 1.],
            0.42,
            0.70,
            [22_f64.to_radians(), 42_f64.to_radians()],
        ),
    )?;

    let angle: f64 = 0.89;
    let normal = add(
        scale(nook.end_axis, angle.cos()),
        scale(nook.start_axis, angle.sin()),
    );
    let opal_yaw = normal[0].atan2(-normal[1]).to_degrees();
    visual(
        output,
        zone.source,
        "reception-waiting-opal",
        OPAL,
        xyz(nook.arc(angle, 0.070), zone.floor + 1.67),
        opal_yaw,
        false,
        &json!({"width":0.79, "height":0.31, "plasterTint":COOL_PLASTER, "output":0.53}),
        "surface",
    );

    let table_at = nook.point(nook.radius * 0.82, nook.radius * 0.86);
    let chair_at = add(
        table_at,
        add(scale(nook.end_axis, 1.08), scale(nook.start_axis, 0.29)),
    );
    let table_shape = square(table_at, 0.57);
    let chair_shape = square(chair_at, 0.33);
    if !fits_rectangle(zone, outline, square(table_at, 0.62))
        || !fits_rectangle(zone, outline, square(chair_at, 0.42))
        || overlaps(table_shape, shelf_shape)
        || overlaps(chair_shape, shelf_shape)
        || length(sub(table_at, nook.point(nook.radius, nook.radius))) + 0.62
            > nook.radius - SEAT_DEPTH
    {
        return Ok(None);
    }
    let table_yaw = nook.end_axis[1].atan2(nook.end_axis[0]).to_degrees() - 22.;
    visual(
        output,
        zone.source,
        "reception-waiting-table",
        WAITING_TABLE,
        xyz(table_at, zone.floor),
        table_yaw,
        false,
        &json!({"height":0.36, "topTint":"#e0eaf1", "frameTint":"#dbe6ee"}),
        "probes",
    );
    let table_axis = [table_yaw.to_radians().cos(), table_yaw.to_radians().sin()];
    collision_prism(
        output,
        zone,
        "reception-waiting-table-collision",
        [[-0.55, -0.30], [0.55, -0.30], [0.55, 0.30], [-0.55, 0.30]].map(|[x, y]| {
            add(
                table_at,
                add(scale(table_axis, x), scale(left(table_axis), y)),
            )
        }),
        0.36,
    );
    visual(
        output,
        zone.source,
        "reception-waiting-publications",
        PUBLICATIONS,
        xyz(table_at, zone.floor + 0.36),
        table_yaw + 3.,
        false,
        &json!({}),
        "probes",
    );
    let to_table = sub(table_at, chair_at);
    visual(
        output,
        zone.source,
        "reception-visitor-chair",
        VISITOR_CHAIR,
        xyz(chair_at, zone.floor),
        to_table[0].atan2(-to_table[1]).to_degrees(),
        false,
        &json!({"shellTint":OPAL_WHITE,"upholsteryTint":MIST_BLUE,"frameTint":"#a8b7c4"}),
        "probes",
    );
    collision(
        output,
        zone.source,
        "reception-visitor-chair-collision",
        chair_shape,
        zone.floor,
        0.84,
    );
    Ok(Some([
        [
            table_shape[0][0].min(chair_shape[0][0]),
            table_shape[0][1].min(chair_shape[0][1]),
        ],
        [
            table_shape[1][0].max(chair_shape[1][0]),
            table_shape[1][1].max(chair_shape[1][1]),
        ],
    ]))
}

fn square(point: Point, radius: f64) -> Rect {
    bounds(add(point, [-radius, -radius]), add(point, [radius, radius]))
}

fn fits_rectangle(zone: &FitZone<'_>, outline: &[[f64; 3]], footprint: Rect) -> bool {
    let center = scale(add(footprint[0], footprint[1]), 0.5);
    point_margin(outline, center, 0.)
        && zone
            .outline
            .iter()
            .zip(zone.outline.iter().cycle().skip(1))
            .all(|(&a, &b)| !overlaps(footprint, bounds(a, b)))
        && zone
            .keep_clear
            .iter()
            .all(|space| !overlaps(footprint, *space))
}

fn fit_desk(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    nook: Option<Nook>,
    waiting: Option<Rect>,
) {
    let desk = walls.iter().copied().find_map(|wall| {
        let width = quantize((wall.span - 1.20).min(2.64));
        if width < 1.85 {
            return None;
        }
        let half = width / 2.;
        // Run direction keeps positive depth facing the room. The desk faces
        // inward and leaves room to pass behind the operator chair.
        [0.46, 0.32, 0.60, 0.23, 0.74]
            .into_iter()
            .find_map(|station| {
                let station = wall.span * station;
                if station < half + 0.35 || station > wall.span - half - 0.35 {
                    return None;
                }
                let point = wall.point(station, 1.69);
                let along = scale(wall.along, -1.);
                let back = left(along);
                let mount = Mount {
                    origin: point,
                    along,
                    back,
                };
                let occupied = mount.region([-half - 0.14, -0.83], [half + 0.14, 1.15]);
                (fits_rectangle(zone, outline, occupied)
                    && nook.is_none_or(|fit| !overlaps(occupied, fit.reserve))
                    && waiting.is_none_or(|space| !overlaps(occupied, space)))
                .then_some((mount, width, wall.point(station, 0.)))
            })
    });
    let Some((mount, width, backing)) = desk else {
        return;
    };
    let yaw = mount.yaw();
    visual(
        output,
        zone.source,
        "reception-counter",
        RECEPTION_DESK,
        xyz(mount.origin, zone.floor),
        yaw,
        false,
        &json!({"width":width,"detail":3,"beadedLedge":true,"fasciaFinish":"opal","ledgeTint":"#edf4fa"}),
        "probes",
    );
    // Match the 80-degree public ledge and operator worktop of the catalog desk.
    let sweep = 40_f64.to_radians();
    let radius = width / (2. * sweep.sin()) - 0.052;
    let desk_arc = (0..=16).map(|i| -sweep + 2. * sweep * f64::from(i) / 16.);
    let point = |angle: f64, rho: f64| {
        let [x, y, _] = mount.point(
            [rho * angle.sin(), -0.42 + radius - rho * angle.cos(), 0.],
            0.,
        );
        [x, y]
    };
    collision_prism(
        output,
        zone,
        "reception-counter-collision",
        desk_arc
            .clone()
            .map(|angle| point(angle, radius + 0.052))
            .chain(desk_arc.rev().map(|angle| point(angle, radius - 0.630))),
        1.07,
    );
    let [x, y, _] = mount.point([0., 0.65, 0.], 0.);
    visual(
        output,
        zone.source,
        "reception-operator-chair",
        OPERATOR_CHAIR,
        xyz([x, y], zone.floor),
        yaw,
        false,
        &json!({"shellTint":OPAL_WHITE,"linerTint":"#8faabc"}),
        "probes",
    );
    collision(
        output,
        zone.source,
        "reception-operator-chair-collision",
        square([x, y], 0.30),
        zone.floor,
        0.86,
    );
    visual(
        output,
        zone.source,
        "reception-counter-legend",
        DESK_SIGN,
        mount.point([0.30, -0.38, 1.07], zone.floor),
        yaw + 6.,
        false,
        &json!({"bodyTint":"#557b97","legendTint":"#ebf6fc"}),
        "probes",
    );
    visual(
        output,
        zone.source,
        "reception-counter-opal",
        OPAL,
        xyz(add(backing, scale(mount.back, -0.071)), zone.floor + 1.73),
        yaw,
        false,
        &json!({"width":1.46,"height":0.32,"plasterTint":COOL_PLASTER,"output":0.60}),
        "surface",
    );
}

pub(super) fn fit(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    available: &[Run],
) -> Result<Option<(Point, f64)>, Diagnostic> {
    if !zone.commons {
        return Ok(None);
    }
    let nook = fit_nook(zone, outline, available);
    let waiting = match nook {
        Some(nook) => fitted_waiting(output, zone, outline, nook)?,
        None => None,
    };
    let occupied = nook
        .map(|nook| nook.reserve)
        .into_iter()
        .chain(waiting)
        .collect::<Vec<_>>();
    if !island::fit(output, zone, outline, available, &occupied) {
        fit_desk(output, zone, outline, available, nook, waiting);
    }
    Ok(nook.map(|nook| (nook.corner, nook.radius)))
}
