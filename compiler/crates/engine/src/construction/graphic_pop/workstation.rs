//! Fit a pair of period workstations along one wall or beyond the cabinet return.
use super::{
    Casework, FitZone, InteriorOutput, Rect, Run, add, area_light, bounds, collision, dot, json,
    left, overlaps, point_margin, scale, sub, visual, xyz,
};
use superspec_types::diagnostic::Diagnostic;

const DESK: &str = "@standard/tokyo-y2k/furniture/arc-desk.geometry.json";
const CHAIR: &str = "@standard/tokyo-y2k/furniture/opal-swivel-chair.geometry.json";
const CRT: &str = "@standard/tokyo-y2k/furniture/translucent-crt.geometry.json";
const PUBLICATIONS: &str =
    "@standard/tokyo-y2k/sculpted-white/reception-publications.geometry.json";
const WIDTH: f64 = 1.66;
const JOINT: f64 = 0.002;
const LENGTH: f64 = 2. * WIDTH + JOINT;
const DEPTH: f64 = 0.76;
const BACK_REVEAL: f64 = 0.020;
const CABINET_REVEAL: f64 = 0.014;
const END_ROOM: f64 = 0.33;
const WORK_APRON: f64 = 1.45;

#[derive(Clone, Copy)]
struct Worktop {
    wall: Run,
    start: f64,
    cabinet_at_start: Option<bool>,
}

impl Worktop {
    fn point(self, station: f64, inset: f64) -> [f64; 2] {
        self.wall.point(self.start + station, BACK_REVEAL + inset)
    }
}

fn fit(
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    casework: Option<Casework>,
    lounge: Option<Rect>,
) -> Option<Worktop> {
    let fits = |run: Worktop| {
        // Each terminal keeps its chair footprint and a usable landing beyond it.
        let pad = bounds(run.point(0., 0.), run.point(LENGTH, WORK_APRON));
        let [lo, hi] = pad;
        [
            lo,
            [lo[0], hi[1]],
            hi,
            [hi[0], lo[1]],
            run.point(LENGTH * 0.5, WORK_APRON + 0.52),
        ]
        .into_iter()
        .all(|point| point_margin(outline, point, 0.008))
            && outline
                .iter()
                .zip(outline.iter().cycle().skip(1))
                .all(|(&[x0, y0, _], &[x1, y1, _])| !overlaps(pad, bounds([x0, y0], [x1, y1])))
            && zone.keep_clear.iter().all(|&shape| !overlaps(pad, shape))
            && casework.is_none_or(|case| case.bounds().all(|shape| !overlaps(pad, shape)))
            && lounge.is_none_or(|shape| !overlaps(pad, shape))
    };
    if let Some((mount, width)) = casework.and_then(|layout| layout.returning) {
        let [end_x, end_y, _] = mount.point([width, super::RETURN_DEPTH, 0.], 0.);
        let end = [end_x, end_y];
        if let Some(fitted) = walls.iter().copied().find_map(|wall| {
            let relative = sub(end, wall.start);
            let along = dot(wall.along, mount.along);
            if along.abs() < 0.99 || dot(relative, left(wall.along)).abs() > 0.014 {
                return None;
            }
            let station = dot(relative, wall.along);
            let cabinet_at_start = along > 0.;
            let start = if cabinet_at_start {
                station + CABINET_REVEAL
            } else {
                station - CABINET_REVEAL - LENGTH
            };
            let fitted = Worktop {
                wall,
                start,
                cabinet_at_start: Some(cabinet_at_start),
            };
            (start >= 0.05 && start + LENGTH <= wall.span - 0.05 && fits(fitted)).then_some(fitted)
        }) {
            return Some(fitted);
        }
    }
    walls
        .iter()
        .copied()
        .filter(|wall| wall.span >= LENGTH + 2. * END_ROOM)
        .find_map(|wall| {
            [0.50, 0.30, 0.70].into_iter().find_map(|fraction| {
                let start = END_ROOM + (wall.span - LENGTH - 2. * END_ROOM) * fraction;
                let fitted = Worktop {
                    wall,
                    start,
                    cabinet_at_start: None,
                };
                fits(fitted).then_some(fitted)
            })
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::construction::graphic_pop::{fit_casework, ring, runs};

    #[test]
    fn paired_worktop_continues_the_return_and_avoids_reserved_openings() {
        let source =
            superspec_aml::architecture::parse(r#"<architecture version="1" id="media-fit"/>"#)
                .unwrap();
        let mut zone = FitZone {
            source: &source.root,
            outline: vec![[0., 0.], [10., 0.], [10., 6.35], [0., 6.35]],
            walls: vec![
                [[0., 0.075], [10., 0.075]],
                [[9.992, 0.], [9.992, 6.35]],
                [[10., 6.342], [0., 6.342]],
                [[0.008, 6.35], [0.008, 0.]],
            ],
            keep_clear: vec![[[2., 0.], [4., 1.39]]],
            windows: Vec::new(),
            floor: 0.371,
            ceiling: 3.071,
            commons: true,
            klali_showcase: false,
        };
        let room = ring(&zone.outline);
        let walls = runs(&zone);
        let cabinet = fit_casework(&zone, &room, &walls).expect("casework uses the long wall");
        assert_eq!(cabinet.bays, 6);
        let attached = fit(&zone, &room, &walls, Some(cabinet), None).expect("return has space");
        let on_start = attached
            .cabinet_at_start
            .expect("worktop continues the return");
        let (returning, width) = cabinet.returning.unwrap();
        let [x, y, _] = returning.point([width, 0., 0.], 0.);
        let endpoint = attached.point(if on_start { 0. } else { LENGTH }, 0.);
        assert!(
            (dot(sub(endpoint, [x, y]), attached.wall.along).abs() - CABINET_REVEAL).abs() < 1e-6
        );
        zone.keep_clear.push(bounds(
            attached.point(0.3, 0.),
            attached.point(LENGTH - 0.3, 1.20),
        ));
        assert!(
            fit(&zone, &room, &walls, Some(cabinet), None)
                .is_none_or(|placement| { placement.cabinet_at_start.is_none() })
        );
    }
}

pub(super) fn place(
    output: &mut InteriorOutput,
    zone: &FitZone<'_>,
    outline: &[[f64; 3]],
    walls: &[Run],
    casework: Option<Casework>,
    lounge: Option<Rect>,
) -> Result<(), Diagnostic> {
    let Some(run) = fit(zone, outline, walls, casework, lounge) else {
        return Ok(());
    };
    let [x, y] = scale(run.wall.along, -1.);
    let yaw = y.atan2(x).to_degrees();
    for index in 0..2 {
        let start = f64::from(index) * (WIDTH + JOINT);
        let station = start + WIDTH / 2.;
        let desk = run.point(station, DEPTH / 2.);
        let chair = run.point(station, 1.10);
        let base = format!("media-workstation-{}", index + 1);
        // Square ends meet the next top and the cabinet. Only exposed public
        // corners keep the catalog rounding.
        let round_start = index == 0 && run.cabinet_at_start != Some(true);
        let round_end = index == 1 && run.cabinet_at_start != Some(false);
        visual(
            output,
            zone.source,
            &base,
            DESK,
            xyz(desk, zone.floor),
            yaw,
            false,
            &json!({"roundedEdges":[round_end,round_start,false,false],
                "surfaceTint":"#f0ebe3","inlayTint":"#aebaca","detail":2}),
            "probes",
        );
        collision(
            output,
            zone.source,
            &format!("{base}-collision"),
            bounds(run.point(start, 0.), run.point(start + WIDTH, DEPTH)),
            zone.floor,
            0.74,
        );
        visual(
            output,
            zone.source,
            &format!("{base}-chair"),
            CHAIR,
            xyz(chair, zone.floor),
            yaw + 180.,
            false,
            &json!({"shellTint":"#e1e1de","linerTint":"#354668"}),
            "probes",
        );
        collision(
            output,
            zone.source,
            &format!("{base}-chair-collision"),
            bounds(add(chair, [-0.29; 2]), add(chair, [0.29; 2])),
            zone.floor,
            0.88,
        );
        visual(
            output,
            zone.source,
            &format!("{base}-crt"),
            CRT,
            xyz(run.point(station - 0.18, 0.33), zone.floor + 0.74),
            yaw,
            false,
            &json!({"cabinetTint":"#739bb5","screen":if index == 0 { "Active" } else { "Standby" }}),
            "probes",
        );
        visual(
            output,
            zone.source,
            &format!("{base}-manuals"),
            PUBLICATIONS,
            xyz(run.point(station + 0.35, 0.43), zone.floor + 0.74),
            yaw + 12.,
            false,
            &json!({}),
            "probes",
        );
    }
    let aim = left(run.wall.along);
    output.light(
        zone.source,
        "media-worktop-wash",
        area_light(
            xyz(run.point(LENGTH * 0.5, 0.65), zone.ceiling - 0.034),
            [-0.18 * aim[0], -0.18 * aim[1], -0.9836666102],
            [0.98, 0.991, 1.],
            3.4,
            0.58,
            3.3,
        ),
    )
}
