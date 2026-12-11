//! Door-side room-number decals fitted to the clear partition beside the jamb.
use super::{InteriorOutput, PARTITION, Plan, metres_1, mm, text, vector};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};
use superspec_aml::architecture::{Node, Value};

const SIGN: &str = "@standard/tokyo-y2k/blue-glass/meeting-room-sign.geometry.json";
const HALF_WIDTH: f64 = 0.18;
const JAMB_GAP: f64 = 0.10;
const CORNER_GAP: f64 = 0.06;
const EYE_HEIGHT: f64 = 1.58;

fn overlaps([a, b]: [f64; 2], [c, d]: [f64; 2]) -> bool {
    a < d && c < b
}

pub(super) struct Sign<'a> {
    source: &'a Node,
    run: usize,
    side: usize,
    station: f64,
    number: usize,
    position: [f64; 3],
    yaw: f64,
}

impl Sign<'_> {
    pub(super) fn reserved_span(&self, run: usize, side: usize) -> Option<Range<i32>> {
        (self.run == run && self.side == side)
            .then(|| mm(self.station - HALF_WIDTH - 0.03)..mm(self.station + HALF_WIDTH + 0.03))
    }

    pub(super) fn emit(&self, output: &mut InteriorOutput) {
        output.add(
            self.source,
            "visual-item",
            &format!("meeting-room-sign-{}", self.side),
            [
                ("src", text(SIGN)),
                ("position", vector(self.position)),
                ("rotation", vector([0., 0., self.yaw])),
                (
                    "parameters",
                    text(&json!({"roomNumber": self.number}).to_string()),
                ),
                ("baked-lighting", text("probes")),
                ("building-shared-item", Value::Boolean(true)),
                ("building-role", text("meeting-room-sign")),
            ],
        );
    }
}

pub(super) fn room_numbers(plan: &Plan<'_>) -> BTreeMap<usize, usize> {
    let distinct: BTreeSet<_> = plan
        .rooms
        .iter()
        .enumerate()
        .filter_map(|(room, record)| record.commons.then_some(plan.zones[room]))
        .collect();
    let seed = plan.source.number("seed", 1.).rem_euclid(9.) as usize;
    distinct
        .into_iter()
        .enumerate()
        .map(|(rank, zone)| (zone, (seed + rank + 3) % 9 + 1))
        .collect()
}

pub(super) fn layout<'a>(plan: &Plan<'a>, numbers: &BTreeMap<usize, usize>) -> Vec<Sign<'a>> {
    plan.runs
        .iter()
        .enumerate()
        .flat_map(|(index, run)| fit_wall(plan, index, run, numbers))
        .collect()
}

fn fit_wall<'a>(
    plan: &Plan<'a>,
    index: usize,
    run: &super::topology::Run,
    numbers: &BTreeMap<usize, usize>,
) -> Vec<Sign<'a>> {
    let openings: Vec<_> = plan
        .openings
        .iter()
        .filter(|opening| opening.run == index)
        .collect();
    let left = metres_1(run.span.start) + CORNER_GAP;
    let right = metres_1(run.span.end) - CORNER_GAP;
    let mut reserved = [Vec::new(), Vec::new()];
    let mut signs = Vec::new();

    for door in openings.iter().filter(|door| door.door && !door.exterior) {
        for side in [0, 1] {
            let Some(target) = run.sides[1 - side] else {
                continue;
            };
            let target = plan.zones[target];
            let Some(&number) = numbers.get(&target) else {
                continue;
            };
            let [low, high] = door.ends();
            let station = [high + JAMB_GAP + HALF_WIDTH, low - JAMB_GAP - HALF_WIDTH]
                .into_iter()
                .find(|&center| {
                    let span = [center - HALF_WIDTH, center + HALF_WIDTH];
                    span[0] >= left
                        && span[1] <= right
                        && openings.iter().all(|opening| {
                            let [start, end] = opening.ends();
                            !overlaps(span, [start - 0.045, end + 0.045])
                        })
                        && reserved[side].iter().all(|&other| !overlaps(span, other))
                });
            let Some(station) = station else { continue };
            reserved[side].push([station - HALF_WIDTH - 0.03, station + HALF_WIDTH + 0.03]);
            let normal_sign = if side == 0 { 1. } else { -1. };
            let mut position = [0., 0., plan.envelope.floor + EYE_HEIGHT];
            position[run.axis] = station;
            position[1 - run.axis] = metres_1(run.line) + normal_sign * (PARTITION / 2. + 0.001);
            // The opaque plaque's front is local -Y. Face the side from which
            // the visitor is reading the opposite room's number.
            let yaw = if run.axis == 0 {
                if side == 0 { 180. } else { 0. }
            } else if side == 0 {
                90.
            } else {
                -90.
            };
            signs.push(Sign {
                source: door.source,
                run: index,
                side,
                station,
                number,
                position,
                yaw,
            });
        }
    }
    signs
}
