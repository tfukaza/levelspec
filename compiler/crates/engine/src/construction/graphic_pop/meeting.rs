//! Fit a Blue Glass conference suite to the finished ground-floor room.
use super::{
    Diagnostic, FitZone, InteriorOutput, Point, Rect, Run, add, area_light, bounds, collision,
    inside, json, left, length, overlaps, scale, sub, visual, xyz,
};

const TABLE: &str = "@standard/tokyo-y2k/furniture/conference-table.geometry.json";
const CHAIR: &str = "@standard/tokyo-y2k/furniture/opal-swivel-chair.geometry.json";
const SCREEN: &str = "@standard/tokyo-y2k/blue-glass/meeting-screen.geometry.json";
const WALL_GRAPHIC: &str = "@standard/tokyo-y2k/blue-glass/meeting-wall-graphic.geometry.json";
const CHAIR_RADIUS: f64 = 0.325;
const CHAIR_SETBACK: f64 = 0.40;
const MAIN_AISLE: f64 = 1.10;
const MINIMUM_LENGTH: f64 = 1.60;
const MINIMUM_WIDTH: f64 = 0.90;
// The outline is on the partition centerline. Include half the partition and a fitting gap.
const WALL_MARGIN: f64 = 0.10;

#[derive(Clone, Copy)]
pub(super) struct Conference {
    center: Point,
    axis: usize,
    length: f64,
    width: f64,
    aisle: Rect,
}

impl Conference {
    pub(super) fn covers_room_fill(self, point: Point) -> bool {
        (0..2).all(|axis| (self.aisle[0][axis]..=self.aisle[1][axis]).contains(&point[axis]))
    }

    pub(super) fn light(
        self,
        output: &mut InteriorOutput,
        zone: &FitZone<'_>,
    ) -> Result<(), Diagnostic> {
        // The Blue Glass demo uses a front, middle and back soft fill. Follow
        // the fitted table axis and lower the output in compact rooms.
        let strength = (self.length / 3.65).clamp(0.58, 1.);
        for (index, (station, radius, intensity)) in
            [(-0.48, 0.36, 36.), (0., 0.41, 38.), (0.48, 0.36, 36.)]
                .into_iter()
                .enumerate()
        {
            let point = at(self.center, self.axis, station * self.length, 0.);
            let mut light = area_light(
                xyz(point, zone.ceiling - 0.036),
                [0., 0., -1.],
                [0.98, 0.99, 1.],
                intensity * strength,
                radius,
                5.7,
            );
            light.runtime = Some(false);
            output.light(zone.source, &format!("meeting-soft-fill-{index}"), light)?;
        }
        Ok(())
    }
}

fn at(mut center: Point, axis: usize, along: f64, across: f64) -> Point {
    center[axis] += along;
    center[1 - axis] += across;
    center
}

fn rectangle(center: Point, axis: usize, along: f64, across: f64) -> Rect {
    [
        at(center, axis, -along / 2., -across / 2.),
        at(center, axis, along / 2., across / 2.),
    ]
}

fn clears_outline(outline: &[[f64; 3]], rect: Rect) -> bool {
    fits_outline(outline, rect, WALL_MARGIN)
}

fn fits_outline(outline: &[[f64; 3]], [min, max]: Rect, margin: f64) -> bool {
    let center = scale(add(min, max), 0.5);
    if !inside(xyz(center, 0.), outline) {
        return false;
    }
    let expanded = [sub(min, [margin; 2]), add(max, [margin; 2])];
    outline
        .iter()
        .zip(outline.iter().cycle().skip(1))
        .all(|(a, b)| !overlaps(expanded, bounds([a[0], a[1]], [b[0], b[1]])))
}

fn clear_sightline(outline: &[[f64; 3]], from: Point, to: Point) -> bool {
    let ray = sub(to, from);
    outline
        .iter()
        .zip(outline.iter().cycle().skip(1))
        .all(|(a, b)| {
            let axis = usize::from(a[0] != b[0]);
            let other = 1 - axis;
            let cross = (a[axis] - from[axis]) / ray[axis];
            if !cross.is_finite() || !(0. ..=1.).contains(&cross) {
                return true;
            }
            let station = from[other] + cross * ray[other];
            !(a[other].min(b[other])..=a[other].max(b[other])).contains(&station)
        })
}

fn dimensions(target: f64, min: f64) -> impl Iterator<Item = f64> {
    let last = (target * 20. + 1e-8).floor() as u32;
    ((min * 20.).ceil() as u32..=last)
        .rev()
        .map(|step| f64::from(step) / 20.)
}

fn chairs(plan: Conference) -> impl Iterator<Item = (usize, u32, Point, f64)> {
    let count = (plan.length / 1.05).round().max(1.) as u32;
    let pitch = if count > 1 {
        ((plan.length - 0.64) / f64::from(count - 1)).min(1.08)
    } else {
        0.
    };
    [(-1., 0), (1., 1)]
        .into_iter()
        .flat_map(move |(side, row)| {
            (0..count).map(move |seat| {
                let offset = (f64::from(seat) - f64::from(count - 1) * 0.5) * pitch;
                let point = at(
                    plan.center,
                    plan.axis,
                    offset,
                    side * (plan.width * 0.5 + CHAIR_SETBACK),
                );
                // The catalog chair faces local -Y. On a Y-axis table the sides face ±X.
                let yaw = match (plan.axis, row) {
                    (0, 0) => 180.,
                    (0, _) => 0.,
                    (1, 0) => 90.,
                    _ => -90.,
                };
                (row, seat, point, yaw)
            })
        })
}

fn aisle_at(
    center: Point,
    axis: usize,
    length: f64,
    width: f64,
    secondary: f64,
    side: f64,
) -> Rect {
    rectangle(
        at(center, axis, 0., side * (MAIN_AISLE - secondary) / 2.),
        axis,
        length + 2. * secondary,
        width + 2. * (CHAIR_SETBACK + CHAIR_RADIUS) + secondary + MAIN_AISLE,
    )
}

fn conference(zone: &FitZone<'_>, outline: &[[f64; 3]]) -> Option<Conference> {
    let min = zone
        .outline
        .iter()
        .copied()
        .fold([f64::INFINITY; 2], |a, b| bounds(a, b)[0]);
    let max = zone
        .outline
        .iter()
        .copied()
        .fold([f64::NEG_INFINITY; 2], |a, b| bounds(a, b)[1]);
    let span = sub(max, min);
    let center = scale(add(min, max), 0.5);
    let pitch = (span[0] * span[1] / 800.)
        .sqrt()
        .max(0.34)
        .max(span[0].max(span[1]) / 80.);
    let mut centers = vec![center];
    for x in 0..(span[0] / pitch).ceil() as u32 {
        for y in 0..(span[1] / pitch).ceil() as u32 {
            centers.push(add(
                min,
                [(f64::from(x) + 0.5) * pitch, (f64::from(y) + 0.5) * pitch],
            ));
        }
    }
    centers.sort_by(|&a, &b| length(sub(a, center)).total_cmp(&length(sub(b, center))));
    for secondary in [MAIN_AISLE, 0.82] {
        let sides: &[f64] = if secondary == MAIN_AISLE {
            &[0.]
        } else {
            &[1., -1.]
        };
        let mut candidates = Vec::new();
        let mut eligible = [Vec::new(), Vec::new()];
        for axis in [0, 1] {
            let along = span[axis];
            let across = span[1 - axis];
            let available_length = along - 2. * (secondary + WALL_MARGIN);
            let available_width = across
                - (2. * (CHAIR_SETBACK + CHAIR_RADIUS + WALL_MARGIN) + MAIN_AISLE + secondary);
            let max_length = (along * 0.33)
                .clamp(MINIMUM_LENGTH, 6.40)
                .min(available_length);
            let max_width = (across * 0.19)
                .clamp(MINIMUM_WIDTH, 1.60)
                .min(available_width);
            if max_length < MINIMUM_LENGTH || max_width < MINIMUM_WIDTH {
                continue;
            }
            eligible[axis] = centers
                .iter()
                .flat_map(|&center| {
                    sides.iter().copied().filter_map(move |side| {
                        clears_outline(
                            outline,
                            aisle_at(center, axis, MINIMUM_LENGTH, MINIMUM_WIDTH, secondary, side),
                        )
                        .then_some((center, side))
                    })
                })
                .collect();
            if eligible[axis].is_empty() {
                continue;
            }
            for length in dimensions(max_length, MINIMUM_LENGTH) {
                for width in dimensions(max_width.min(length * 0.72), MINIMUM_WIDTH) {
                    candidates.push((axis, length, width));
                }
            }
        }
        candidates.sort_by(|a, b| {
            (b.1 * b.2)
                .total_cmp(&(a.1 * a.2))
                .then(b.1.total_cmp(&a.1))
        });
        for (axis, length, width) in candidates {
            for &(center, side) in &eligible[axis] {
                let aisle = aisle_at(center, axis, length, width, secondary, side);
                if !clears_outline(outline, aisle) {
                    continue;
                }
                let plan = Conference {
                    center,
                    axis,
                    length,
                    width,
                    aisle,
                };
                let tabletop = rectangle(center, axis, length + 0.16, width + 0.16);
                if zone
                    .keep_clear
                    .iter()
                    .any(|&clear| overlaps(tabletop, clear))
                {
                    continue;
                }
                if chairs(plan).any(|(_, _, point, _)| {
                    let chair = rectangle(
                        point,
                        axis,
                        2. * CHAIR_RADIUS + 0.16,
                        2. * CHAIR_RADIUS + 0.16,
                    );
                    zone.keep_clear.iter().any(|&clear| overlaps(chair, clear))
                }) {
                    continue;
                }
                return Some(plan);
            }
        }
    }
    None
}

fn place_chair(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    name: &str,
    center: Point,
    yaw: f64,
) -> String {
    let id = visual(
        output,
        zone.source,
        name,
        CHAIR,
        xyz(center, zone.floor),
        yaw,
        false,
        &json!({"shellTint":"#718493","linerTint":"#293d54","armrests":true}),
        "probes",
    );
    collision(
        output,
        zone.source,
        &format!("{name}-collision"),
        rectangle(center, 0, 2. * CHAIR_RADIUS, 2. * CHAIR_RADIUS),
        zone.floor,
        0.89,
    );
    id
}

fn cobalt_wall(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    walls: &[Run],
    plan: Option<Conference>,
) -> Option<Run> {
    let band = walls.iter().copied().find(|wall| {
        wall.span >= 1.25
            && plan.is_none_or(|table| {
                let ends = bounds(wall.point(0.02, 0.), wall.point(wall.span - 0.02, 0.051));
                !overlaps(ends, table.aisle)
            })
    });
    let wall = band?;
    let span = wall.span - 0.04;
    let panels = (span / 3.2).ceil() as u32;
    let width = span / f64::from(panels);
    // The panel's authored front faces local -Y. Keep the face and its bake
    // normal on the room side while seating the back of the tracks in the wall.
    let yaw = wall.along[1].atan2(wall.along[0]).to_degrees() + 180.;
    for index in 0..panels {
        visual(
            output,
            zone.source,
            &format!("blue-glass-wall-{index}"),
            "@standard/tokyo-y2k/blue-glass/wall.geometry.json",
            xyz(
                wall.point(0.014 + f64::from(index + 1) * width, 0.175),
                zone.floor,
            ),
            yaw,
            false,
            &json!({"width":width - 0.006,"height":(zone.ceiling - zone.floor).min(3.3),
                "raked":false,"panes": (width / 0.82).round().max(1.) as u32,"frit":0.12,"tint":"#315884"}),
            "surface",
        );
    }
    Some(wall)
}

fn presentation_screen(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    table: Conference,
    cobalt: Option<Run>,
) -> Option<Rect> {
    const DEPTH: f64 = 0.134;
    const BASE: f64 = 1.07;
    const END_GAP: f64 = 0.13;
    let target = ((1.55 + table.length * 0.19).min(2.35) * 20.).floor() / 20.;
    let candidate = walls
        .iter()
        .copied()
        .filter_map(|wall| {
            let width = target.min(((wall.span - 2. * END_GAP - 0.001) * 20.).floor() / 20.);
            if width < 1.60 {
                return None;
            }
            let height = (width - 0.068) * 9. / 16. + 0.092;
            if zone.floor + BASE + height + 0.04 > zone.ceiling {
                return None;
            }
            let normal = left(wall.along);
            let delta = sub(table.center, wall.start);
            let across = delta[0] * normal[0] + delta[1] * normal[1];
            if across < 1.35 {
                return None;
            }
            // Center the screen on the table wherever the unbroken jamb span allows.
            let along = delta[0] * wall.along[0] + delta[1] * wall.along[1];
            let end = width / 2. + END_GAP;
            let station = along.clamp(end, wall.span - end);
            let mounting_offset = if cobalt
                .is_some_and(|band| band.start == wall.start && band.along == wall.along)
            {
                // The mid-height laminate lands 21 mm proud of the finished host.
                0.023
            } else {
                0.002
            };
            let mount = wall.point(station, mounting_offset);
            let occupied = bounds(
                wall.point(station - width / 2., mounting_offset),
                wall.point(station + width / 2., mounting_offset + DEPTH),
            );
            if !fits_outline(outline, occupied, 0.)
                || !clear_sightline(outline, add(mount, scale(normal, DEPTH)), table.center)
                || overlaps(occupied, table.aisle)
                || zone
                    .keep_clear
                    .iter()
                    .any(|&clear| overlaps(clear, occupied))
            {
                return None;
            }
            let approach = zone
                .keep_clear
                .iter()
                .map(|&[a, b]| length(sub(mount, scale(add(a, b), 0.5))))
                .min_by(f64::total_cmp)
                .unwrap_or(0.);
            let score = 8. * normal[table.axis].abs() + 1.25 * width + 0.38 * approach.min(8.)
                - 1.6 * (station - along).abs()
                - 0.2 * (across - 4.).abs();
            let yaw = wall.along[1].atan2(wall.along[0]).to_degrees() + 180.;
            Some((score, mount, yaw, width, height, occupied))
        })
        .max_by(|a, b| a.0.total_cmp(&b.0));
    let (_, mount, yaw, width, height, occupied) = candidate?;
    visual(
        output,
        zone.source,
        "meeting-screen",
        SCREEN,
        xyz(mount, zone.floor + BASE),
        yaw,
        false,
        &json!({"width":width}),
        "probes",
    );
    collision(
        output,
        zone.source,
        "meeting-screen-collision",
        occupied,
        zone.floor + BASE,
        height,
    );
    Some(occupied)
}

fn wall_graphic(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    table: Option<Conference>,
    cobalt: Option<Run>,
    screen: Option<Rect>,
    room_number: usize,
) {
    const ASPECT: f64 = 3.5;
    const MINIMUM_WIDTH: f64 = 2.80;
    const MAXIMUM_WIDTH: f64 = 7.0;
    const WALL_GAP: f64 = 0.002;
    let height = zone.ceiling - zone.floor;
    let face = |wall: Run| bounds(wall.start, wall.point(wall.span, 0.03));
    let blocked = [cobalt.map(face), screen];
    // Wall runs already join coplanar room members and stop at openings.
    for &wall in walls {
        let target = (height * 0.54 * ASPECT)
            .min(wall.span - 0.52)
            .min(MAXIMUM_WIDTH);
        let Some(width) = dimensions(target, MINIMUM_WIDTH).next() else {
            continue;
        };
        let mount = wall.point(wall.span / 2., WALL_GAP);
        let graphic = wall.section((wall.span - width) / 2., (wall.span + width) / 2.);
        if blocked
            .iter()
            .flatten()
            .any(|&area| overlaps(face(graphic), area))
            || table.is_some_and(|table| !clear_sightline(outline, mount, table.center))
        {
            continue;
        }
        let yaw = wall.along[1].atan2(wall.along[0]).to_degrees() + 180.;
        visual(
            output,
            zone.source,
            "meeting-wall-graphic",
            WALL_GRAPHIC,
            xyz(mount, zone.floor + height * 0.54),
            yaw,
            false,
            &json!({"roomNumber":room_number,"width":width}),
            "probes",
        );
        break;
    }
}

fn window_desk(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    plan: Option<Conference>,
    screen: Option<Rect>,
) {
    for wall in zone
        .windows
        .iter()
        .filter_map(|&window| Run::new(window))
        .filter(|wall| wall.span >= 1.70)
    {
        let axis = usize::from(wall.along[1].abs() > 0.5);
        let desk = wall.point(wall.span / 2., 0.55);
        let chair = add(desk, scale(left(wall.along), 0.80));
        let footprints = [
            rectangle(desk, axis, 1.66, 0.76),
            rectangle(chair, axis, 2. * CHAIR_RADIUS, 2. * CHAIR_RADIUS),
        ];
        if footprints.iter().any(|&shape| {
            !clears_outline(outline, shape)
                || plan.is_some_and(|table| overlaps(shape, table.aisle))
                || screen.is_some_and(|screen| overlaps(shape, screen))
                || zone.keep_clear.iter().any(|&clear| overlaps(shape, clear))
        }) {
            continue;
        }
        let yaw = wall.along[1].atan2(wall.along[0]).to_degrees();
        visual(
            output,
            zone.source,
            "window-desk",
            "@standard/tokyo-y2k/furniture/arc-desk.geometry.json",
            xyz(desk, zone.floor),
            yaw,
            false,
            &json!({"surfaceTint":"#bdceda"}),
            "probes",
        );
        collision(
            output,
            zone.source,
            "window-desk-collision",
            footprints[0],
            zone.floor,
            0.74,
        );
        place_chair(output, zone, "window-desk-chair", chair, yaw);
        break;
    }
}

pub(super) fn fit(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    room_number: Option<usize>,
) -> Option<Conference> {
    let plan = conference(zone, outline);
    if let Some(plan) = plan {
        let table = visual(
            output,
            zone.source,
            "conference-table",
            TABLE,
            xyz(plan.center, zone.floor),
            plan.axis as f64 * 90.,
            false,
            &json!({"width":plan.length,"depth":plan.width,"surfaceTint":"#b7d2dd","inlayTint":"#536f87"}),
            "probes",
        );
        collision(
            output,
            zone.source,
            "conference-table-collision",
            rectangle(plan.center, plan.axis, plan.length, plan.width),
            zone.floor,
            0.74,
        );
        let mut members = vec![table];
        for (row, seat, center, yaw) in chairs(plan) {
            members.push(place_chair(
                output,
                zone,
                &format!("conference-chair-{row}-{seat}"),
                center,
                yaw,
            ));
        }
        // Beyond the table's 14 m and chair's 12 m individual transitions.
        output.member_lod(zone.source, "conference-set-lod", &members, 18., 1);
    }
    let cobalt = cobalt_wall(output, zone, walls, plan);
    let screen =
        plan.and_then(|table| presentation_screen(output, zone, outline, walls, table, cobalt));
    if let Some(number) = room_number {
        wall_graphic(output, zone, outline, walls, plan, cobalt, screen, number);
    }
    window_desk(output, zone, outline, plan, screen);
    plan
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn display_sightline_cannot_cut_through_a_concave_room_return() {
        let outline =
            super::super::ring(&[[0., 0.], [8., 0.], [8., 3.], [3., 3.], [3., 8.], [0., 8.]]);
        assert!(!clear_sightline(&outline, [1., 7.], [7., 1.]));
        assert!(clear_sightline(&outline, [1., 7.], [1., 1.]));
        assert!(!fits_outline(&outline, [[7., 2.95], [7.15, 3.08]], 0.));
    }
}
