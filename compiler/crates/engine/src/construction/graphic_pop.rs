//! Tokyo Y2K room fittings drawn from the finished room perimeter.
mod display_stock;
mod lamp_palette;
mod meeting;
mod reception;
mod workstation;

use super::{
    interior::{FitZone, InteriorOutput, Theme},
    procedural::{text, vector},
};
use crate::geometry_recipes::definition;
use serde_json::{Value as Json, json};
use std::collections::BTreeMap;
use std::sync::Arc;
use superspec_aml::architecture::{Node, Value, quantize};
use superspec_geometry::{
    math::{self, inside},
    profile::bevel_offsets,
    triangulate,
};
use superspec_types::{
    diagnostic::Diagnostic,
    lighting::{Light, LightKind, LightRole},
};

type Point = [f64; 2];
type Rect = [Point; 2];
type Ring = Vec<[f64; 3]>;

const BANK: &str = "@standard/tokyo-y2k/graphic-pop/casework-surround.geometry.json";
const RETURN: &str = "@standard/tokyo-y2k/furniture/cubby-corner-return.geometry.json";
const LAVA_LAMP: &str = "@standard/tokyo-y2k/furniture/lava-lamp.geometry.json";
const CHAIR: &str = "@standard/tokyo-y2k/furniture/sculpted-lounge-chair.geometry.json";
const TABLE: &str = "@standard/tokyo-y2k/furniture/lounge-pedestal-table.geometry.json";
const BANK_DEPTH: f64 = 0.420;
const RETURN_DEPTH: f64 = 0.370;
const CORNER_SEAT: f64 = 0.062;
const CORNER_OFFSET: f64 = 0.005;
const CORNER_JAMB: f64 = BANK_DEPTH - CORNER_OFFSET;
const CASEWORK_ENDS: f64 = 0.124;
const STANDARD_BAY: f64 = 1.55;
const MIN_BAY: f64 = 1.22;
const MAX_BAY: f64 = 2.00;
const MAX_BAYS: u32 = 6;
const END_SCRIBE: f64 = 0.016;
const MIN_RETURN: f64 = 1.35;
const CABINET_APRON: f64 = 1.15;
const POSITION_TOLERANCE: f64 = 1e-6;
// The end of a planned edge reaches the wall centerline. A fitting reaches the
// intersection of the two finished faces, up to half a partition away.
const FACE_CORNER_LIMIT: f64 = 0.080;

fn add(a: Point, b: Point) -> Point {
    [a[0] + b[0], a[1] + b[1]]
}

fn sub(a: Point, b: Point) -> Point {
    [a[0] - b[0], a[1] - b[1]]
}

fn scale(point: Point, scalar: f64) -> Point {
    [point[0] * scalar, point[1] * scalar]
}

fn dot(a: Point, b: Point) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn length(point: Point) -> f64 {
    point[0].hypot(point[1])
}

fn left([x, y]: Point) -> Point {
    [-y, x]
}

fn xyz([x, y]: Point, z: f64) -> [f64; 3] {
    [x, y, z]
}

fn ring(outline: &[Point]) -> Ring {
    outline.iter().map(|&point| xyz(point, 0.)).collect()
}

#[derive(Clone, Copy)]
struct Run {
    start: Point,
    along: Point,
    span: f64,
}

impl Run {
    fn new([start, end]: [Point; 2]) -> Option<Self> {
        let axis = sub(end, start);
        let span = length(axis);
        (span > POSITION_TOLERANCE).then(|| Self {
            start,
            along: scale(axis, 1. / span),
            span,
        })
    }

    fn point(self, station: f64, inset: f64) -> Point {
        add(
            self.start,
            add(scale(self.along, station), scale(left(self.along), inset)),
        )
    }

    fn section(self, low: f64, high: f64) -> Self {
        Self {
            start: self.point(low, 0.),
            span: high - low,
            ..self
        }
    }
}

fn bounds(a: Point, b: Point) -> Rect {
    [
        [a[0].min(b[0]), a[1].min(b[1])],
        [a[0].max(b[0]), a[1].max(b[1])],
    ]
}

fn overlaps(a: Rect, b: Rect) -> bool {
    (0..2).all(|axis| a[0][axis] < b[1][axis] && b[0][axis] < a[1][axis])
}

fn point_margin(outline: &[[f64; 3]], point: Point, clearance: f64) -> bool {
    inside(xyz(point, 0.), outline)
        && outline
            .iter()
            .zip(outline.iter().cycle().skip(1))
            .all(|(a, b)| {
                let a = [a[0], a[1]];
                let b = [b[0], b[1]];
                let axis = sub(b, a);
                let station = (dot(sub(point, a), axis) / dot(axis, axis)).clamp(0., 1.);
                length(sub(point, add(a, scale(axis, station)))) >= clearance
            })
}

fn continuous_walls(walls: &[[Point; 2]]) -> Vec<Run> {
    let mut lines: BTreeMap<_, Vec<_>> = BTreeMap::new();
    for run in walls.iter().copied().filter_map(Run::new) {
        let line = (dot(left(run.along), run.start) * 1000.).round() as i64;
        lines
            .entry((run.along.map(|axis| axis.round() as i8), line))
            .or_default()
            .push(run);
    }
    let mut result = Vec::new();
    for mut intervals in lines.into_values() {
        intervals.sort_by(|a, b| dot(a.start, a.along).total_cmp(&dot(b.start, b.along)));
        let mut current = intervals[0];
        for run in intervals.into_iter().skip(1) {
            let station = dot(sub(run.start, current.start), current.along);
            if station <= current.span + POSITION_TOLERANCE {
                current.span = current.span.max(station + run.span);
            } else {
                result.push(current);
                current = run;
            }
        }
        result.push(current);
    }
    result
}

fn runs(zone: &FitZone<'_>) -> Vec<Run> {
    let mut runs = Vec::new();
    for wall in continuous_walls(&zone.walls) {
        // Project denied approach volumes onto each wall run before scoring its fitted length.
        let depth = bounds(wall.start, wall.point(wall.span, BANK_DEPTH));
        let mut blocked = zone
            .keep_clear
            .iter()
            .copied()
            .filter(|reserve| overlaps(depth, *reserve))
            .map(|reserve| {
                let a = dot(sub(reserve[0], wall.start), wall.along);
                let b = dot(sub(reserve[1], wall.start), wall.along);
                [a.min(b).max(0.), a.max(b).min(wall.span)]
            })
            .collect::<Vec<_>>();
        blocked.sort_by(|a, b| a[0].total_cmp(&b[0]));
        let mut start = 0_f64;
        for [low, high] in blocked.into_iter().chain([[wall.span, wall.span]]) {
            if low - start > POSITION_TOLERANCE {
                runs.push(wall.section(start, low));
            }
            start = start.max(high);
        }
    }
    runs.sort_by(|a, b| {
        b.span
            .total_cmp(&a.span)
            .then(a.start[0].total_cmp(&b.start[0]))
            .then(a.start[1].total_cmp(&b.start[1]))
            .then(a.along[0].total_cmp(&b.along[0]))
            .then(a.along[1].total_cmp(&b.along[1]))
    });
    runs
}

#[derive(Clone, Copy)]
struct Mount {
    origin: Point,
    along: Point,
    back: Point,
}

impl Mount {
    fn yaw(self) -> f64 {
        (-self.back[0]).atan2(self.back[1]).to_degrees()
    }

    fn inverted(self) -> bool {
        dot(left(self.along), self.back) < 0.
    }

    fn vector(self, [x, y, z]: [f64; 3]) -> [f64; 3] {
        xyz(add(scale(self.along, x), scale(self.back, y)), z)
    }

    fn point(self, local: [f64; 3], floor: f64) -> [f64; 3] {
        let [x, y, z] = self.vector(local);
        [self.origin[0] + x, self.origin[1] + y, floor + z]
    }

    fn footprint(self, width: f64, depth: f64) -> Rect {
        self.region([0., 0.], [width, depth])
    }

    fn region(self, low: Point, high: Point) -> Rect {
        let [x0, y0, _] = self.point(xyz(low, 0.), 0.);
        let [x1, y1, _] = self.point(xyz(high, 0.), 0.);
        bounds([x0, y0], [x1, y1])
    }
}

fn visual(
    output: &mut InteriorOutput,
    source: &Node,
    name: &str,
    asset: &str,
    position: [f64; 3],
    yaw: f64,
    mirrored: bool,
    parameters: &Json,
    baked_lighting: &str,
) -> String {
    output.add(
        source,
        "visual-item",
        name,
        [
            ("src", text(asset)),
            ("position", vector(position)),
            ("rotation", vector([0., 0., yaw])),
            ("scale", vector([if mirrored { -1. } else { 1. }, 1., 1.])),
            ("parameters", text(&parameters.to_string())),
            ("baked-lighting", text(baked_lighting)),
            ("building-shared-item", Value::Boolean(!mirrored)),
            ("building-role", text(name)),
        ],
    )
}

fn collision(
    output: &mut InteriorOutput,
    source: &Node,
    name: &str,
    [min, max]: Rect,
    floor: f64,
    height: f64,
) {
    if output.collidable {
        output.add(
            source,
            "box",
            name,
            [
                ("position", vector(xyz(min, floor))),
                ("width", Value::Number(max[0] - min[0])),
                ("depth", Value::Number(max[1] - min[1])),
                ("height", Value::Number(height)),
                ("visible", Value::Boolean(false)),
                ("building-role", text(name)),
            ],
        );
    }
}

fn spotlight(
    position: [f64; 3],
    aim: [f64; 3],
    color: [f64; 3],
    intensity: f64,
    range: f64,
    angles: [f64; 2],
) -> Light {
    Light {
        role: LightRole::Local,
        kind: LightKind::Spot,
        position: Some(position),
        aim: Some(aim),
        color,
        intensity,
        range: Some(range),
        inner_angle: Some(angles[0]),
        outer_angle: Some(angles[1]),
        ..Light::default()
    }
}

fn area_light(
    position: [f64; 3],
    aim: [f64; 3],
    color: [f64; 3],
    intensity: f64,
    radius: f64,
    range: f64,
) -> Light {
    Light {
        role: LightRole::Local,
        kind: LightKind::Area,
        position: Some(position),
        aim: Some(aim),
        color,
        intensity,
        radius: Some(radius),
        range: Some(range),
        ..Light::default()
    }
}

fn cubby_lights(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    name: &str,
    asset: &str,
    mount: Mount,
    parameters: &Json,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<(), Diagnostic> {
    let error = |message: String| {
        zone.source
            .fail("AML_GRAPHIC_POP", format!("{asset}: {message}"))
    };
    let source = superspec_catalog::supplied_text(asset, || assets(asset)).map_err(&error)?;
    // Keep the catalog's repeat conditions, offsets and insert choices. The other
    // parts have no fixture mounts and may require binary companions before AML
    // dependency discovery has made those companions available.
    let mut definition = definition::parse(asset, &source).map_err(|e| error(e.to_string()))?;
    definition.parts.retain(|part| {
        matches!(&part.generator, definition::Generator::Geometry(reference)
            if matches!(&reference.entry, definition::Entry::One(key)
                if key.ends_with("/cubby-downlight.geometry.json")))
    });
    let parameters =
        serde_json::from_value(parameters.clone()).map_err(|e| error(e.to_string()))?;
    let prepared = definition::prepare(
        &definition,
        &parameters,
        &|key| {
            assets(key).or_else(|error| {
                superspec_catalog::text(key)
                    .map(|source| Arc::<[u8]>::from(source.as_bytes()))
                    .ok_or(error)
            })
        },
        &|| false,
    )
    .map_err(|e| error(e.to_string()))?;
    display_stock::place(output, zone, name, mount, &prepared);
    for (index, lamp) in prepared
        .attachments()
        .iter()
        .filter(|lamp| lamp.name.ends_with("/emitter"))
        .enumerate()
    {
        let closed = lamp.name.starts_with("closed-front-downlight");
        let showcase = lamp.name.starts_with("showcase-pinhole-downlight");
        let tilt: f64 = if showcase { 0.31 } else { 0.54 };
        let position = [lamp.position[0], lamp.position[1], lamp.position[2] - 0.005];
        let target = mount.vector([0., tilt, -(1. - tilt * tilt).sqrt()]);
        let mut light = spotlight(
            mount.point(position, zone.floor),
            target,
            [1., 0.975, 0.94],
            if closed {
                0.24
            } else if showcase {
                0.49
            } else {
                0.68
            },
            0.64,
            [0.27, 0.60],
        );
        light.casts_shadow = false;
        output.light(zone.source, &format!("{name}-cubby-{index}"), light)?;
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct Casework {
    wall: Run,
    bank: Mount,
    bays: u32,
    bay_width: f64,
    returning: Option<(Mount, f64)>,
}

impl Casework {
    fn width(self) -> f64 {
        f64::from(self.bays) * self.bay_width + CASEWORK_ENDS
    }

    fn bounds(self) -> impl Iterator<Item = Rect> {
        std::iter::once(self.bank.footprint(self.width(), BANK_DEPTH)).chain(
            self.returning
                .map(|(mount, width)| mount.footprint(width, RETURN_DEPTH)),
        )
    }
}

fn fit_casework(zone: &FitZone<'_>, outline: &[[f64; 3]], available: &[Run]) -> Option<Casework> {
    for &wall in available {
        let opposite = left(wall.along);
        let apron = wall.point(wall.span / 2., BANK_DEPTH + CABINET_APRON / 2.);
        if !point_margin(outline, apron, CABINET_APRON / 2.) {
            continue;
        }
        // Try the actual cabinet corner at either end before falling back to a finished gable.
        for corner_is_start in [Some(true), Some(false), None] {
            let start = corner_is_start.unwrap_or(true);
            let nominal = wall.point(if start { 0. } else { wall.span }, 0.);
            let far_end = wall.point(if start { wall.span } else { 0. }, 0.);
            let bank_along = scale(wall.along, if start { -1. } else { 1. });
            let returning = available.iter().find_map(|other| {
                corner_is_start?;
                let sign = if start { 1. } else { -1. };
                if dot(left(other.along), wall.along) * sign < 0.5 {
                    return None;
                }
                let touches = other.point(if start { other.span } else { 0. }, 0.);
                let station = dot(sub(touches, nominal), wall.along);
                let corner = add(nominal, scale(wall.along, station));
                if station.abs() > FACE_CORNER_LIMIT
                    || length(sub(touches, corner)) > FACE_CORNER_LIMIT
                {
                    return None;
                }
                let along = scale(other.along, -sign);
                let other_end = other.point(if start { 0. } else { other.span }, 0.);
                let usable = dot(sub(other_end, corner), along) - CORNER_OFFSET;
                if usable < MIN_RETURN {
                    return None;
                }
                let back = scale(left(other.along), -1.);
                let origin = add(
                    add(corner, scale(along, CORNER_OFFSET)),
                    scale(back, -RETURN_DEPTH),
                );
                let mount = Mount {
                    origin,
                    along,
                    back,
                };
                let width = quantize(usable.min(1.80));
                let apron = add(origin, add(scale(along, width * 0.66), scale(back, -0.55)));
                point_margin(outline, apron, 0.51).then_some((corner, (mount, width)))
            });
            if corner_is_start.is_some() && returning.is_none() {
                continue;
            }
            let corner = returning.map_or(nominal, |(corner, _)| corner);
            let junction = if returning.is_some() {
                RETURN_DEPTH - CORNER_SEAT
            } else {
                0.
            };
            let usable =
                dot(sub(corner, far_end), bank_along) - junction - CASEWORK_ENDS - END_SCRIBE;
            if usable < MIN_BAY {
                continue;
            }
            let possible = ((usable / MIN_BAY).floor() as u32).min(MAX_BAYS);
            let bays = ((usable / STANDARD_BAY).round() as u32).clamp(1, possible);
            let bay_width = quantize((usable / f64::from(bays)).min(MAX_BAY));
            let total = f64::from(bays) * bay_width + CASEWORK_ENDS;
            let back = scale(opposite, -1.);
            let origin = add(
                add(corner, scale(bank_along, -(total + junction))),
                scale(opposite, BANK_DEPTH),
            );
            let result = Casework {
                wall,
                bank: Mount {
                    origin,
                    along: bank_along,
                    back,
                },
                bays,
                bay_width,
                returning: returning.map(|(_, item)| item),
            };
            if result
                .bounds()
                .all(|shape| zone.keep_clear.iter().all(|r| !overlaps(shape, *r)))
            {
                return Some(result);
            }
        }
    }
    None
}

fn cabinets(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    layout: Casework,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<(), Diagnostic> {
    let height = quantize(zone.ceiling - zone.floor);
    let rack = quantize((height - 0.30).min(2.40));
    let bank = json!({
        "bayCount": layout.bays,
        "bayWidth": layout.bay_width,
        "rackDepth": 0.34,
        "rackHeight": rack,
        "height": height,
        "builtIn": true,
        "flushPlinth": true,
        "wideDisplayBay": if layout.bays > 1 { 2 } else { 0 },
        "wideDisplayRow": 2,
        "wideDisplayRows": 3,
        "showcaseDepth": 0.16,
    });
    let bank_width = layout.width();
    let mut items = vec![(
        "casework-bank",
        BANK,
        layout.bank,
        bank,
        vec![layout.bank.footprint(bank_width, BANK_DEPTH)],
    )];
    if let Some((mount, width)) = layout.returning {
        items.push((
            "casework-return",
            RETURN,
            mount,
            json!({
                "width": width,
                "height": rack,
                "ceilingHeight": height,
                "flushPlinth": true,
            }),
            vec![
                mount.region([0., CORNER_SEAT], [CORNER_JAMB, RETURN_DEPTH]),
                mount.region([CORNER_JAMB, 0.], [width, RETURN_DEPTH]),
            ],
        ));
    }
    for (name, asset, mount, parameters, proxies) in items {
        visual(
            output,
            zone.source,
            name,
            asset,
            xyz(mount.origin, zone.floor),
            mount.yaw(),
            mount.inverted(),
            &parameters,
            "surface",
        );
        for (index, shape) in proxies.into_iter().enumerate() {
            collision(
                output,
                zone.source,
                &format!("{name}-collision-{index}"),
                shape,
                zone.floor,
                height,
            );
        }
        cubby_lights(output, zone, name, asset, mount, &parameters, assets)?;
    }
    let stations: &[f64] = if bank_width > 3.5 {
        &[0.28, 0.72]
    } else {
        &[0.5]
    };
    for (index, station) in stations.iter().copied().enumerate() {
        output.light(
            zone.source,
            &format!("casework-bank-bounce-{index}"),
            area_light(
                layout
                    .bank
                    .point([bank_width * station, -1.72, 1.28], zone.floor),
                layout.bank.vector([0., 1., 0.]),
                [1., 0.994, 0.981],
                3.6,
                0.92,
                4.4,
            ),
        )?;
    }
    if let Some((mount, width)) = layout.returning {
        output.light(
            zone.source,
            "casework-return-bounce",
            area_light(
                mount.point([width * 0.68, -1.72, 1.30], zone.floor),
                mount.vector([0., 1., 0.]),
                [1., 0.994, 0.981],
                3.4,
                0.84,
                4.0,
            ),
        )?;
    }
    Ok(())
}

fn lounge(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    layout: Option<Casework>,
    runs: &[Run],
) -> Option<Rect> {
    let wall = layout
        .map(|layout| layout.wall)
        .or_else(|| runs.first().copied());
    let wall = wall?;
    let clear = |point: Point, radius: f64| {
        let shape = bounds(add(point, [-radius, -radius]), add(point, [radius, radius]));
        point_margin(outline, point, radius + 0.10)
            && zone.keep_clear.iter().all(|r| !overlaps(shape, *r))
            && layout.is_none_or(|layout| layout.bounds().all(|r| !overlaps(shape, r)))
    };
    let group = [0.50, 0.36, 0.64, 0.25, 0.75]
        .into_iter()
        .find_map(|station| {
            [1.72, 2.15, 2.56].into_iter().find_map(|inset| {
                let table = wall.point(wall.span * station, inset);
                let chairs = [-0.91, 0.91]
                    .map(|offset| wall.point(wall.span * station + offset, inset + 0.46));
                (clear(table, 0.48) && chairs.iter().all(|&p| clear(p, 0.48)))
                    .then_some((table, chairs))
            })
        });
    let (table, chairs) = group?;
    for (index, position) in chairs.into_iter().enumerate() {
        let [x, y] = sub(table, position);
        let name = format!("lounge-chair-{}", index + 1);
        visual(
            output,
            zone.source,
            &name,
            CHAIR,
            xyz(position, zone.floor),
            x.atan2(-y).to_degrees(),
            false,
            &json!({"shellTint":"#1a2b53", "cushionTint":"#243b66"}),
            "probes",
        );
        collision(
            output,
            zone.source,
            &format!("{name}-collision"),
            bounds(add(position, [-0.32, -0.32]), add(position, [0.32, 0.32])),
            zone.floor,
            0.77,
        );
    }
    visual(
        output,
        zone.source,
        "lounge-table",
        TABLE,
        xyz(table, zone.floor),
        wall.along[1].atan2(wall.along[0]).to_degrees(),
        false,
        &json!({"width":0.72,"depth":0.6,"height":0.34,
            "surfaceTint":"#e1d7cb","baseTint":"#252d45","smoothCrown":true,
            "crownOutline":[[-0.36,-0.30],[0.36,-0.30],[0.36,0.30],[-0.36,0.30]]}),
        "probes",
    );
    collision(
        output,
        zone.source,
        "lounge-table-collision",
        bounds(add(table, [-0.30, -0.30]), add(table, [0.30, 0.30])),
        zone.floor,
        0.34,
    );
    Some(
        [table, chairs[0], chairs[1]]
            .into_iter()
            .fold([table, table], |[lo, hi], point| {
                [
                    [lo[0].min(point[0] - 0.48), lo[1].min(point[1] - 0.48)],
                    [hi[0].max(point[0] + 0.48), hi[1].max(point[1] + 0.48)],
                ]
            }),
    )
}

const LIP_INSET: f64 = 0.132;
const EMITTER_INSET: f64 = 0.0615;
const TRAY_RISE: f64 = 0.130;
const CEILING_EDGE_SEAT: f64 = 0.002;

struct CoveCorner {
    center: Point,
    start: Point,
    sweep: f64,
    radius: f64,
}

impl CoveCorner {
    fn ring(corners: &[Self], inset: f64) -> Ring {
        corners
            .iter()
            .flat_map(|corner| {
                // Constant angular stations keep corresponding profiles aligned through the turn.
                (0..=8).map(move |segment| {
                    let [x, y] = corner.start;
                    let (sin, cos) = (corner.sweep * f64::from(segment) / 8.).sin_cos();
                    let radial = [x * cos - y * sin, x * sin + y * cos];
                    let radius = corner.radius - inset * corner.sweep.signum();
                    xyz(add(corner.center, scale(radial, radius)).map(quantize), 0.)
                })
            })
            .collect()
    }
}

fn cove_corners(
    outline: &[Point],
    border: f64,
    wall_curve: Option<(Point, f64)>,
) -> Option<Vec<CoveCorner>> {
    // Collinear splits are architectural slots, not bends in the ceiling.
    let corners: Vec<_> = (0..outline.len())
        .filter_map(|i| {
            let prev = outline[(i + outline.len() - 1) % outline.len()];
            let here = outline[i];
            let next = outline[(i + 1) % outline.len()];
            let a = Run::new([prev, here])?.along;
            let b = Run::new([here, next])?.along;
            (dot(a, b).abs() < 0.01).then_some((
                add(here, scale(add(left(a), left(b)), border)),
                a,
                b,
            ))
        })
        .collect();
    if corners.len() < 4 {
        return None;
    }
    (0..corners.len())
        .map(|index| {
            let (point, a, b) = corners[index];
            let prev = corners[(index + corners.len() - 1) % corners.len()].0;
            let next = corners[(index + 1) % corners.len()].0;
            let incoming = dot(sub(point, prev), a);
            let outgoing = dot(sub(next, point), b);
            let finished_corner = sub(point, scale(add(left(a), left(b)), border));
            let radius = wall_curve
                .filter(|(corner, _)| length(sub(*corner, finished_corner)) < FACE_CORNER_LIMIT)
                .map_or((incoming.min(outgoing) * 0.28).min(0.60), |(_, radius)| {
                    (radius - border).min(incoming.min(outgoing) - 0.60)
                });
            if radius <= LIP_INSET + 0.017 {
                return None;
            }
            let turn = dot(left(a), b).signum();
            Some(CoveCorner {
                center: add(point, scale(sub(b, a), radius)),
                start: scale(b, -1.),
                sweep: std::f64::consts::FRAC_PI_2 * turn,
                radius,
            })
        })
        .collect()
}

struct Cove {
    boundary: Ring,
    upstand_inner: Ring,
    lip_inner: Ring,
    light_shield: Ring,
    optic_outer: Ring,
    optic_inner: Ring,
    emitters: Ring,
}

fn fit_cove(
    outline: &[Point],
    perimeter: &Ring,
    cabinet: bool,
    wall_curve: Option<(Point, f64)>,
) -> Option<Cove> {
    let borders: &[f64] = if cabinet {
        &[0.64, 0.52]
    } else {
        &[0.64, 0.48, 0.34, 0.25]
    };
    borders.iter().copied().find_map(|border| {
        let corners = cove_corners(outline, border, wall_curve)?;
        let rings = [0., 0.022, 0.107, LIP_INSET, 0.054, 0.069, EMITTER_INSET]
            .map(|inset| CoveCorner::ring(&corners, inset));
        let valid_band = |outer: &Ring, inner: &Ring| {
            triangulate(vec![outer.clone(), inner.clone()], &[], &[]).is_ok()
        };
        if !valid_band(perimeter, &rings[0])
            || !valid_band(&rings[0], &rings[1])
            || !valid_band(&rings[0], &rings[3])
            || !valid_band(&rings[2], &rings[3])
            || !valid_band(&rings[4], &rings[5])
        {
            return None;
        }
        let [
            boundary,
            upstand_inner,
            light_shield,
            lip_inner,
            optic_outer,
            optic_inner,
            emitters,
        ] = rings;
        Some(Cove {
            boundary,
            upstand_inner,
            lip_inner,
            light_shield,
            optic_outer,
            optic_inner,
            emitters,
        })
    })
}

fn profile_slab(
    output: &mut InteriorOutput,
    source: &Node,
    name: &str,
    outer: Ring,
    hole: Option<Ring>,
    material: &str,
    underside: f64,
    thickness: f64,
) -> String {
    let profile = output.add(
        source,
        "profile",
        &format!("{name}-profile"),
        [("points", Value::Points(outer))],
    );
    if let Some(points) = hole {
        output.add_profile_hole(source, &profile, points);
    }
    output.add(
        source,
        "slab",
        name,
        [
            ("profile", text(&profile)),
            ("elevation", Value::Number(quantize(underside + thickness))),
            ("thickness", Value::Number(thickness)),
            ("material", text(material)),
            ("collidable", Value::Boolean(false)),
            ("playable", Value::Boolean(false)),
            ("building-role", text(name)),
        ],
    );
    profile
}

fn panel_seams(perimeter: &Ring) -> Vec<Ring> {
    const JOINT_WIDTH: f64 = 0.008;
    const END_MARGIN: f64 = 0.055;
    let [min, max] = perimeter.iter().fold(
        [[f64::INFINITY; 2], [f64::NEG_INFINITY; 2]],
        |[min, max], &[x, y, _]| {
            [
                [min[0].min(x), min[1].min(y)],
                [max[0].max(x), max[1].max(y)],
            ]
        },
    );
    let spans = sub(max, min);
    let axis = usize::from(spans[1] > spans[0]);
    let across = 1 - axis;
    let bays = ((spans[axis] / 2.10).round() as u32).clamp(1, 24);
    let point = |station, span| {
        let mut point = [0.; 2];
        point[axis] = station;
        point[across] = span;
        point
    };
    let mut seams = Vec::new();
    for bay in 1..bays {
        let station = min[axis] + spans[axis] * f64::from(bay) / f64::from(bays);
        let mut intersections = Vec::new();
        for (a, b) in perimeter.iter().zip(perimeter.iter().cycle().skip(1)) {
            if (station < a[axis]) != (station < b[axis]) {
                let t = (station - a[axis]) / (b[axis] - a[axis]);
                intersections.push(a[across] + (b[across] - a[across]) * t);
            }
        }
        intersections.sort_by(f64::total_cmp);
        for pair in intersections.chunks_exact(2) {
            let lo = pair[0] + END_MARGIN;
            let hi = pair[1] - END_MARGIN;
            if hi - lo < 0.40 {
                continue;
            }
            let a = station - JOINT_WIDTH / 2.;
            let b = station + JOINT_WIDTH / 2.;
            let corners = [point(a, lo), point(b, lo), point(b, hi), point(a, hi)];
            if corners.iter().all(|&p| point_margin(perimeter, p, 0.02)) {
                seams.push(ring(&corners));
            }
        }
    }
    seams
}

fn ceiling_panels(
    output: &mut InteriorOutput,
    source: &Node,
    name: &str,
    outline: Ring,
    plaster: &str,
    z: f64,
) {
    let seams = panel_seams(&outline);
    if seams.is_empty() {
        profile_slab(output, source, name, outline, None, plaster, z, 0.018);
        return;
    }
    // The shared plenum closes narrow panel joints 9 mm above the finished face.
    profile_slab(
        output,
        source,
        &format!("{name}-backing"),
        outline.clone(),
        None,
        plaster,
        z + 0.010,
        0.008,
    );
    let profile = profile_slab(output, source, name, outline, None, plaster, z, 0.009);
    for seam in seams {
        output.add_profile_hole(source, &profile, seam);
    }
}

fn linear_cove_wash(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    emitters: &[[f64; 3]],
    theme: Theme,
) -> Result<(), Diagnostic> {
    let runs = emitters
        .iter()
        .zip(emitters.iter().cycle().skip(1))
        .filter_map(|(a, b)| Run::new([[a[0], a[1]], [b[0], b[1]]]))
        .collect::<Vec<_>>();
    let perimeter: f64 = runs.iter().map(|run| run.span).sum();
    let samples = ((perimeter / 0.45).ceil() as usize).clamp(8, 40);
    let interval = perimeter / samples as f64;
    // Approximate the concealed linear emitter with overlapping Lambertian discs.
    // Keep power per metre independent of the number of discs used on a given tray.
    let radius = (interval * 0.57).clamp(0.11, 0.30);
    let mut runs = runs.into_iter();
    let Some(mut run) = runs.next() else {
        return Ok(());
    };
    let mut used = 0.;
    for i in 0..samples {
        let distance = interval * (i as f64 + 0.5);
        while distance > used + run.span {
            let Some(next) = runs.next() else { break };
            used += run.span;
            run = next;
        }
        let aim = xyz(scale(left(run.along), 0.21), (1_f64 - 0.21 * 0.21).sqrt());
        output.light(
            zone.source,
            &format!("cove-wash-{i}"),
            area_light(
                xyz(
                    run.point((distance - used).min(run.span), 0.),
                    zone.ceiling + 0.052,
                ),
                aim,
                if theme != Theme::GraphicPop {
                    [0.965, 0.988, 1.]
                } else {
                    [1., 0.985, 0.965]
                },
                interval * 0.24 / (radius * radius),
                radius,
                1.15,
            ),
        )?;
    }
    Ok(())
}

fn fit_ceiling(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: Ring,
    casework: bool,
    wall_curve: Option<(Point, f64)>,
    theme: Theme,
) -> Result<(), Diagnostic> {
    let source = zone.source;
    let cool = theme != Theme::GraphicPop;
    // Bury the ceiling edge in the room lining instead of sharing its exterior
    // plane. The canonical ceiling and the rounded cove datum are independent.
    let edge_offsets =
        bevel_offsets(&outline).map_err(|message| super::interior::room_error(source, message))?;
    let outline = outline
        .into_iter()
        .zip(edge_offsets)
        .map(|(point, outward)| math::sub(point, math::scale(outward, CEILING_EDGE_SEAT)))
        .collect();
    let plaster = output.add(
        source,
        "material",
        "plaster-ceiling",
        [
            ("color", text(if cool { "#edf3f8" } else { "#ebe8df" })),
            ("roughness", Value::Number(0.78)),
            (
                "recipe",
                text("@standard/tokyo-y2k/sculpted-white/chalk-plaster.material.ts"),
            ),
            ("recipe-mapping", text("metric")),
            (
                "recipe-parameters",
                text(if cool {
                    r#"{"tint":[0.847,0.896,0.939],"roughness":0.78}"#
                } else {
                    r#"{"tint":[0.829,0.806,0.738],"roughness":0.78}"#
                }),
            ),
            ("recipe-texel-density", Value::Number(32.)),
        ],
    );
    let z = zone.ceiling;
    let Some(cove) = (zone.commons || cool)
        .then(|| fit_cove(&zone.outline, &outline, casework, wall_curve))
        .flatten()
    else {
        ceiling_panels(output, source, "ceiling-field", outline, &plaster, z);
        return Ok(());
    };
    let opal = output.add(
        source,
        "material",
        "opal-cove",
        [
            ("color", text(if cool { "#f2f8ff" } else { "#f1eee7" })),
            ("roughness", Value::Number(0.45)),
            ("emissive", text(if cool { "#f1f7ff" } else { "#f6f1e8" })),
            ("emissive-strength", Value::Number(1.20)),
        ],
    );
    ceiling_panels(
        output,
        source,
        "ceiling-tray",
        cove.boundary.clone(),
        &plaster,
        z + TRAY_RISE,
    );
    for (name, outer, hole, finish, underside, thickness) in [
        (
            "ceiling-field",
            outline,
            Some(cove.boundary.clone()),
            &plaster,
            z,
            0.018,
        ),
        (
            "cove-upstand",
            cove.boundary.clone(),
            Some(cove.upstand_inner),
            &plaster,
            z + 0.018,
            0.112,
        ),
        (
            "cove-lip",
            cove.boundary,
            Some(cove.lip_inner.clone()),
            &plaster,
            z,
            0.042,
        ),
        (
            "cove-shield",
            cove.light_shield,
            Some(cove.lip_inner),
            &plaster,
            z + 0.042,
            0.014,
        ),
        (
            "cove-diffuser",
            cove.optic_outer,
            Some(cove.optic_inner),
            &opal,
            z + 0.042,
            0.007,
        ),
    ] {
        profile_slab(
            output, source, name, outer, hole, finish, underside, thickness,
        );
    }
    linear_cove_wash(output, zone, &cove.emitters, theme)
}

fn room_fill(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    theme: Theme,
    conference: Option<meeting::Conference>,
) -> Result<(), Diagnostic> {
    if let Some(conference) = conference {
        conference.light(output, zone)?;
    }
    let [min, max] = zone.outline.iter().fold(
        [[f64::INFINITY; 2], [f64::NEG_INFINITY; 2]],
        |[min, max], &[x, y]| {
            [
                [min[0].min(x), min[1].min(y)],
                [max[0].max(x), max[1].max(y)],
            ]
        },
    );
    let [width, depth] = sub(max, min);
    let columns = ((width / 3.65).ceil() as u32).clamp(1, 4);
    let rows = ((depth / 3.65).ceil() as u32).clamp(1, 3);
    let step = [width / f64::from(columns), depth / f64::from(rows)];
    let radius = (step[0].min(step[1]) * 0.28).clamp(0.22, 0.93);
    for row in 0..rows {
        for column in 0..columns {
            let point = add(
                min,
                [
                    step[0] * (f64::from(column) + 0.5),
                    step[1] * (f64::from(row) + 0.5),
                ],
            );
            if conference.is_some_and(|conference| conference.covers_room_fill(point))
                || !point_margin(outline, point, radius + 0.14)
            {
                continue;
            }
            output.light(
                zone.source,
                &format!("broad-room-fill-{column}-{row}"),
                area_light(
                    xyz(point, zone.ceiling - 0.036),
                    [0., 0., -1.],
                    [0.987, 0.992, 1.],
                    (step[0] * step[1] * 2.12).clamp(10., 26.),
                    radius,
                    6.3,
                ),
            )?;
        }
    }
    // A diffuse upward contribution keeps the center plaster from going black
    // in a deep room without exposing a second set of cast downlight spots.
    for station in [0.32, 0.68] {
        let point = add(min, [width * station, depth * 0.50]);
        if point_margin(outline, point, 0.95) {
            output.light(
                zone.source,
                &format!("plaster-bounce-{}", (station * 100.) as u32),
                area_light(
                    xyz(point, zone.floor + 0.58),
                    [0., 0., 1.],
                    if theme != Theme::GraphicPop {
                        [0.960, 0.984, 1.]
                    } else {
                        [1., 0.974, 0.94]
                    },
                    if zone.commons { 6.1 } else { 4.8 },
                    0.82,
                    5.7,
                ),
            )?;
        }
    }
    Ok(())
}

fn services(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    runs: &[Run],
    casework: Option<Casework>,
    theme: Theme,
) -> Result<(), Diagnostic> {
    let cool = theme != Theme::GraphicPop;
    let clearance = if zone.commons { 0.32 } else { 0.23 };
    let mut downlights = Vec::new();
    for &wall in runs.iter().filter(|wall| wall.span >= 1.30) {
        for station in [0.28, 0.72] {
            let point = wall.point(wall.span * station, clearance + 0.12);
            if point_margin(outline, point, clearance)
                && casework.is_none_or(|plan| {
                    plan.bounds().all(|r| {
                        !overlaps(r, bounds(add(point, [-0.10; 2]), add(point, [0.10; 2])))
                    })
                })
                && downlights
                    .iter()
                    .all(|&other| length(sub(point, other)) > 1.50)
            {
                downlights.push(point);
            }
        }
        if downlights.len() >= 4 {
            break;
        }
    }
    let source = zone.source;
    let fixture_opal = (!downlights.is_empty()).then(|| {
        output.add(
            source,
            "material",
            "downlight-opal-finish",
            [
                ("color", text("#f1eee7")),
                ("roughness", Value::Number(0.45)),
                ("emissive", text(if cool { "#f1f7ff" } else { "#f6f1e8" })),
                ("emissive-strength", Value::Number(1.10)),
            ],
        )
    });
    let fixture_metal = (!downlights.is_empty()).then(|| {
        output.add(
            source,
            "material",
            "downlight-satin-finish",
            [
                ("color", text("#c5c8c6")),
                ("roughness", Value::Number(0.41)),
                ("metalness", Value::Number(0.54)),
            ],
        )
    });
    for (index, point) in downlights.into_iter().enumerate() {
        let finishes = [
            (
                "bezel",
                0.082,
                0.016,
                -0.008,
                fixture_metal.as_deref().unwrap(),
            ),
            (
                "lens",
                0.064,
                0.010,
                -0.013,
                fixture_opal.as_deref().unwrap(),
            ),
        ];
        for (name, radius, height, offset, material) in finishes {
            output.add(
                source,
                "cylinder",
                &format!("downlight-{index}-{name}"),
                [
                    ("position", vector(xyz(point, zone.ceiling + offset))),
                    ("radius", Value::Number(radius)),
                    ("height", Value::Number(height)),
                    ("segments", Value::Number(40.)),
                    ("material", text(material)),
                    ("collidable", Value::Boolean(false)),
                ],
            );
        }
        output.light(
            source,
            &format!("ceiling-pool-{index}"),
            spotlight(
                xyz(point, zone.ceiling - 0.025),
                [0., 0., -1.],
                if cool {
                    [0.967, 0.985, 1.]
                } else {
                    [1., 0.97, 0.90]
                },
                if zone.commons { 2.1 } else { 2.7 },
                4.2,
                [0.33, 0.88],
            ),
        )?;
    }
    if zone.commons
        && let Some(&wall) = runs.iter().find(|wall| {
            wall.span >= 3.1
                && [0.5, 1.5, 2.5]
                    .into_iter()
                    .all(|station| point_margin(outline, wall.point(station, 0.27), 0.23))
                && casework.is_none_or(|plan| {
                    plan.bounds().all(|r| {
                        !overlaps(r, bounds(wall.point(0.25, 0.04), wall.point(2.75, 0.50)))
                    })
                })
        })
    {
        let yaw = wall.along[1].atan2(wall.along[0]).to_degrees();
        let trim = if cool { "#dce4ec" } else { "#e5e0d7" };
        let panel = if cool { "#edf3f8" } else { "#ebe8df" };
        for (name, station, asset, parameters) in [
            (
                "supply-grille",
                0.5,
                "ceiling-air-grille",
                json!({"width":0.52,"depth":0.28,"trimTint":trim,"airTint":"#626a73"}),
            ),
            (
                "return-grille",
                1.5,
                "ceiling-air-grille",
                json!({"width":0.50,"depth":0.28,"trimTint":trim,"airTint":"#626a73"}),
            ),
            (
                "service-access",
                2.5,
                "ceiling-access-hatch",
                json!({"width":0.46,"depth":0.46,"trimTint":trim,"panelTint":panel}),
            ),
        ] {
            visual(
                output,
                source,
                name,
                &format!("@standard/tokyo-y2k/architecture/{asset}.geometry.json"),
                xyz(wall.point(station, 0.27), zone.ceiling),
                yaw,
                false,
                &parameters,
                "probes",
            );
        }
    }
    Ok(())
}

pub(super) fn fit(
    zone: &FitZone<'_>,
    output: &mut InteriorOutput,
    theme: Theme,
    meeting_number: Option<usize>,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<(), Diagnostic> {
    let outline = ring(&zone.outline);
    let available = runs(zone);
    let height = zone.ceiling - zone.floor;
    let casework =
        (theme == Theme::GraphicPop && zone.commons && (2.52..=3.60).contains(&quantize(height)))
            .then(|| fit_casework(zone, &outline, &available))
            .flatten();
    if let Some(layout) = casework {
        cabinets(output, zone, layout, assets)?;
    }
    let (wall_curve, conference) = if zone.commons {
        match theme {
            Theme::SculptedWhite => (reception::fit(output, zone, &outline, &available)?, None),
            Theme::BlueGlass => (
                None,
                meeting::fit(output, zone, &outline, &available, meeting_number),
            ),
            Theme::GraphicPop => {
                let lounge = lounge(output, zone, &outline, casework, &available);
                workstation::place(output, zone, &outline, &available, casework, lounge)?;
                (None, None)
            }
        }
    } else {
        (None, None)
    };
    services(output, zone, &outline, &available, casework, theme)?;
    room_fill(output, zone, &outline, theme, conference)?;
    fit_ceiling(output, zone, outline, casework.is_some(), wall_curve, theme)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn panel_joints_fit_both_arms_of_a_concave_ceiling() {
        let outline = [[0., 0.], [8., 0.], [8., 3.], [5., 3.], [5., 6.], [0., 6.]];
        let perimeter = ring(&outline);
        let seams = panel_seams(&perimeter);
        assert_eq!(seams.len(), 3);
        assert!(
            seams
                .iter()
                .all(|seam| seam.iter().all(|point| inside(*point, &perimeter)))
        );
        assert!(seams[0].iter().any(|point| point[1] > 5.));
        assert!(seams[2].iter().all(|point| point[1] < 3.));
        triangulate(std::iter::once(perimeter).chain(seams).collect(), &[], &[]).unwrap();
    }

    #[test]
    fn reception_cove_and_waiting_wall_share_a_center() {
        let outline = [[0., 0.], [8., 0.], [8., 5.], [0., 5.]];
        let corners = cove_corners(&outline, 0.64, Some(([0., 5.], 2.30))).unwrap();
        assert!(length(sub(corners[3].center, [2.3, 2.7])) < 1e-9);
        assert!((corners[3].radius - 1.66).abs() < 1e-9);
        assert_eq!(corners[0].radius, 0.60);
    }

    #[test]
    fn cove_follows_both_arms_of_a_joined_plan() {
        let outline = [[0., 0.], [8., 0.], [8., 3.], [5., 3.], [5., 6.], [0., 6.]];
        let perimeter = ring(&outline);
        let cove =
            fit_cove(&outline, &perimeter, true, None).expect("continuous cove around a joined L");
        assert!(cove.boundary.iter().any(|p| p[0] > 7. && p[1] < 2.));
        assert!(cove.boundary.iter().any(|p| p[0] < 4. && p[1] > 5.));
        assert!(cove.boundary.iter().all(|p| inside(*p, &perimeter)));
        let narrow = [[0., 0.], [6., 0.], [6., 0.65], [0., 0.65]];
        assert!(fit_cove(&narrow, &ring(&narrow), false, None).is_none());
    }

    #[test]
    fn casework_wraps_the_finished_faces_and_keeps_the_door_approach_clear() {
        let document =
            superspec_aml::architecture::parse(r#"<architecture version="1" id="casework-test"/>"#)
                .unwrap();
        let zone = FitZone {
            source: &document.root,
            outline: vec![[0., 0.], [8., 0.], [8., 5.], [0., 5.]],
            walls: vec![
                [[0., 0.075], [8., 0.075]],
                [[7.992, 0.], [7.992, 5.]],
                [[8., 4.992], [0., 4.992]],
                [[0.075, 5.], [0.075, 0.]],
            ],
            keep_clear: vec![[[0., 0.], [1.43, 1.38]]],
            windows: Vec::new(),
            floor: 0.371,
            ceiling: 3.071,
            commons: true,
            klali_showcase: false,
        };
        let plan = fit_casework(&zone, &ring(&zone.outline), &runs(&zone)).unwrap();
        let (returning, width) = plan.returning.expect("cabinet continues at a solid corner");
        let [bank_x, bank_y, _] = plan.bank.point([plan.width(), 0., 0.], 0.);
        let [return_x, return_y, _] = returning.point([CORNER_JAMB, CORNER_SEAT, 0.], 0.);
        assert!(length(sub([bank_x, bank_y], [return_x, return_y])) < POSITION_TOLERANCE);
        assert!((MIN_RETURN..=1.8).contains(&width));
        assert!(
            plan.bounds()
                .all(|shape| !overlaps(shape, zone.keep_clear[0]))
        );
    }
}
