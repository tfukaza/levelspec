//! Street façades, floor plates and terrace boundaries derived from the occupied volumes.
use super::{
    elevation::{CASSETTE_BACKING, ENTRY_HEIGHT, Face, SILL_HEIGHT},
    office::{
        CONCRETE, DARK, Envelope, FLOOR_SLAB, GROUND_FINISH, LINING, ROOF_SLAB, SILVER, TIMBER,
    },
};
use crate::construction::procedural::{Building, Edge, Footprint, MassLobby, MassPlan};
use crate::resolve::MAX_EXPANDED_ELEMENTS;
use std::collections::BTreeMap;
use superspec_types::diagnostic::Diagnostic;

const GLASS: &str = "office-curtain-glass";
const CLEAR: &str = "office-glass";

/// At a clipped corner the original grid keeps going through the setback.
/// The same origin gives both senses of a parallel edge identical stations.
struct Grid {
    origin: f64,
    bay: f64,
}

impl Grid {
    fn stations(
        &self,
        a: f64,
        b: f64,
        divisions: u32,
        margin: f64,
    ) -> impl Iterator<Item = (i64, f64)> {
        let step = self.bay / f64::from(divisions);
        let first = ((a + margin - self.origin) / step).ceil() as i64;
        let last = ((b - margin - self.origin) / step).floor() as i64;
        (first..=last).map(move |i| (i, self.origin + i as f64 * step))
    }
}

impl MassLobby {
    fn entry(&self, face: &mut Face<'_, '_, '_>, open_head: f64) -> Result<(), Diagnostic> {
        let (a, b) = (self.start, self.end);
        let mid = (a + b) / 2.;
        let w = b - a;
        let head = open_head + 0.095;
        let glass = self.glass_depth;
        let rear = self.rear;
        for (name, x) in [("left", a), ("right", b - MassLobby::JAMB)] {
            face.block(
                &format!("lobby/{name}-jamb"),
                x,
                0.,
                MassLobby::FLOOR,
                MassLobby::JAMB,
                glass,
                head - MassLobby::FLOOR,
                DARK,
            )?;
        }
        face.block(
            "lobby/timber-soffit",
            a,
            0.,
            head - 0.095,
            w,
            rear,
            0.095,
            TIMBER,
        )?;
        face.block("lobby/head", a, -0.055, head - 0.07, w, 0.14, 0.21, SILVER)?;
        face.glass_at_entry(
            "lobby/entrance",
            a + MassLobby::JAMB,
            b - MassLobby::JAMB,
            MassLobby::FLOOR,
            head - 0.095,
            glass,
            0.064,
            true,
            Some((mid - 1.04, mid + 1.04, MassLobby::FLOOR + ENTRY_HEIGHT)),
        )?;
        face.glazed_door(
            "lobby/door",
            mid,
            2.08,
            [MassLobby::FLOOR, ENTRY_HEIGHT],
            glass,
        )?;
        face.block(
            "lobby/transom",
            a + MassLobby::JAMB,
            glass - 0.023,
            head * 0.65,
            w - 0.34,
            0.082,
            0.052,
            DARK,
        )?;
        // A deep, lit reception alcove and full-height columns give the recess scale.
        face.block(
            "lobby/rear-wall",
            a + 0.20,
            rear - 0.16,
            MassLobby::FLOOR,
            w - 0.4,
            0.14,
            head - MassLobby::FLOOR,
            LINING,
        )?;
        for (i, station) in [0.18, 0.82].into_iter().enumerate() {
            let x = a + w * station;
            face.column(
                &format!("lobby/column-{i}"),
                [x - 0.20, glass + 0.60, MassLobby::FLOOR],
                [0.40, 0.44, head - 0.135],
                CONCRETE,
            )?;
            face.ceiling_light(
                &format!("lobby/soffit-light-{i}"),
                [x - 0.44, glass * 0.53, head - 0.107],
                [0.88, 0.08, 0.016],
                false,
            )?;
        }
        let counter = (w * 0.28).min(3.6);
        face.block(
            "lobby/reception",
            mid - counter * 0.55,
            rear - 1.05,
            MassLobby::FLOOR,
            counter,
            0.68,
            0.96,
            TIMBER,
        )?;
        face.block(
            "lobby/countertop",
            mid - counter * 0.55 - 0.04,
            rear - 1.09,
            MassLobby::FLOOR + 0.96,
            counter + 0.08,
            0.76,
            0.055,
            LINING,
        )
    }
}

struct Curtain<'a> {
    grid: &'a Grid,
    levels: &'a [f64],
    envelope: Envelope,
    // The street frontage and its terrace returns carry the strongest vertical members.
    street: bool,
    back: bool,
    /// Centre and bottom level of the access door on a terrace return.
    door: Option<(f64, usize)>,
    /// Vertical extents at each bay station, collected in ascending elevation.
    fin_runs: BTreeMap<i64, Vec<[f64; 2]>>,
}

// Long glazing members splice in the opaque slab band. Their near fittings can
// then switch separately at street and upper levels. Both pieces meet exactly.
fn storey_spans(levels: &[f64], bottom: f64, top: f64) -> impl Iterator<Item = [f64; 2]> + '_ {
    let mut start = bottom;
    levels
        .iter()
        .map(|level| level - 0.11)
        .filter(move |&joint| joint > bottom + 0.24 && joint < top - 0.24)
        .chain(std::iter::once(top))
        .map(move |end| [std::mem::replace(&mut start, end), end])
}

impl Curtain<'_> {
    fn field(
        &mut self,
        face: &mut Face<'_, '_, '_>,
        name: &str,
        a: f64,
        b: f64,
        first: usize,
        end: usize,
    ) -> Result<(), Diagnostic> {
        if b - a <= 0.002 || first >= end {
            return Ok(());
        }
        let (z0, z1) = (self.levels[first], self.levels[end]);
        let base = first == 0;
        let ribbon = self.envelope == Envelope::Ribbon;
        let opaque_end = self.back || (self.envelope == Envelope::Metal && !self.street);
        let glass = if base { 0.38 } else { 0.05 };
        for i in first..end {
            let low = self.levels[i];
            let high = self.levels[i + 1];
            let pitch = high - low;
            let id = format!("{name}/level-{i}");
            let sill = if base {
                GROUND_FINISH
            } else if opaque_end {
                pitch * 0.23
            } else if ribbon {
                pitch * 0.13
            } else {
                0.
            };
            // The head flashing drops below the slab soffit, including where an
            // occupied volume ends at a terrace. The glass terminates against it.
            let slab_cover = ROOF_SLAB.max(FLOOR_SLAB) + 0.012;
            let fascia = if base {
                0.47
            } else if opaque_end {
                pitch * 0.20
            } else if ribbon {
                pitch * 0.15
            } else {
                slab_cover
            }
            .max(slab_cover);
            let panel = if base || opaque_end || ribbon {
                SILVER
            } else {
                DARK
            };
            let door = self.door.filter(|(_, level)| *level == i);
            face.block(
                &format!("{id}/glass"),
                a,
                glass,
                low + sill,
                b - a,
                0.016,
                pitch - sill - fascia,
                if base { CLEAR } else { GLASS },
            )?;
            if sill > GROUND_FINISH {
                if let Some((x, _)) = door {
                    face.block(
                        &format!("{id}/left-sill"),
                        a,
                        -0.01,
                        low,
                        x - 0.95 - a,
                        0.16,
                        sill,
                        panel,
                    )?;
                    face.block(
                        &format!("{id}/threshold-pane"),
                        x - 0.95,
                        glass,
                        low,
                        1.90,
                        0.016,
                        sill,
                        GLASS,
                    )?;
                    face.block(
                        &format!("{id}/right-sill"),
                        x + 0.95,
                        -0.01,
                        low,
                        b - x - 0.95,
                        0.16,
                        sill,
                        panel,
                    )?;
                } else {
                    face.block(
                        &format!("{id}/sill"),
                        a,
                        -0.01,
                        low,
                        b - a,
                        0.16,
                        sill,
                        panel,
                    )?;
                }
            }
            if base {
                face.sill(&format!("{id}/glazing-sill"), a, b, glass, low + sill)?;
            }
            // The street canopy and the metal return elevations use folded pans.
            // Ordinary curtain-wall pressure plates stay narrow around the glass.
            let cassettes =
                (base && self.street) || (opaque_end && self.envelope == Envelope::Metal);
            face.block(
                &format!("{id}/fascia"),
                a,
                if cassettes { CASSETTE_BACKING } else { -0.02 },
                high - fascia,
                b - a,
                glass + 0.12,
                fascia,
                if cassettes { DARK } else { panel },
            )?;
            if cassettes {
                face.cassette_course(
                    &format!("{id}/fascia/panel"),
                    a,
                    b,
                    high - fascia,
                    high,
                    self.grid.origin,
                    self.grid.bay,
                )?;
            }
            if !base && !opaque_end && !ribbon {
                // Slim dark shadow box behind the glass conceals the slab from the street.
                face.block(
                    &format!("{id}/spandrel"),
                    a + 0.016,
                    0.16,
                    high - 0.49,
                    b - a - 0.032,
                    0.08,
                    0.33,
                    DARK,
                )?;
            }
        }
        for (j, x) in self.grid.stations(a, b, 2, 0.29) {
            let main = j.rem_euclid(2) == 0;
            let narrow = base || !main || opaque_end || (ribbon && j.rem_euclid(4) != 0);
            let low = if let Some((center, level)) = self.door
                && level == first
                && (x - center).abs() < 1.05
            {
                z0 + 2.34
            } else {
                z0
            };
            let id = format!("{name}/vertical-{j}");
            if !narrow && self.street && self.envelope != Envelope::Metal {
                let runs = self.fin_runs.entry(j).or_default();
                if let Some(last) = runs.last_mut().filter(|last| last[1] == low) {
                    last[1] = z1;
                } else {
                    runs.push([low, z1]);
                }
                continue;
            }
            let (width, depth, finish, y) = if base && main {
                (0.48, glass + 0.23, CONCRETE, 0.)
            } else if narrow {
                (0.055, 0.085, DARK, glass - 0.031)
            } else {
                (0.13, 0.17, DARK, -0.07)
            };
            if base && main {
                face.column(
                    &id,
                    [x - width / 2., y, low],
                    [width, depth, z1 - low],
                    finish,
                )?;
            } else if narrow {
                let bottom = if base {
                    low + GROUND_FINISH + SILL_HEIGHT
                } else {
                    low
                };
                for (course, [start, end]) in storey_spans(self.levels, bottom, z1).enumerate() {
                    let name = if course == 0 {
                        id.clone()
                    } else {
                        format!("{id}/course-{course}")
                    };
                    face.pressure_cap(&name, x, glass, start, end, width)?;
                }
            } else {
                face.block(&id, x - width / 2., y, low, width, depth, z1 - low, finish)?;
            }
            // Folded hoods span pairs of floors on the metal office. The alternate
            // stations keep the curtain visible across broad areas of the frontage.
            if self.envelope == Envelope::Metal && self.street && main && !base {
                for floor in first..end {
                    let pair = floor / 2;
                    if (j.div_euclid(2) + pair as i64).rem_euclid(3) != 0 {
                        continue;
                    }
                    let bottom = self.levels[floor] + if floor % 2 == 0 { 0.14 } else { 0. };
                    let top = self.levels[floor + 1]
                        - if floor % 2 == 1 || floor + 1 == end {
                            0.13
                        } else {
                            0.
                        };
                    face.folded_panel(
                        &format!("{name}/fold-{j}-{floor}"),
                        [x - 0.20, -0.27, bottom.max(low) + 0.022],
                        [0.40, 0.29, top - bottom.max(low) - 0.044],
                        "graphite",
                    )?;
                }
            }
        }
        Ok(())
    }

    /// A fin crosses floor transoms and changes in glazing infill. Terminate
    /// the folded profile only at the actual end of its occupied run.
    fn finish_fins(self, face: &mut Face<'_, '_, '_>) -> Result<(), Diagnostic> {
        for (station, runs) in self.fin_runs {
            let x = self.grid.origin + station as f64 * (self.grid.bay / 2.);
            for (i, [low, high]) in runs.into_iter().enumerate() {
                for (course, [start, end]) in storey_spans(self.levels, low, high).enumerate() {
                    let run = format!("fin-{station}/run-{i}");
                    let name = if course == 0 {
                        run
                    } else {
                        format!("{run}/course-{course}")
                    };
                    face.folded_panel(
                        &name,
                        [x - 0.19, -0.085, start],
                        [0.38, 0.21, end - start],
                        "oxide",
                    )?;
                }
            }
        }
        Ok(())
    }
}

pub(super) fn dress(
    building: &mut Building<'_, '_>,
    footprint: &Footprint,
    plan: &MassPlan,
    envelope: Envelope,
    seed: u32,
    palette: &str,
) -> Result<(), Diagnostic> {
    let slots: f64 = plan
        .volumes
        .iter()
        .map(|v| {
            v.footprint
                .edges
                .iter()
                .map(|e| (2. * e.span / plan.bay).ceil())
                .sum::<f64>()
                * (v.end - v.first) as f64
        })
        .sum();
    if slots > MAX_EXPANDED_ELEMENTS as f64 {
        return Err(building.source.fail(
            "AML_COMPLEXITY",
            "Office elevation exceeds the element expansion budget.",
        ));
    }
    building.open_envelope();
    let front = footprint.front_edge();
    let lobby = plan.lobby;
    for volume in &plan.volumes {
        let profile = volume.profile_id(&building.source.id);
        let id = format!("mass/{}/floor", volume.name);
        let base = volume.first == 0;
        if base {
            building.slab(&format!("{id}/ground"), &profile, 0., GROUND_FINISH, LINING)?;
        }
        for i in volume.first + 1..=volume.end {
            let lobby_plate = if base && i == 1 {
                if let Some(lobby) = &lobby {
                    Some(building.slab_profile(
                        "lobby/floor-plate",
                        footprint,
                        Some((front, lobby.start, lobby.end, lobby.rear)),
                        [],
                    )?)
                } else {
                    None
                }
            } else {
                None
            };
            let top = i == volume.end;
            let thickness = if top { ROOF_SLAB } else { FLOOR_SLAB };
            building.slab(
                &format!("{id}/{i}"),
                lobby_plate.as_deref().unwrap_or(&profile),
                plan.levels[i] - thickness,
                thickness,
                if top && base { "paving-tile" } else { LINING },
            )?;
        }
        let access = (!base)
            .then(|| terrace_access(&volume.footprint, plan, front))
            .flatten();
        if let Some((edge, center)) = access {
            terrace_seat(building, plan, volume.name, edge, center, seed)?;
        }
        for edge in &volume.footprint.edges {
            let entry = base && edge.ring == 0 && edge.index == footprint.front;
            let door = access
                .filter(|(d, _)| std::ptr::eq(*d, edge))
                .map(|(_, center)| (center, volume.first));
            let terrace_edge = door.is_some();
            let parallel_street =
                (front.station(edge.end) - front.station(edge.start)) / edge.span > 0.85;
            let grid = Grid {
                origin: edge.station(front.start),
                bay: plan.bay,
            };
            let mut curtain = Curtain {
                grid: &grid,
                levels: &plan.levels,
                envelope,
                street: parallel_street || terrace_edge,
                back: edge.faces_away_from(front) && !terrace_edge,
                door,
                fin_runs: BTreeMap::new(),
            };
            let mut face =
                Face::new(building, edge, plan.bay / 2., plan.levels[1]).volume(volume.name);
            for (start, end) in [
                (volume.first, 1.min(volume.end)),
                (1.max(volume.first), 2.min(volume.end)),
                (2.max(volume.first), volume.end),
            ] {
                if start >= end {
                    continue;
                }
                let name = format!("field-{start}");
                if entry
                    && start < 2
                    && let Some(lobby) = &lobby
                {
                    curtain.field(
                        &mut face,
                        &format!("{name}-left"),
                        0.,
                        lobby.start,
                        start,
                        end,
                    )?;
                    curtain.field(
                        &mut face,
                        &format!("{name}-right"),
                        lobby.end,
                        edge.span,
                        start,
                        end,
                    )?;
                } else {
                    curtain.field(&mut face, &name, 0., edge.span, start, end)?;
                }
            }
            curtain.finish_fins(&mut face)?;
            if entry && let Some(lobby) = &lobby {
                lobby.entry(&mut face, plan.levels[2] - MassLobby::HEAD_LINING)?;
            }
            if let Some((center, _)) = door {
                face.glazed_door(
                    "terrace/door",
                    center,
                    1.86,
                    [plan.levels[volume.first], ENTRY_HEIGHT],
                    0.05,
                )?;
            }
            let top = plan.levels[volume.end];
            face.block(
                "roof/coping",
                0.,
                -0.065,
                top - 0.105,
                edge.span,
                0.30,
                0.105,
                DARK,
            )?;
            // Break up the transparent occupied depth with structure and real room partitions.
            if parallel_street || terrace_edge {
                interior(
                    &mut face,
                    &grid,
                    &volume.footprint,
                    &plan.levels,
                    volume.first,
                    volume.end,
                    lobby.as_ref().filter(|_| entry),
                    seed,
                    palette,
                )?;
            }
        }
    }
    let z = plan.levels[plan.volumes[0].end];
    for (i, edge) in plan.guards.iter().enumerate() {
        if edge.span < 0.06 {
            continue;
        }
        let id = format!("terrace/guard-{i}");
        building.physical_block(
            &format!("{id}/glass"),
            edge,
            [0., 0.091, z],
            [edge.span, 0.027, 1.09],
            CLEAR,
        )?;
        building.block(
            &format!("{id}/shoe"),
            edge,
            [0., 0.063, z],
            [edge.span, 0.084, 0.115],
            DARK,
        )?;
        building.block(
            &format!("{id}/rail"),
            edge,
            [0., 0.080, z + 1.085],
            [edge.span, 0.05, 0.036],
            SILVER,
        )?;
        let n = (edge.span / 1.75).ceil() as usize;
        for j in 1..n {
            building.block(
                &format!("{id}/joint-{j}"),
                edge,
                [edge.span * j as f64 / n as f64 - 0.013, 0.081, z + 0.115],
                [0.026, 0.048, 0.97],
                SILVER,
            )?;
        }
    }
    Ok(())
}

/// Choose a pane with a full-width clear landing on the longest shared terrace wall.
fn terrace_access<'a>(
    wing: &'a Footprint,
    plan: &MassPlan,
    front: &Edge,
) -> Option<(&'a Edge, f64)> {
    let mut best = None;
    let mut longest = 0.;
    for edge in &wing.edges {
        let grid = Grid {
            origin: edge.station(front.start) + plan.bay * 0.25,
            bay: plan.bay,
        };
        let obstacles = edge.outward_segments(&plan.terrace.edges);
        for [a, b] in edge.shared_spans(&plan.terrace) {
            if b - a < 2.12 || b - a <= longest {
                continue;
            }
            let mid = (a + b) * 0.5;
            let center = grid
                .stations(a, b, 2, 1.06)
                .map(|(_, x)| x)
                .filter(|&x| Edge::strip_depth(x - 1.06, x + 1.06, &obstacles) >= 1.2)
                .min_by(|x, y| (x - mid).abs().total_cmp(&(y - mid).abs()));
            if let Some(center) = center {
                longest = b - a;
                best = Some((edge, center));
            }
        }
    }
    best
}

/// Use a strip against the occupied return, outside the width of the approach to its door.
fn terrace_seat(
    building: &mut Building<'_, '_>,
    plan: &MassPlan,
    volume: &str,
    edge: &Edge,
    door: f64,
    seed: u32,
) -> Result<(), Diagnostic> {
    let walls = edge.outward_segments(&plan.terrace.edges);
    let z = plan.levels[plan.volumes[0].end];
    let length = plan.bay.min(4.8);
    for [a, b] in edge.shared_spans(&plan.terrace) {
        for x in [a + 1.25, b - 1.25 - length] {
            if x < a + 0.7
                || x + length > b - 0.7
                || (x < door + 1.65 && x + length > door - 1.65)
                || Edge::strip_depth(x - 0.55, x + length + 0.55, &walls) < 4.8
            {
                continue;
            }
            let name = format!("mass/{volume}/terrace");
            super::office_interior::planter(
                building,
                edge,
                &format!("{name}/planting"),
                [x, -1.81, z],
                [length, 1.02],
                seed,
                3,
            )?;
            building.block(
                &format!("{name}/seat"),
                edge,
                [x + 0.18, -2.22, z + 0.39],
                [length - 0.36, 0.49, 0.09],
                "bench-wood",
            )?;
            for (end, near) in [("start", x + 0.4), ("end", x + length - 0.58)] {
                building.block(
                    &format!("{name}/seat-{end}"),
                    edge,
                    [near, -2.1, z],
                    [0.18, 0.30, 0.39],
                    DARK,
                )?;
            }
            return Ok(());
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn interior(
    face: &mut Face<'_, '_, '_>,
    grid: &Grid,
    plate: &Footprint,
    levels: &[f64],
    first: usize,
    end: usize,
    lobby: Option<&MassLobby>,
    seed: u32,
    palette: &str,
) -> Result<(), Diagnostic> {
    let obstacles = face.edge.inward_segments(&plate.edges);
    let station_count = face.edge.span / grid.bay;
    for (j, x) in grid.stations(0., face.edge.span, 1, 1.1) {
        let from = if lobby
            .is_some_and(|l| x > l.start - grid.bay * 0.34 && x < l.end + grid.bay * 0.34)
        {
            first.max(2)
        } else {
            first
        };
        if from == end {
            continue;
        }
        let depth = Edge::strip_depth(x - 0.23, x + 0.23, &obstacles);
        if depth < 4.7 {
            continue;
        }
        face.block(
            &format!("interior/column-{j}"),
            x - 0.20,
            2.65,
            levels[from],
            0.4,
            0.48,
            levels[end] - levels[from] - ROOF_SLAB,
            LINING,
        )?;
        let width = grid.bay * 0.62;
        let a = x - width * 0.5;
        let b = x + width * 0.5;
        if a < 0.45 || b > face.edge.span - 0.45 || Edge::strip_depth(a, b, &obstacles) < 8.4 {
            continue;
        }
        let core = 4.8 + f64::from(seed % 3) * 0.36;
        let room_end = (j + i64::from(seed)).rem_euclid(4) == 1;
        // The spaces between partitions keep an oblique view through the corner glazing.
        if j.rem_euclid(3) != 1 {
            face.block(
                &format!("interior/core-{j}"),
                a,
                core,
                levels[from],
                width,
                0.18,
                levels[end] - levels[from] - ROOF_SLAB,
                if j.rem_euclid(3) == 0 { TIMBER } else { LINING },
            )?;
        }
        if room_end {
            face.block(
                &format!("interior/return-{j}"),
                a,
                1.75,
                levels[from],
                0.15,
                core - 1.58,
                levels[end] - levels[from] - ROOF_SLAB,
                LINING,
            )?;
        }
        // Designate up to two perimeter rooms on each active elevation. The unselected bays
        // remain open office. Frontage stations keep furniture away from the structural columns.
        let glazed_room = [0.21, 0.77]
            .into_iter()
            .any(|fraction| (x / grid.bay - (station_count * fraction).round()).abs() < 0.48);
        for i in from..end {
            let mut top = levels[i + 1] - FLOOR_SLAB;
            if room_end || glazed_room {
                face.block(
                    &format!("interior/ceiling-{j}-{i}"),
                    a,
                    1.09,
                    top - 0.22,
                    width,
                    core - 0.95,
                    0.12,
                    LINING,
                )?;
                top -= 0.22;
            }
            if glazed_room
                && (i == first || i == end - 1 || i % 3 == 1)
                && width >= 2.9
                && x >= 4.
                && x <= face.edge.span - 4.
            {
                let z = if i == 0 { GROUND_FINISH } else { levels[i] };
                face.workstation(
                    &format!("interior/workstation-{j}-{i}"),
                    x - 1.36,
                    1.07,
                    z,
                    false,
                    palette,
                )?;
                face.block(
                    &format!("interior/credenza-{j}-{i}"),
                    a + 0.18,
                    core - 0.60,
                    z,
                    width - 0.36,
                    0.54,
                    1.04,
                    TIMBER,
                )?;
            }
            face.ceiling_light(
                &format!("interior/light-{j}-{i}"),
                [a, 3.30, top - 0.055],
                [width, 0.075, 0.038],
                true,
            )?;
        }
    }
    Ok(())
}
