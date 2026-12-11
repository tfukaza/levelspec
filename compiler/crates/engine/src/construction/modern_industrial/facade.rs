use super::office::Envelope;
use crate::{
    construction::procedural::{Building, Edge, Footprint, MassPlan, Theme},
    resolve::MAX_EXPANDED_ELEMENTS,
};
use serde_json::json;
use superspec_profiles::StandardPalette;
use superspec_types::{architecture::V3, diagnostic::Diagnostic};

const PANEL: &str = "@standard/industrial/ribbed-panel.geometry.json";

const STEEL: &str = "@standard/industrial/steel-member.geometry.json";
const PIPE: &str = "@standard/pipe/straight.geometry.json";

const BAY_PITCH: f64 = 3.;
const CORNER_MARGIN: f64 = 0.30;
const PANEL_MINIMUM: f64 = 0.35;
const PANEL_CLEARANCE: f64 = 0.05;

const PORTAL_CLEARANCE: f64 = 0.22;
const PIPE_CLEARANCE: f64 = 0.39;

pub(in crate::construction) struct Industrial {
    palette: &'static str,
    finishes: StandardPalette,
}

impl Industrial {
    pub(in crate::construction) fn new(palette: StandardPalette) -> Self {
        let finishes = palette;
        let palette = match palette {
            StandardPalette::Painterly => "Painterly",
            StandardPalette::Photographic => "Photographic",
        };
        Self { palette, finishes }
    }
}

impl Theme for Industrial {
    fn bind_asset_finish(
        &self,
        node: &mut superspec_types::architecture::Node,
        role: &str,
    ) -> Result<(), Diagnostic> {
        crate::construction::standard::office_palette(self.finishes).bind_office_finish(node, role)
    }
    fn bind_asset_plants(&self, parts: &mut [superspec_types::architecture::Node]) {
        use crate::construction::build::ThemeAdapter;
        let palette = crate::construction::standard::office_palette(self.finishes);
        for part in parts {
            if part.kind == "foliage"
                && part.text("src").is_none()
                && let Some(src) = part.text("role").and_then(|role| palette.plant(role))
            {
                part.attributes
                    .insert("src".into(), crate::construction::procedural::text(src));
            }
        }
    }
    fn supports_massing(&self, subtheme: Option<&str>) -> bool {
        matches!(Subtheme::for_name(subtheme), Subtheme::Office(_))
    }

    fn supports_subtheme(&self, name: &str) -> bool {
        Subtheme::named(name).is_some()
    }

    fn body_role(&self, subtheme: Option<&str>) -> &'static str {
        match Subtheme::for_name(subtheme) {
            Subtheme::Office(_) => "industrial-office-concrete",
            Subtheme::Service | Subtheme::Production => "industrial-service-concrete",
        }
    }

    fn entry_rank(
        &self,
        source: &superspec_types::architecture::Node,
        foot: &Footprint,
        subtheme: Option<&str>,
        height: f64,
        floors: usize,
    ) -> Option<usize> {
        let seed = source.number("seed", 0.) as u32;
        match Subtheme::for_name(subtheme) {
            Subtheme::Office(_) if !source.boolean("entrance", true) => None,
            Subtheme::Office(style) => super::office::entry_rank(
                foot,
                height,
                floors,
                seed,
                style.unwrap_or_else(|| Envelope::for_massing(foot, floors, seed)),
            ),
            _ => {
                let span = foot.front_edge().span;
                foot.approach
                    .fit([1.05, span - 1.05], 2.08, span * 0.5, 1.)
                    .map(|(rank, _)| rank)
            }
        }
    }

    fn dress(
        &self,
        building: &mut Building<'_, '_>,
        footprint: &Footprint,
        subtheme: Option<&str>,
        height: f64,
        floors: usize,
        plan: Option<&MassPlan>,
    ) -> Result<(), Diagnostic> {
        let style = Subtheme::for_name(subtheme);
        let seed = building.source.number("seed", 0.) as u32;
        match style {
            Subtheme::Service => service(building, footprint, self.palette, height, floors),
            Subtheme::Production => {
                super::production_hall::dress(building, footprint, height, floors)
            }
            Subtheme::Office(envelope) => {
                let envelope =
                    envelope.unwrap_or_else(|| Envelope::for_massing(footprint, floors, seed));
                if let Some(plan) = plan {
                    super::midrise::dress(building, footprint, plan, envelope, seed, self.palette)
                } else {
                    super::office::dress(
                        building,
                        footprint,
                        height,
                        floors,
                        self.palette,
                        envelope,
                        seed,
                    )
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
enum Subtheme {
    Office(Option<Envelope>),
    Production,
    Service,
}

impl Subtheme {
    fn named(name: &str) -> Option<Self> {
        match name {
            "office" => Some(Self::Office(None)),
            "office-glass" => Some(Self::Office(Some(Envelope::Glass))),
            "office-metal" => Some(Self::Office(Some(Envelope::Metal))),
            "office-ribbon" => Some(Self::Office(Some(Envelope::Ribbon))),
            "production-hall" => Some(Self::Production),
            "service" => Some(Self::Service),
            _ => None,
        }
    }

    fn for_name(name: Option<&str>) -> Self {
        name.and_then(Self::named).unwrap_or(Self::Office(None))
    }
}
fn service_treatment(bay: &Bay<'_>, tier: usize, pitch: f64, seed: u32) -> Treatment {
    let phase = variation(seed, bay, tier);
    if tier == 0 && bay.primary && bay.width >= 1.60 && pitch >= 3.1 {
        Treatment::Loading {
            brown: bay.middle || phase % 3 == 0,
        }
    } else if bay.primary || phase % 3 == 0 {
        Treatment::Panel(if bay.end {
            "weathered-brown"
        } else {
            "light-gray"
        })
    } else {
        Treatment::Plain
    }
}
enum Treatment {
    Plain,
    Panel(&'static str),

    Loading { brown: bool },
}

struct Bay<'a> {
    edge: &'a Edge,
    index: usize,
    start: f64,
    width: f64,
    depth: f64,
    primary: bool,
    middle: bool,
    end: bool,
}

impl Bay<'_> {
    fn at(&self, x: f64, y: f64, z: f64) -> V3 {
        self.edge.at(self.start + x, y, z)
    }
}

fn variation(seed: u32, bay: &Bay<'_>, tier: usize) -> u32 {
    let key = seed
        ^ (bay.edge.ring as u32).wrapping_mul(0x9e3779b9)
        ^ (bay.edge.index as u32).wrapping_mul(0x85ebca6b)
        ^ (tier as u32).wrapping_mul(0xc2b2ae35)
        ^ (bay.index as u32).wrapping_mul(0x27d4eb2f);
    let mixed = (key ^ (key >> 16)).wrapping_mul(0x7feb352d);
    let mixed = (mixed ^ (mixed >> 15)).wrapping_mul(0x846ca68b);
    mixed ^ (mixed >> 16)
}

fn service(
    building: &mut Building<'_, '_>,
    footprint: &Footprint,
    palette: &str,
    height: f64,
    floors: usize,
) -> Result<(), Diagnostic> {
    let pitch = height / floors as f64;
    if pitch < PANEL_MINIMUM + 0.30 {
        return Ok(());
    }
    let seed = building.source.number("seed", 0.) as u32;
    let mut planning_slots = MAX_EXPANDED_ELEMENTS;
    for edge in &footprint.edges {
        let span = edge.span - 2. * CORNER_MARGIN;
        if span < PANEL_MINIMUM {
            continue;
        }
        let count = (span / BAY_PITCH).round().max(1.) as usize;
        let step = span / count as f64;
        let gap = (step * 0.06).min(0.08);
        let width = step - gap;
        if width < PANEL_MINIMUM {
            continue;
        }
        planning_slots = count
            .checked_mul(floors)
            .and_then(|slots| planning_slots.checked_sub(slots))
            .ok_or_else(|| {
                building.source.fail(
                    "AML_COMPLEXITY",
                    "Facade bay planning exceeds the element expansion budget.",
                )
            })?;
        let primary = edge.ring == 0 && edge.index == footprint.front;
        let yaw = edge.yaw();
        let obstacles = edge.outward_segments(&footprint.edges);
        for index in 0..count {
            let start = CORNER_MARGIN + index as f64 * step + gap * 0.5;
            let depth = Edge::clear_depth(start, start + width, &obstacles);
            if depth < PANEL_CLEARANCE {
                continue;
            }
            let bay = Bay {
                edge,
                index,
                start,
                width,
                depth,
                primary,
                middle: index == (count - 1) / 2,
                end: index == 0 || index + 1 == count,
            };
            for tier in 0..floors {
                let center = start + width * 0.5;
                let role = if tier == 0
                    && primary
                    && footprint
                        .approach
                        .fit([center, center], width, center, step)
                        .is_none()
                {
                    Treatment::Panel("light-gray")
                } else {
                    service_treatment(&bay, tier, pitch, seed)
                };
                if matches!(role, Treatment::Plain) {
                    continue;
                }
                let id = format!("facade/{}/{}/{tier}/{index}", edge.ring, edge.index);
                place(
                    building,
                    &bay,
                    &id,
                    yaw,
                    tier as f64 * pitch,
                    pitch,
                    palette,
                    role,
                )?;
            }
        }
    }
    Ok(())
}

fn place(
    building: &mut Building<'_, '_>,
    bay: &Bay<'_>,
    id: &str,
    yaw: f64,
    base: f64,
    pitch: f64,
    palette: &str,
    role: Treatment,
) -> Result<(), Diagnostic> {
    let front = [0., 0., yaw];
    match role {
        Treatment::Plain => Ok(()),
        Treatment::Panel(finish) => building.item(
            &format!("{id}/cladding"), PANEL, bay.at(0., 0., base + 0.15), front,
            json!({"width": bay.width, "height": (pitch - 0.30).min(6.), "finish": finish, "orientation": "vertical", "palette": palette}),
        ),
        Treatment::Loading { brown } => {
            let frame_height = (pitch - 0.65).clamp(2.45, 5.80);
            building.item(
                &format!("{id}/shutter"), PANEL, bay.at(0.12, 0., base + 0.08), front,
                json!({"width": bay.width - 0.24, "height": frame_height - 0.17,
                    "finish": if brown { "weathered-brown" } else { "charcoal" },
                    "orientation": "horizontal", "palette": palette}),
            )?;
            if bay.depth >= PORTAL_CLEARANCE {
                for (role, x) in [("left", 0.10), ("right", bay.width - 0.10)] {
                    building.item(
                        &format!("{id}/steel-{role}"), STEEL, bay.at(x, 0.132, base + 0.06), front,
                        json!({"length": frame_height, "palette": palette}),
                    )?;
                }
                building.item(
                    &format!("{id}/steel-header"), STEEL, bay.at(0.06, 0.132, base + frame_height), [0., 90., yaw],
                    json!({"length": bay.width - 0.12, "palette": palette}),
                )?;
            }
            if bay.depth >= PIPE_CLEARANCE {
                for (role, lift, radius) in [("main", 0.23, 0.065), ("return", 0.44, 0.042)] {
                    building.item(
                        &format!("{id}/pipe-{role}"), PIPE, bay.at(0.02, 0.24, base + frame_height + lift), [0., 90., yaw],
                        json!({"length": bay.width - 0.04, "radius": radius, "roughness": 0.55}),
                    )?;
                }
            }
            Ok(())
        }
    }
}
