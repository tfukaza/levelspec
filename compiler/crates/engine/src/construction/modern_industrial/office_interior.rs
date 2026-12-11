//! Lay out the occupied strip seen through the primary glazing. All station
//! depths are measured back from that edge against the actual lot boundaries.
use crate::construction::procedural::{Building, Edge, Footprint, Furnishing, text, vector};
use serde_json::json;
use superspec_types::{architecture::V3, diagnostic::Diagnostic};

use super::office::{FLOOR_SLAB, GROUND_FINISH, ROOF_SLAB};
pub(super) const WORKSTATION: &str = "@standard/industrial/workstation.geometry.json";
const STATION_PITCH: f64 = 1.44;
const OPEN_STAIR: &str = "@standard/industrial/open-stair.geometry.json";

pub(super) fn entry_planter(
    building: &mut Building<'_, '_>,
    edge: &Edge,
    from: f64,
    to: f64,
    setback: f64,
    seed: u32,
    entry: Option<[f64; 2]>,
) -> Result<(), Diagnostic> {
    let span = to - from;
    if span < 8.6 || setback < 1.1 {
        return Ok(());
    }
    let length = (0.19 * span).min(3.2);
    let depth = (0.48 * setback).min(0.85);
    let Some(x) = [to - length - 0.23, from + 0.23]
        .into_iter()
        .find(|&x| clear_entry(entry, x, x + length))
    else {
        return Ok(());
    };
    let y = 0.19;
    planter(
        building,
        edge,
        "entry/planter",
        [x, y, GROUND_FINISH],
        [length, depth],
        seed,
        (length / 0.52).round() as usize,
    )
}

pub(super) fn planter(
    building: &mut Building<'_, '_>,
    edge: &Edge,
    name: &str,
    [x, y, z]: V3,
    [length, depth]: [f64; 2],
    seed: u32,
    crowns: usize,
) -> Result<(), Diagnostic> {
    building.block(
        &format!("{name}/basin"),
        edge,
        [x, y, z],
        [length, depth, 0.37],
        "office-lining",
    )?;
    building.block(
        &format!("{name}/soil"),
        edge,
        [x + 0.045, y + 0.045, z + 0.37],
        [length - 0.09, depth - 0.09, 0.012],
        "garden-soil",
    )?;
    for i in 0..crowns {
        let station = x + length * (i as f64 + 0.5) / crowns as f64;
        let scale = (depth * 0.49).min(0.38);
        let yaw = (f64::from(seed % 360) + i as f64 * 137.5) % 360.;
        building.part(
            "foliage",
            &format!("{name}/shrub-{i}"),
            [
                ("role", text("courtyard-young-tree")),
                (
                    "position",
                    vector(edge.at(station, -(y + depth * 0.5), z + 0.382)),
                ),
                ("rotation", vector([0., 0., edge.yaw() + yaw])),
                (
                    "scale",
                    vector([scale, scale, scale * (0.47 + 0.08 * (i % 3) as f64)]),
                ),
            ],
        )?;
    }
    Ok(())
}

fn clear_entry(entry: Option<[f64; 2]>, a: f64, b: f64) -> bool {
    entry.is_none_or(|[left, right]| b < left - 0.1 || a > right + 0.1)
}

struct Stair {
    x: f64,
    y: f64,
    width: f64,
    steps: usize,
}

impl Stair {
    const GOING: f64 = 0.29;

    fn fit(
        from: f64,
        to: f64,
        setback: f64,
        pitch: f64,
        obstacles: &[[[f64; 2]; 2]],
        entry: Option<[f64; 2]>,
    ) -> Option<Self> {
        let span = to - from;
        if span < 6. || !(2.4..=5.4).contains(&pitch) {
            return None;
        }
        let width = (span * 0.056).clamp(1.22, 2.25);
        let steps = (pitch / 0.175).ceil() as usize;
        let y = setback + 0.96;
        for x in [to - width - 0.68, from + 0.68, from + span * 0.62 - width] {
            // Include the floor opening, its side margin and a usable top landing.
            if clear_entry(entry, x, x + width)
                && Edge::strip_depth(x - 0.18, x + width + 0.18, obstacles)
                    > y + steps as f64 * Self::GOING + 1.05
            {
                return Some(Self { x, y, width, steps });
            }
        }
        None
    }

    fn overlaps(&self, left: f64, right: f64) -> bool {
        left < self.x + self.width + 0.25 && right > self.x - 0.25
    }

    fn aperture(&self, edge: &Edge) -> Vec<V3> {
        let (a, b) = (self.x - 0.065, self.x + self.width + 0.065);
        let end = self.y + self.steps as f64 * Self::GOING;
        // End flush with the final tread. The hole winds clockwise in plan.
        [(a, self.y), (a, end), (b, end), (b, self.y)]
            .map(|(x, y)| edge.at(x, -y, 0.))
            .into()
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn furnish(
    building: &mut Building<'_, '_>,
    footprint: &Footprint,
    edge: &Edge,
    from: f64,
    to: f64,
    setback: f64,
    height: f64,
    floors: usize,
    seed: u32,
    palette: &str,
    entry: Option<[f64; 2]>,
) -> Result<Option<Vec<V3>>, Diagnostic> {
    let span = to - from;
    let pitch = height / floors as f64;
    if span < 2.6 || pitch < 2.35 {
        return Ok(None);
    }
    let obstacles = edge.inward_segments(&footprint.edges);
    let lobby = setback > 0.15;
    let stair = (floors > 1 && !lobby && footprint.remaining_profile_vertices() >= 8)
        .then(|| Stair::fit(from, to, setback, pitch, &obstacles, entry))
        .flatten();
    let clear = |a, b| {
        if stair.as_ref().is_some_and(|s| s.overlaps(a, b)) {
            0.
        } else {
            (Edge::strip_depth(a, b, &obstacles) - setback - 0.22).max(0.)
        }
    };
    let margin = (span * 0.065).clamp(0.42, 1.25);
    let run = span - 2. * margin;
    // Fit one structural rhythm to the visible frontage, including long wings.
    // The building's element budget bounds the entire admitted elevation grid.
    let bays = (run / 5.65).round().max(1.) as usize;
    let bay = run / bays as f64;
    let line = (2.05 + f64::from(seed % 5) * 0.11).min(pitch * 0.68);
    let pier = (pitch * 0.115).clamp(0.32, 0.57);
    for i in 0..=bays {
        let x = from + margin + i as f64 * bay - 0.5 * pier;
        if clear(x, x + pier) > line + pier {
            building.office_column(
                &format!("interior/structure/column-{i}"),
                edge,
                [x, setback + line, GROUND_FINISH],
                [pier, pier, height - ROOF_SLAB - GROUND_FINISH],
                "office-lining",
            )?;
        }
    }
    if span >= 9. && pitch >= 2.85 {
        let candidates = [to - margin - 1.28 * bay, from + margin + 0.25 * bay];
        if let Some(x) = candidates.into_iter().find(|&x| {
            x > from + 1. && clear_entry(entry, x - 0.9, x + 0.9) && clear(x - 0.9, x + 0.9) > 2.15
        }) {
            let y = setback + 1.06;
            building.block(
                "interior/planter/case",
                edge,
                [x - 0.61, y - 0.345, GROUND_FINISH],
                [1.22, 0.69, 0.60],
                "office-timber",
            )?;
            building.furnishing(Furnishing::Decoration);
            building.block(
                "interior/planter/earth",
                edge,
                [x - 0.57, y - 0.31, GROUND_FINISH + 0.60],
                [1.14, 0.62, 0.008],
                "garden-soil",
            )?;
            building.furnishing(Furnishing::Decoration);
            building.part(
                "foliage",
                "interior/planter/tree",
                [
                    ("role", text("courtyard-young-tree")),
                    ("position", vector(edge.at(x, -y, GROUND_FINISH + 0.606))),
                    (
                        "rotation",
                        vector([0., 0., edge.yaw() + f64::from(seed % 360)]),
                    ),
                    ("scale", vector([0.69; 3])),
                ],
            )?;
            building.furnishing(Furnishing::Decoration);
        }
    }
    for floor in 0..floors {
        let base = if floor == 0 {
            GROUND_FINISH
        } else {
            floor as f64 * pitch
        };
        let ceiling = (floor + 1) as f64 * pitch
            - if floor + 1 == floors {
                ROOF_SLAB
            } else {
                FLOOR_SLAB
            };
        if let Some(stair) = &stair
            && floor + 1 < floors
        {
            building.item(
                &format!("interior/stair/{floor}"),
                OPEN_STAIR,
                edge.at(stair.x, -stair.y, base),
                [0., 0., edge.yaw()],
                json!({"width": stair.width, "rise": (floor + 1) as f64 * pitch - base,
                       "steps": stair.steps, "going": Stair::GOING, "palette": palette}),
            )?;
        }
        for i in 0..bays {
            let center = from + margin + (i as f64 + 0.5) * bay;
            let id = format!("interior/{floor}/{i}");
            let room = bay - pier - 0.42;
            let light = (room * 0.86).clamp(0.6, 5.6);
            let light_x = center - 0.5 * light;
            let depth = clear(light_x, light_x + light);
            for (row, inward) in [1.37, 5.08].into_iter().enumerate() {
                if depth > inward + 0.06 {
                    building.fixture_block(
                        &format!("{id}/light-{row}"),
                        edge,
                        [light_x, setback + inward, ceiling - 0.023],
                        [light, 0.054, 0.032],
                        "fixture-diffuser",
                    )?;
                    building.furnishing(Furnishing::Fixture);
                }
            }
            let seats = ((room - 0.2) / STATION_PITCH).floor().clamp(0., 3.) as usize;
            if seats == 0 {
                continue;
            }
            // Keep the reception, meeting and filing areas in distinct stretches
            // of the frontage. Within the open office, alternate desk direction.
            let meeting = i == 0 || (lobby && floor == 0);
            let filing = bays >= 3 && i == bays / 2;
            let w = room.min(3.05);
            if lobby
                && floor == 0
                && i == bays / 2
                && clear(center - w * 0.5 - 0.025, center + w * 0.5 + 0.025) > 3.75
            {
                let x = center - w * 0.5;
                building.block(
                    &format!("{id}/counter-plinth"),
                    edge,
                    [x + 0.08, setback + 2.89, base],
                    [w - 0.16, 0.59, 0.12],
                    "office-graphite",
                )?;
                building.block(
                    &format!("{id}/reception"),
                    edge,
                    [x, setback + 2.82, base + 0.12],
                    [w, 0.73, 0.85],
                    "office-timber",
                )?;
                building.block(
                    &format!("{id}/countertop"),
                    edge,
                    [x - 0.025, setback + 2.79, base + 0.97],
                    [w + 0.05, 0.79, 0.055],
                    "office-worktop",
                )?;
            } else if !filing {
                let stations = if meeting { seats.min(2) } else { seats };
                let length = STATION_PITCH * stations as f64;
                // Place using the occupied rectangle, including pulled-back chairs.
                let (near, far) = if meeting { (-0.52, 1.62) } else { (0., 1.32) };
                let side_on = !meeting && (i + floor + seed as usize % 3) % 3 == 1;
                let reverse = !side_on && (i + floor) % 2 == 0;
                let (width, depth) = if side_on {
                    (far - near, length)
                } else {
                    (length, far - near)
                };
                let clearance = clear(center - width / 2. - 0.08, center + width / 2. + 0.08);
                let y = (clearance - depth - 0.15).min(if side_on { 2.45 } else { 2.05 });
                if y >= 1.65 && room >= width {
                    let (x, d, angle) = if side_on {
                        (center + (far + near) / 2., y, 90.)
                    } else if reverse {
                        (center + length / 2., y + far, 180.)
                    } else {
                        (center - length / 2., y - near, 0.)
                    };
                    let use_name = if meeting {
                        "meeting-table"
                    } else {
                        "worktable"
                    };
                    let item = format!("{id}/{use_name}");
                    building.item(&item, WORKSTATION,
                        edge.at(x, -(setback + d), base), [0., 0., edge.yaw() + angle],
                        json!({"stations":stations,"stationPitch":STATION_PITCH,"meeting":meeting,"palette":palette}))?;
                    building.furnishing(Furnishing::Furniture);
                    // Both variants own their tabletop and seats in the same geometry recipe.
                    building.item_member_lod(&item, 38., 2)?;
                }
            }
            let w = room.min(6.2);
            let depth = clear(center - w / 2., center + w / 2.);
            if (filing || meeting) && depth > 5.65 {
                let x = center - w / 2.;
                let back = depth.min(8.8) - 0.3;
                // A low cabinet faces the glazing. The perpendicular return defines
                // the room behind it; the external opening still reads full-height.
                building.block(
                    &format!("{id}/cabinet-base"),
                    edge,
                    [x + 0.05, setback + back - 0.62, base],
                    [w - 0.10, 0.42, 0.10],
                    "office-graphite",
                )?;
                building.furnishing(Furnishing::Furniture);
                building.block(
                    &format!("{id}/cabinet"),
                    edge,
                    [x, setback + back - 0.68, base + 0.10],
                    [w, 0.53, 1.12],
                    "office-timber",
                )?;
                building.furnishing(Furnishing::Furniture);
                building.block(
                    &format!("{id}/partition"),
                    edge,
                    [x, setback + back - 0.15, base],
                    [w, 0.125, (ceiling - base).min(2.65)],
                    "office-lining",
                )?;
                let turn = if filing { 2.25 } else { 1.55 };
                building.block(
                    &format!("{id}/return"),
                    edge,
                    [x + w - 0.095, setback + back - turn, base],
                    [0.095, turn - 0.15, (ceiling - base).min(2.65)],
                    "office-timber",
                )?;
            }
        }
    }
    Ok(stair.as_ref().map(|s| s.aperture(edge)))
}
