//! Elevation-wide office envelopes. A building chooses a structural rhythm once;
//! cladding courses, glass joints and floor edges follow it around the footprint.
use super::{
    elevation::{CASSETTE_BACKING, ENTRY_HEIGHT, Face},
    office_interior,
};
use crate::construction::procedural::{Building, Edge, Footprint};
use crate::resolve::MAX_EXPANDED_ELEMENTS;
use superspec_types::diagnostic::Diagnostic;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Envelope {
    Glass,
    Metal,
    Ribbon,
}
impl Envelope {
    pub(super) fn for_massing(footprint: &Footprint, floors: usize, seed: u32) -> Self {
        if floors >= 3 && footprint.front_edge().span >= 18. && seed.is_multiple_of(3) {
            Self::Ribbon
        } else if seed.is_multiple_of(2) {
            Self::Glass
        } else {
            Self::Metal
        }
    }
}

pub(super) const GROUND_FINISH: f64 = 0.04;
pub(super) const FLOOR_SLAB: f64 = 0.17;
pub(super) const ROOF_SLAB: f64 = 0.18;

#[cfg(test)]
#[test]
fn small_portal_doors_fit_under_the_actual_soffit_and_coping() {
    use super::super::{modern_industrial::Industrial, procedural};
    let theme = Industrial::new(superspec_profiles::StandardPalette::Painterly);
    for (height, expected) in [(2.75, None), (3.02, Some(2.1202)), (4.5, Some(2.31))] {
        let aml = format!(
            r#"<architecture version="1" id="test"><building id="office" subtheme="office-metal"
                    width="16" depth="9" floors="1" height="{height}"/></architecture>"#
        );
        let mut doc = superspec_aml::architecture::parse(&aml).unwrap();
        procedural::expand(&mut doc, Some(&theme), Some(&theme), None).unwrap();
        let actual = doc.elements[0].children.iter()
            .find(|node| node.text("src") == Some("@standard/industrial/glazed-entry-frame.geometry.json"))
            .and_then(|node| serde_json::from_str::<serde_json::Value>(node.text("parameters")?).unwrap()["height"].as_f64());
        match (actual, expected) {
            (Some(a), Some(b)) => assert!((a - b).abs() < 1e-6, "{height} m portal: {a} m door"),
            pair => assert_eq!(pair, (None, None)),
        }
    }
}

pub(super) const SILVER: &str = "office-silver";
pub(super) const DARK: &str = "office-graphite";
pub(super) const CONCRETE: &str = "industrial-office-concrete";
pub(super) const LINING: &str = "office-lining";
pub(super) const TIMBER: &str = "office-timber";

#[derive(Clone, Copy)]
struct Portal {
    start: f64,
    end: f64,
    setback: f64,
    head: f64,
}

impl Portal {
    fn fit(
        front: &Edge,
        footprint: &Footprint,
        height: f64,
        pitch: f64,
        seed: u32,
        envelope: Envelope,
    ) -> Option<Self> {
        if front.span < 4. || footprint.remaining_profile_vertices() < 4 {
            return None;
        }
        let (start, end, head) = if envelope == Envelope::Ribbon {
            if front.span < 5. {
                return None;
            }
            let width = (front.span * 0.19).clamp(3.4, 7.2);
            let middle = front.span * (0.46 + 0.018 * f64::from(seed % 5));
            (middle - width * 0.5, middle + width * 0.5, height - 0.24)
        } else {
            let end = front.span - (0.018 * front.span).clamp(0.22, 0.65);
            let share = 0.43 + 0.025 * ((seed >> 1) % 4) as f64;
            let start = (front.span * (1. - share)).min(end - 2.4);
            (start, end, (height * 0.81).min(2. * pitch - 0.22))
        };
        // Keep the designed reveal when possible. Move the whole portal when
        // a better approach lies outside it, preserving its span for kit reuse.
        let inset = if envelope == Envelope::Ribbon {
            0.123
        } else {
            0.
        };
        let mid = (start + end) * 0.5;
        let fit = |a, b| {
            footprint
                .approach
                .fit([a + 1.05 + inset, b - 1.05 - inset], 2.08, mid, 0.1)
        };
        let margin = if envelope == Envelope::Ribbon {
            0.6
        } else {
            0.22
        };
        let current = fit(start, end);
        let (start, end) = if let Some((rank, x)) = fit(margin, front.span - margin)
            && current.is_none_or(|(r, _)| rank > r)
        {
            let width = end - start;
            let left = (x - width * 0.5).clamp(margin, front.span - width - margin);
            (left, left + width)
        } else {
            (start, end)
        };
        let depth = Edge::strip_depth(
            start - 0.04,
            end + 0.04,
            &front.inward_segments(&footprint.edges),
        );
        let desired = if envelope == Envelope::Metal {
            (front.span * 0.088).clamp(0.65, 3.1)
        } else {
            (front.span * 0.057).clamp(0.56, 2.05)
        };
        let setback = desired.min(depth * 0.32);
        (setback > 0.24 && head >= 2.05).then_some(Self {
            start,
            end,
            head,
            setback,
        })
    }
}

fn bay_pitch(seed: u32) -> f64 {
    2.50 + f64::from((seed >> 2) % 8) * 0.10
}

pub(super) fn entry_rank(
    footprint: &Footprint,
    height: f64,
    floors: usize,
    seed: u32,
    envelope: Envelope,
) -> Option<usize> {
    if !footprint.has_frontage_depth(0.45) {
        return None;
    }
    openings(
        footprint,
        height,
        height / floors as f64,
        bay_pitch(seed),
        seed,
        envelope,
    )
    .1
    .map(|(rank, _)| rank)
}

fn openings(
    footprint: &Footprint,
    height: f64,
    pitch: f64,
    bay_pitch: f64,
    seed: u32,
    envelope: Envelope,
) -> (Option<Portal>, Option<(usize, [f64; 2])>) {
    let front = footprint.front_edge();
    let portal = (envelope != Envelope::Glass)
        .then(|| Portal::fit(front, footprint, height, pitch, seed, envelope))
        .flatten();
    let entry_run = portal
        .map(|p| {
            let trim = if envelope == Envelope::Ribbon {
                0.123
            } else {
                0.
            };
            (p.start + trim, p.end - trim)
        })
        .or_else(|| (envelope == Envelope::Glass).then_some((0., front.span)));
    let entry = entry_run.and_then(|(from, to)| {
        if to - from < 2.35 {
            return None;
        }
        let bays = ((to - from) / bay_pitch).round().max(1.);
        let bay = (to - from) / bays;
        let preferred = from + ((0.5 * (bays - 1.)).floor() + 0.5) * bay;
        // Use a standard narrower pair only if it buys a better approach.
        let normal = bay.min(2.48);
        [normal.min(2.08), normal]
            .into_iter()
            .filter_map(|width| {
                let half = width / 2.;
                let (rank, x) =
                    footprint
                        .approach
                        .fit([from + half, to - half], width, preferred, bay)?;
                Some((rank, [x - half, x + half]))
            })
            .max_by_key(|(rank, _)| *rank)
    });

    (portal, entry)
}

pub(super) fn dress(
    building: &mut Building<'_, '_>,
    footprint: &Footprint,
    height: f64,
    floors: usize,
    palette: &str,
    envelope: Envelope,
    seed: u32,
) -> Result<(), Diagnostic> {
    let pitch = height / floors as f64;
    let front = footprint.front_edge();
    if front.span < 2.2 || pitch < 1.9 || !footprint.has_frontage_depth(0.45) {
        return Ok(());
    }
    // Bound the unexpanded elevation grid before allocating components or walking enormous rows.
    let bay_pitch = bay_pitch(seed);
    let slots = footprint
        .edges
        .iter()
        .map(|e| (e.span / bay_pitch).ceil().max(1.))
        .sum::<f64>()
        * floors as f64;
    if slots > MAX_EXPANDED_ELEMENTS as f64 {
        return Err(building.source.fail(
            "AML_COMPLEXITY",
            "Office elevation exceeds the element expansion budget.",
        ));
    }
    let (portal, door) = if building.source.boolean("entrance", true) {
        openings(footprint, height, pitch, bay_pitch, seed, envelope)
    } else {
        (None, None)
    };
    let entry = door.map(|(_, run)| run);
    // A shallow metal footprint can still carry the flat cladding and ribbon sides.
    building.open_envelope();
    let mut stair = None;
    let interior = if envelope == Envelope::Ribbon {
        // Occupied workstations span the glazed wings. Keep their desks behind the lobby reveal.
        Some((0., front.span, portal.map_or(0.102, |p| p.setback)))
    } else {
        portal
            .map(|p| (p.start, p.end, p.setback))
            .or_else(|| (envelope == Envelope::Glass).then_some((0., front.span, 0.035)))
    };
    if let Some((start, end, setback)) = interior {
        stair = office_interior::furnish(
            building, footprint, front, start, end, setback, height, floors, seed, palette, entry,
        )?;
    }
    if envelope == Envelope::Metal
        && let Some(p) = portal
    {
        office_interior::entry_planter(building, front, p.start, p.end, p.setback, seed, entry)?;
    }
    let full = format!("{}/footprint", building.source.id);
    building.slab("floor/ground", &full, 0., GROUND_FINISH, LINING)?;
    building.slab("floor/roof", &full, height - ROOF_SLAB, ROOF_SLAB, LINING)?;
    if floors > 1 {
        let notch = portal.map(|p| (front, p.start, p.end, p.setback));
        // Above the portal the original street wall resumes. The stairwell runs through all floors.
        let interior = if stair.is_some() || notch.is_some() {
            building.slab_profile("floor-plate", footprint, notch, stair.clone())?
        } else {
            full.clone()
        };
        let upper = if portal.is_some() && floors > 2 && stair.is_some() {
            building.slab_profile("upper-floor-plate", footprint, None, stair)?
        } else if portal.is_none() {
            interior.clone()
        } else {
            full.clone()
        };
        for tier in 1..floors {
            let z = tier as f64 * pitch;
            let plate = if portal.is_some_and(|p| z >= p.head) {
                &upper
            } else {
                &interior
            };
            building.slab(
                &format!("floor/{tier}"),
                plate,
                z - FLOOR_SLAB,
                FLOOR_SLAB,
                LINING,
            )?;
        }
    }
    for edge in &footprint.edges {
        let mut face = Face::new(building, edge, bay_pitch, pitch);
        let primary = edge.ring == 0 && edge.index == footprint.front;
        let is_return = edge.ring == 0 && edge.start == front.end;
        if envelope == Envelope::Ribbon && primary {
            face.ribbon_front(height, floors, portal, entry)?;
        } else if envelope == Envelope::Ribbon && is_return {
            face.fluted_end(height)?;
        } else if primary && envelope == Envelope::Metal {
            face.metal_front(height, portal, entry)?;
        } else if primary || (is_return && envelope == Envelope::Glass) {
            let span = if primary {
                edge.span
            } else {
                edge.span.min((edge.span * 0.31).clamp(2.2, 6.0))
            };
            face.curtain(0., span, height, 0.035, true, entry.filter(|_| primary))?;
            if span < edge.span {
                face.opaque("return", span, edge.span, 0., height, CONCRETE)?;
            }
        } else if edge.ring == 0 && edge.faces_away_from(front) {
            face.service_wall(height, floors)?;
        } else {
            face.ribbon_side(height, floors, envelope)?;
        }
    }
    Ok(())
}

impl Face<'_, '_, '_> {
    fn curtain(
        &mut self,
        from: f64,
        to: f64,
        head: f64,
        depth: f64,
        silver: bool,
        door: Option<[f64; 2]>,
    ) -> Result<(), Diagnostic> {
        let levels = (head / self.pitch).ceil() as usize;
        let trim = if silver { SILVER } else { DARK };
        let joint = if silver { 0.026 } else { 0.056 };
        let band = if silver { 0.18 } else { 0.23 };
        let coping = 0.16;
        let clear_head = (head - coping).min(self.pitch - band + 0.015);
        let door_height = (clear_head - GROUND_FINISH).min(ENTRY_HEIGHT);
        let entry = door
            .filter(|_| door_height >= 2.)
            .map(|[a, b]| (a, b, GROUND_FINISH + door_height));
        for tier in 0..levels {
            let z = tier as f64 * self.pitch;
            let top = head.min(z + self.pitch);
            if tier == 0 && entry.is_none() && self.screens_ground_floor(from, to) {
                self.opaque("glass/base-wall", from, to, 0., top, CONCRETE)?;
                continue;
            }
            self.glass_at_entry(
                &format!("glass/{tier}"),
                from,
                to,
                if tier == 0 { GROUND_FINISH } else { z },
                top,
                depth,
                joint,
                tier == 0,
                entry,
            )?;
            if tier == 0 {
                continue;
            }
            self.block(
                &format!("glass/{tier}/slab-edge"),
                from,
                depth - 0.053,
                z - band + 0.015,
                to - from,
                0.096,
                band,
                trim,
            )?;
        }
        self.block(
            "glass/coping",
            from,
            depth - 0.053,
            head - coping,
            to - from,
            0.096,
            coping,
            trim,
        )?;
        if let Some((left, right, _)) = entry {
            self.glazed_door(
                "entry",
                (left + right) / 2.,
                right - left,
                [GROUND_FINISH, door_height],
                depth,
            )?;
        }
        Ok(())
    }

    fn metal_front(
        &mut self,
        height: f64,
        portal: Option<Portal>,
        entry: Option<[f64; 2]>,
    ) -> Result<(), Diagnostic> {
        let span = self.edge.span;
        let Some(p) = portal else {
            return self.cassettes("field", 0., span, 0., height);
        };
        self.cassettes("field", 0., p.start, 0., p.head)?;
        self.cassettes("crown-left", 0., p.start, p.head, height)?;
        self.cassettes("crown-right", p.start, span, p.head, height)?;
        self.cassettes("end", p.end, span, 0., p.head)?;
        for (name, x) in [("left", p.start - 0.028), ("right", p.end)] {
            self.block(
                &format!("portal/{name}-reveal"),
                x,
                0.,
                0.04,
                0.028,
                p.setback + 0.07,
                p.head - 0.04,
                DARK,
            )?;
            self.block(
                &format!("portal/{name}-fold"),
                x - 0.004,
                -0.031,
                0.04,
                0.035,
                0.087,
                p.head - 0.04,
                SILVER,
            )?;
        }
        self.block(
            "portal/soffit",
            p.start,
            0.,
            p.head - 0.09,
            p.end - p.start,
            p.setback + 0.07,
            0.09,
            DARK,
        )?;
        let rows = (p.setback / 0.205).round().max(1.) as usize;
        let width = p.setback / rows as f64;
        for row in 0..rows {
            self.block(
                &format!("portal/soffit/board-{row}"),
                p.start,
                row as f64 * width,
                p.head - 0.126,
                p.end - p.start,
                width - 0.005,
                0.038,
                TIMBER,
            )?;
        }
        let lights = ((p.end - p.start) / 3.7).floor().max(1.) as usize;
        for i in 0..lights {
            self.ceiling_light(
                &format!("portal/downlight-{i}"),
                [
                    p.start + (i as f64 + 0.5) * (p.end - p.start) / lights as f64 - 0.044,
                    p.setback * 0.47,
                    p.head - 0.136,
                ],
                [0.088, 0.088, 0.015],
                false,
            )?;
        }
        self.curtain(p.start, p.end, p.head - 0.126, p.setback, false, entry)
    }

    /// Fit full cassettes to each uninterrupted field. Their shadow gaps reveal the recessed liner.
    fn cassettes(
        &mut self,
        name: &str,
        from: f64,
        to: f64,
        bottom: f64,
        top: f64,
    ) -> Result<(), Diagnostic> {
        let (span, h) = (to - from, top - bottom);
        self.block(
            &format!("{name}/liner"),
            from,
            CASSETTE_BACKING,
            bottom,
            span,
            0.08,
            h,
            DARK,
        )?;
        let nx = (self.edge.span / (self.bay_pitch * 2.52)).round().max(1.);
        let bay = self.edge.span / nx;
        for row in (bottom / self.pitch).floor() as usize..(top / self.pitch).ceil() as usize {
            self.cassette_course(
                &format!("{name}/panel-{row}"),
                from,
                to,
                bottom.max(row as f64 * self.pitch),
                top.min((row + 1) as f64 * self.pitch),
                0.,
                bay,
            )?;
        }
        Ok(())
    }

    fn ribbon_front(
        &mut self,
        height: f64,
        floors: usize,
        portal: Option<Portal>,
        entry: Option<[f64; 2]>,
    ) -> Result<(), Diagnostic> {
        let Some(p) = portal else {
            return self.ribbon_side(height, floors, Envelope::Ribbon);
        };
        self.ribbon_wing("west-wing", 0., p.start, height, floors)?;
        self.ribbon_wing("east-wing", p.end, self.edge.span, height, floors)?;
        self.opaque("portal/crown", p.start, p.end, p.head, height, LINING)?;
        for (name, x) in [("left", p.start), ("right", p.end - 0.08)] {
            self.block(
                &format!("portal/{name}-jamb"),
                x,
                -0.015,
                0.,
                0.08,
                p.setback + 0.14,
                p.head,
                LINING,
            )?;
            let lining_x = if name == "left" { x + 0.08 } else { x - 0.042 };
            self.block(
                &format!("portal/{name}-lining"),
                lining_x,
                0.08,
                0.04,
                0.042,
                p.setback,
                p.head - 0.04,
                TIMBER,
            )?;
        }
        self.block(
            "portal/soffit",
            p.start + 0.08,
            0.,
            p.head - 0.064,
            p.end - p.start - 0.16,
            p.setback,
            0.064,
            TIMBER,
        )?;
        self.curtain(
            p.start + 0.123,
            p.end - 0.123,
            p.head - 0.064,
            p.setback,
            false,
            entry,
        )?;
        let width = p.end - p.start - 0.25;
        for tier in 1..floors {
            let z = tier as f64 * self.pitch;
            let id = format!("portal/balcony-{tier}");
            self.block(
                &format!("{id}/deck"),
                p.start + 0.125,
                0.07,
                z - 0.2,
                width,
                p.setback - 0.06,
                0.2,
                DARK,
            )?;
            for (k, lift) in [0.42, 0.98].into_iter().enumerate() {
                self.block(
                    &format!("{id}/rail-{k}"),
                    p.start + 0.125,
                    0.14,
                    z + lift,
                    width,
                    0.04,
                    0.036,
                    DARK,
                )?;
            }
            let bays = (width / 1.4).ceil() as usize;
            for i in 0..=bays {
                let x = p.start + 0.125 + i as f64 * (width - 0.04) / bays as f64;
                self.block(&format!("{id}/post-{i}"), x, 0.14, z, 0.04, 0.04, 1.0, DARK)?;
            }
        }
        Ok(())
    }

    fn ribbon_wing(
        &mut self,
        name: &str,
        from: f64,
        to: f64,
        height: f64,
        floors: usize,
    ) -> Result<(), Diagnostic> {
        let pier = (0.025 * (to - from)).clamp(0.14, 0.40);
        self.opaque(
            &format!("{name}/start"),
            from,
            from + pier,
            0.,
            height,
            LINING,
        )?;
        self.opaque(&format!("{name}/end"), to - pier, to, 0., height, LINING)?;
        for tier in 0..floors {
            let z = tier as f64 * self.pitch;
            let sill = z + self.pitch * 0.17;
            let head = z + self.pitch * 0.77;
            let id = format!("{name}/{tier}");
            self.opaque(
                &format!("{id}/spandrel"),
                from + pier,
                to - pier,
                z,
                sill,
                LINING,
            )?;
            self.glass(
                &format!("{id}/ribbon"),
                from + pier,
                to - pier,
                sill,
                head,
                0.16,
                0.059,
            )?;
            self.opaque(
                &format!("{id}/head"),
                from + pier,
                to - pier,
                head,
                z + self.pitch,
                LINING,
            )?;
            for (name, elevation) in [("sill-fold", sill - 0.035), ("head-fold", head - 0.015)] {
                self.block(
                    &format!("{id}/{name}"),
                    from + pier,
                    -0.047,
                    elevation,
                    to - from - 2. * pier,
                    0.23,
                    0.045,
                    DARK,
                )?;
            }
        }
        Ok(())
    }

    fn fluted_end(&mut self, height: f64) -> Result<(), Diagnostic> {
        let span = self.edge.span;
        self.opaque("end-wall", 0., span, 0., height, DARK)?;
        // A small number of formed folds breaks the grazing highlight from roof to plinth.
        let bays = (span / 0.43).round().max(1.) as usize;
        for i in 0..bays {
            self.block(
                &format!("flute-{i}"),
                (i as f64 + 0.5) * span / bays as f64 - 0.018,
                -0.045,
                0.06,
                0.036,
                0.04,
                height - 0.06,
                DARK,
            )?;
        }
        Ok(())
    }

    /// Back-of-house volumes close the view behind the occupied floor. Two
    /// stacked clerestory bays bring in north light without a horizon through the room.
    fn service_wall(&mut self, height: f64, floors: usize) -> Result<(), Diagnostic> {
        let span = self.edge.span;
        if span < 7.2 {
            return self.opaque("service-wall", 0., span, 0., height, CONCRETE);
        }
        let groups = if span >= 20. { 2 } else { 1 };
        let mut cursor = 0.;
        for bay in 0..groups {
            let center = span
                * if groups == 1 {
                    0.24
                } else if bay == 0 {
                    0.22
                } else {
                    0.79
                };
            let w = (span * 0.14).clamp(1.5, 4.8);
            let (a, b) = (center - 0.5 * w, center + 0.5 * w);
            self.opaque(
                &format!("service-wall/pier-{bay}"),
                cursor,
                a,
                0.,
                height,
                CONCRETE,
            )?;
            for tier in 0..floors {
                let base = tier as f64 * self.pitch;
                let top = base + self.pitch;
                let sill = base + self.pitch * 0.62;
                let head = base + self.pitch * 0.89;
                let id = format!("service-wall/light-{bay}-{tier}");
                self.opaque(&format!("{id}/lower"), a, b, base, sill, CONCRETE)?;
                self.glass(&id, a, b, sill, head, 0.073, 0.052)?;
                self.opaque(&format!("{id}/upper"), a, b, head, top, CONCRETE)?;
            }
            cursor = b;
        }
        self.opaque("service-wall/end", cursor, span, 0., height, CONCRETE)
    }

    fn ribbon_side(
        &mut self,
        height: f64,
        floors: usize,
        envelope: Envelope,
    ) -> Result<(), Diagnostic> {
        let span = self.edge.span;
        let role = if envelope == Envelope::Metal {
            DARK
        } else {
            CONCRETE
        };
        if span < 4.0 {
            return self.opaque("wall", 0., span, 0., height, role);
        }
        let pier = (span * 0.10).clamp(0.42, 2.2);
        self.opaque("start-pier", 0., pier, 0., height, role)?;
        self.opaque("end-pier", span - pier, span, 0., height, role)?;
        for tier in 0..floors {
            let z = tier as f64 * self.pitch;
            if tier == 0 && self.screens_ground_floor(pier, span - pier) {
                self.opaque("ribbon/base-wall", pier, span - pier, 0., self.pitch, role)?;
                continue;
            }
            let sill = z + self.pitch * 0.30;
            let head = z + self.pitch * 0.78;
            self.opaque(
                &format!("ribbon/{tier}/sill"),
                pier,
                span - pier,
                z,
                sill,
                role,
            )?;
            self.glass(
                &format!("ribbon/{tier}"),
                pier,
                span - pier,
                sill,
                head,
                0.102,
                0.075,
            )?;
            self.opaque(
                &format!("ribbon/{tier}/head"),
                pier,
                span - pier,
                head,
                z + self.pitch,
                role,
            )?;
        }
        Ok(())
    }
}
