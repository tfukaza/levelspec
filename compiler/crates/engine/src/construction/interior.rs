//! Resolve authored ground-floor room intent before the shared physical compiler.
mod meeting_signs;
mod reflections;
#[cfg(test)]
mod tests;
mod topology;

use super::{
    framed_shell::GroundEnvelope,
    graphic_pop,
    procedural::{generated, text, vector},
};
use serde_json::json;
use std::{collections::BTreeSet, ops::Range};
use superspec_aml::architecture::{Node, Value};
use superspec_geometry::{clipping, math::area};
use superspec_types::{diagnostic::Diagnostic, lighting::Light};
use topology::{Room, Run, lattice, metres, ring};

const PARTITION: f64 = 0.15;
const EXTERIOR_SLOTS: [&str; 3] = [
    "storefront-entry",
    "storefront-west-sidelight",
    "storefront-east-sidelight",
];

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Theme {
    GraphicPop,
    SculptedWhite,
    BlueGlass,
}

pub(super) struct FitZone<'a> {
    pub source: &'a Node,
    pub outline: Vec<[f64; 2]>,
    pub walls: Vec<[[f64; 2]; 2]>,
    pub keep_clear: Vec<[[f64; 2]; 2]>,
    pub windows: Vec<[[f64; 2]; 2]>,
    pub floor: f64,
    pub ceiling: f64,
    pub commons: bool,
    pub klali_showcase: bool,
}

pub(super) struct InteriorOutput {
    building_id: String,
    nodes: Vec<Node>,
    declarations: Vec<Node>,
    pub collidable: bool,
}

impl InteriorOutput {
    fn id(&self, source: &Node, name: &str) -> String {
        if source.id.is_empty() {
            format!("{}/interior/{name}", self.building_id)
        } else {
            format!("{}/interior/{}/{name}", self.building_id, source.id)
        }
    }

    pub fn add(
        &mut self,
        source: &Node,
        kind: &str,
        name: &str,
        attributes: impl IntoIterator<Item = (&'static str, Value)>,
    ) -> String {
        let id = self.id(source, name);
        let node = generated(source, kind, id.clone(), attributes);
        if matches!(kind, "path" | "profile" | "material") {
            self.declarations.push(node);
        } else {
            self.nodes.push(node);
        }
        id
    }

    pub fn member_lod(
        &mut self,
        source: &Node,
        name: &str,
        members: &[String],
        distance: f64,
        level: u8,
    ) {
        self.declarations.push(super::visual_lod::member_lod(
            source,
            &self.building_id,
            self.id(source, name),
            members,
            distance,
            level,
        ));
    }

    pub fn light(&mut self, source: &Node, name: &str, mut light: Light) -> Result<(), Diagnostic> {
        let position = light
            .position
            .take()
            .ok_or_else(|| room_error(source, "A fitted light requires a local position."))?;
        let record = serde_json::to_string(&light).map_err(|error| {
            room_error(source, format!("Cannot record the fitted light. {error}"))
        })?;
        self.add(
            source,
            "group",
            name,
            [
                ("position", vector(position)),
                ("building-fixture", text(&record)),
            ],
        );
        Ok(())
    }

    fn profile(&mut self, source: &Node, name: &str, points: Vec<[f64; 3]>) -> String {
        self.add(source, "profile", name, [("points", Value::Points(points))])
    }

    pub fn add_profile_hole(&mut self, source: &Node, profile: &str, points: Vec<[f64; 3]>) {
        let profile = self
            .declarations
            .iter_mut()
            .rev()
            .find(|node| node.id == profile && node.kind == "profile")
            .expect("add the generated profile before adding its holes");
        profile.children.push(generated(
            source,
            "hole",
            String::new(),
            [("points", Value::Points(points))],
        ));
    }
}

pub(super) fn room_error(source: &Node, message: impl Into<String>) -> Diagnostic {
    source.fail("AML_INTERIOR", message)
}

fn number(value: f64) -> Value {
    Value::Number(value)
}

fn boolean(value: bool) -> Value {
    Value::Boolean(value)
}

fn metres_1(value: i32) -> f64 {
    f64::from(value) / 1000.
}

fn mm(value: f64) -> i32 {
    lattice([value, 0.])[0]
}

struct Opening<'a> {
    source: &'a Node,
    run: usize,
    room: usize,
    center: f64,
    width: f64,
    height: f64,
    sill: f64,
    door: bool,
    exterior: bool,
}

impl Opening<'_> {
    fn ends(&self) -> [f64; 2] {
        [self.center - self.width / 2., self.center + self.width / 2.]
    }

    fn reserved_span(&self) -> Range<i32> {
        let [low, high] = self.ends();
        (mm(low) - 25)..(mm(high) + 25)
    }
}

fn openings<'a>(
    interior: &'a Node,
    rooms: &[Room<'_>],
    runs: &[Run],
    joined: &[bool],
    envelope: &GroundEnvelope,
) -> Result<Vec<Opening<'a>>, Diagnostic> {
    let min = lattice(envelope.min);
    let mut slots = BTreeSet::new();
    let mut declarations: Vec<_> = interior
        .children
        .iter()
        .filter(|source| matches!(source.kind.as_str(), "door" | "window"))
        .collect();
    declarations.sort_by(|a, b| a.id.cmp(&b.id));
    let mut openings: Vec<Opening> = Vec::new();
    for source in declarations {
        let door = source.kind == "door";
        let (run, room, center, width, height, sill, exterior) = if let Some(key) =
            source.text("slot")
        {
            let slot = envelope
                .slot(key)
                .filter(|slot| slot.is_door == door)
                .ok_or_else(|| {
                    room_error(
                        source,
                        format!("Unsupported façade slot {key} for {}.", source.kind),
                    )
                })?;
            if !slots.insert(key) {
                return Err(room_error(
                    source,
                    format!("Façade slot {key} has already been assigned."),
                ));
            }
            let field = if source.text("from") == Some("exterior") {
                "to"
            } else {
                "from"
            };
            let room = topology::room_index(rooms, source, field)?;
            if rooms[room].commons {
                return Err(room_error(
                    source,
                    "Storefront slots must open onto a lobby.",
                ));
            }
            let run = runs
                .iter()
                .position(|run| {
                    run.runs_along_street(min)
                        && run.sides[0] == Some(room)
                        && run.span.start <= mm(slot.range[0])
                        && run.span.end >= mm(slot.range[1])
                })
                .ok_or_else(|| {
                    room_error(
                        source,
                        "The lobby boundary must contain the full façade slot.",
                    )
                })?;
            (
                run,
                room,
                (slot.range[0] + slot.range[1]) / 2.,
                slot.range[1] - slot.range[0],
                slot.head - slot.sill,
                slot.sill - envelope.floor,
                true,
            )
        } else {
            let from = topology::room_index(rooms, source, "from")?;
            let to = topology::room_index(rooms, source, "to")?;
            let at = source.vector("at", [f64::NAN; 2]);
            let position = lattice(at);
            let run = runs.iter().enumerate().position(|(index, run)| {
                from != to && !joined[index] && run.matches(from, to)
                    && position[1 - run.axis] == run.line
                    && (run.span.start < position[run.axis] && position[run.axis] < run.span.end)
            }).ok_or_else(|| room_error(source, "The opening center must lie on an unjoined shared wall of the named rooms."))?;
            let width = source.number("width", 0.);
            let height = source.number("height", 0.);
            let sill = source.number("sill", 0.);
            let fits_item = if door {
                (0.76..=2.25).contains(&width) && (1.95..=2.9).contains(&height)
            } else {
                (0.4..=4.).contains(&width) && (0.4..=3.).contains(&height) && sill > 0.
            };
            let center = at[runs[run].axis];
            let wall = &runs[run].span;
            let ceiling = rooms[from].ceiling.min(rooms[to].ceiling);
            if !fits_item
                || center - width / 2. < metres_1(wall.start) + PARTITION
                || center + width / 2. > metres_1(wall.end) - PARTITION
                || envelope.floor + sill + height > ceiling - 0.08
            {
                return Err(room_error(
                    source,
                    "The opening must fit the kit and leave wall at both jambs and above the head.",
                ));
            }
            (run, from, center, width, height, sill, false)
        };
        let opening = Opening {
            source,
            run,
            room,
            center,
            width,
            height,
            sill,
            door,
            exterior,
        };
        if !exterior
            && openings
                .iter()
                .filter(|other| other.run == run)
                .any(|other| {
                    let a = opening.reserved_span();
                    let b = other.reserved_span();
                    a.start < b.end && b.start < a.end
                })
        {
            return Err(room_error(
                source,
                "Openings on the same wall need separate jamb clearances.",
            ));
        }
        openings.push(opening);
    }
    if !slots.contains("storefront-entry") {
        return Err(room_error(
            interior,
            "Bind the ground-floor lobby door to storefront-entry.",
        ));
    }
    Ok(openings)
}

struct Finishes {
    wall: String,
    ruby: String,
    floor: String,
    metal: String,
    glazing: String,
}

impl Finishes {
    fn install(source: &Node, output: &mut InteriorOutput, theme: Theme) -> Self {
        const CHALK: &str = "@standard/tokyo-y2k/sculpted-white/chalk-plaster.material.ts";
        let (wall_tint, wall_recipe, wall_parameters, wall_roughness) = match theme {
            Theme::BlueGlass => (
                "#e6edf0",
                "@standard/tokyo-y2k/blue-glass/enamel.material.ts",
                "{}",
                Some(0.66),
            ),
            Theme::SculptedWhite => (
                "#edf3f8",
                CHALK,
                r#"{"tint":[0.847,0.896,0.939],"roughness":0.73}"#,
                None,
            ),
            Theme::GraphicPop => ("#ebe8df", CHALK, "{}", None),
        };
        let wall = output.add(
            source,
            "material",
            // Keep the existing material ID available to authored references.
            "ivory-plaster",
            [
                ("color", text(wall_tint)),
                ("recipe", text(wall_recipe)),
                ("recipe-mapping", text("metric")),
                ("recipe-parameters", text(wall_parameters)),
            ]
            .into_iter()
            .chain(wall_roughness.map(|roughness| ("roughness", number(roughness)))),
        );
        let ruby = output.add(
            source,
            "material",
            "ruby-lacquer",
            [
                ("color", text("#922137")),
                (
                    "recipe",
                    text("@standard/tokyo-y2k/graphic-pop/lacquer.material.ts"),
                ),
                ("recipe-mapping", text("metric")),
                (
                    "recipe-parameters",
                    text(r#"{"tint":[0.286,0.018,0.039],"roughness":0.32}"#),
                ),
            ],
        );
        const RESIN: &str = "@standard/tokyo-y2k/polished-resin-floor.material.ts";
        let (floor_name, floor_color, floor_recipe, floor_parameters) = match theme {
            Theme::BlueGlass => (
                "honed-mineral-floor",
                "#bac5ca",
                "@standard/tokyo-y2k/blue-glass/mineral-tile.material.ts",
                r#"{"tint":[0.49102,0.55834,0.59062]}"#,
            ),
            Theme::SculptedWhite => (
                "polished-white-resin",
                "#dce5ec",
                RESIN,
                r#"{"tint":[0.716,0.784,0.839],"roughness":0.085,"probeBrightness":2.1,"probeFilterStrength":0.33,"relief":0.00009}"#,
            ),
            Theme::GraphicPop => (
                "polished-white-resin",
                "#e7e5e0",
                RESIN,
                r#"{"tint":[0.799,0.784,0.745],"roughness":0.085,"probeBrightness":2.1,"probeFilterStrength":0.33,"relief":0.00009}"#,
            ),
        };
        let floor = output.add(
            source,
            "material",
            floor_name,
            [
                ("color", text(floor_color)),
                ("recipe", text(floor_recipe)),
                ("recipe-mapping", text("metric")),
                ("recipe-parameters", text(floor_parameters)),
            ],
        );
        let metal = output.add(
            source,
            "material",
            "anodized-window-metal",
            [
                ("color", text("#abb8bd")),
                ("roughness", number(0.32)),
                ("metalness", number(0.66)),
            ],
        );
        let glazing = output.add(
            source,
            "material",
            "clear-window-glass",
            [
                ("color", text("#d8e7e9")),
                ("roughness", number(0.14)),
                ("opacity", number(0.21)),
                (
                    "recipe",
                    text("@standard/tokyo-y2k/blue-glass/vision-glass.material.ts"),
                ),
                ("recipe-mapping", text("metric")),
                (
                    "recipe-parameters",
                    text(r#"{"tint":[0.686,0.799,0.815],"clarity":0.79}"#),
                ),
            ],
        );
        Self {
            wall,
            ruby,
            floor,
            metal,
            glazing,
        }
    }
}

pub(super) fn expand(
    source: &Node,
    assembly: &mut Node,
    envelope: &GroundEnvelope,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<Vec<Node>, Diagnostic> {
    let Some(interior) = source
        .children
        .iter()
        .find(|child| child.kind == "interior")
    else {
        return Ok(Vec::new());
    };
    let min = lattice(envelope.min);
    let max = lattice(envelope.max);
    let rooms = topology::rooms(interior, min, max, envelope.floor, envelope.ceiling_limit)?;
    let runs = topology::runs(&rooms);
    let (zones, joined) = topology::joined_rooms(interior, &rooms, &runs)?;
    let openings = openings(interior, &rooms, &runs, &joined, envelope)?;
    let mut output = InteriorOutput {
        building_id: source.id.clone(),
        nodes: Vec::new(),
        declarations: Vec::new(),
        collidable: source.boolean("collidable", true),
    };
    let theme = match interior.text("theme") {
        Some("graphic-pop") => Theme::GraphicPop,
        Some("sculpted-white") => Theme::SculptedWhite,
        Some("blue-glass") => Theme::BlueGlass,
        _ => return Err(room_error(interior, "Unknown interior theme.")),
    };
    let finishes = Finishes::install(interior, &mut output, theme);
    let plan = Plan {
        source,
        interior,
        envelope,
        rooms,
        runs,
        zones,
        joined,
        openings,
        finishes,
        theme,
        assets,
    };
    plan.build(&mut output)?;
    assembly.children.extend(output.nodes);
    Ok(output.declarations)
}

struct Plan<'a> {
    source: &'a Node,
    interior: &'a Node,
    envelope: &'a GroundEnvelope,
    rooms: Vec<Room<'a>>,
    runs: Vec<Run>,
    zones: Vec<usize>,
    joined: Vec<bool>,
    openings: Vec<Opening<'a>>,
    finishes: Finishes,
    theme: Theme,
    assets: &'a superspec_types::asset::Reader<'a>,
}

impl Plan<'_> {
    fn build(&self, output: &mut InteriorOutput) -> Result<(), Diagnostic> {
        let (numbers, signs) = if self.theme == Theme::BlueGlass {
            let numbers = meeting_signs::room_numbers(self);
            let signs = meeting_signs::layout(self, &numbers);
            (numbers, signs)
        } else {
            Default::default()
        };
        self.floor(output)?;
        for (index, run) in self.runs.iter().enumerate() {
            if self.joined[index] {
                continue;
            }
            self.wall(index, run, output);
        }
        for sign in &signs {
            sign.emit(output);
        }
        for (index, zone) in self.zones.iter().enumerate() {
            if index == *zone {
                self.fit_zone(index, &signs, numbers.get(&index).copied(), output)?;
            }
        }
        Ok(())
    }

    fn floor(&self, output: &mut InteriorOutput) -> Result<(), Diagnostic> {
        let entry = self
            .envelope
            .slot(EXTERIOR_SLOTS[0])
            .expect("Framed Window entry");
        let [west, east] = entry.range;
        let south = self.envelope.entrance_floor_min_y;
        let north = self.envelope.min[1] + 0.001;
        let mut rings: Vec<_> = self.rooms.iter().map(|room| ring(&room.outline)).collect();
        rings.push(vec![
            [west, south, 0.],
            [east, south, 0.],
            [east, north, 0.],
            [west, north, 0.],
        ]);
        for (index, region) in clipping::union_solid_rings(rings).into_iter().enumerate() {
            let profile =
                self.profile_with_holes(output, &format!("floor-plan-{index}"), region)?;
            output.add(
                self.interior,
                "slab",
                &format!("floor-{index}"),
                [
                    ("profile", text(&profile)),
                    ("elevation", number(self.envelope.floor)),
                    ("thickness", number(0.12)),
                    ("material", text(&self.finishes.floor)),
                    ("collidable", boolean(output.collidable)),
                    ("playable", boolean(output.collidable)),
                ],
            );
        }
        Ok(())
    }

    fn profile_with_holes(
        &self,
        output: &mut InteriorOutput,
        name: &str,
        mut region: Vec<Vec<[f64; 3]>>,
    ) -> Result<String, Diagnostic> {
        let outline = region.remove(0);
        superspec_geometry::triangulate(
            std::iter::once(outline.clone())
                .chain(region.iter().cloned())
                .collect(),
            &[],
            &[],
        )
        .map_err(|message| room_error(self.interior, message))?;
        let id = output.profile(self.interior, name, outline);
        for hole in region {
            output.add_profile_hole(self.interior, &id, hole);
        }
        Ok(id)
    }

    fn wall(&self, index: usize, run: &Run, output: &mut InteriorOutput) {
        let room = run
            .sides
            .into_iter()
            .flatten()
            .next()
            .expect("occupied boundary");
        let source = self.rooms[room].source;
        let name = run.key();
        let base = self.envelope.floor;
        let top = run
            .sides
            .into_iter()
            .flatten()
            .map(|i| self.rooms[i].ceiling)
            .fold(base, f64::max)
            + 0.24;
        let min = lattice(self.envelope.min);
        let max = lattice(self.envelope.max);
        if run.runs_along_street(min) {
            // The façade's native extrusion owns thickness and the existing storefront aperture.
            let origin_x = super::floorplan::LEFT;
            let origin_z = super::floorplan::GROUND_BASE;
            let lo = metres_1(run.span.start) - origin_x;
            let hi = metres_1(run.span.end) - origin_x;
            let bottom = base - origin_z;
            let head = top - origin_z;
            let section = output.profile(
                source,
                &format!("{name}-inside-region"),
                vec![
                    [lo, bottom, 0.],
                    [hi, bottom, 0.],
                    [hi, head, 0.],
                    [lo, head, 0.],
                ],
            );
            output.add(
                source,
                "face-material",
                &format!("{name}-inside"),
                [
                    ("host", text(&format!("{}/front-wall", self.source.id))),
                    ("face", text("back")),
                    ("profile", text(&section)),
                    ("projection", text("xz")),
                    ("material", text(self.finish(room))),
                ],
            );
            return;
        }
        let make_path = |output: &mut InteriorOutput| {
            output.add(
                source,
                "path",
                &format!("{name}-axis"),
                [(
                    "points",
                    Value::Points(ring(&[run.point(run.span.start), run.point(run.span.end)])),
                )],
            )
        };
        if run.is_envelope(min, max) {
            // Opaque cladding on the existing envelope. It adds no second structural wall.
            let path = make_path(output);
            let room_is_positive = run.side(room) == 0;
            output.add(
                source,
                "wall",
                &format!("{name}-lining"),
                [
                    ("path", text(&path)),
                    ("position", vector([0., 0., base])),
                    (
                        "alignment",
                        text(if room_is_positive == (run.axis == 0) {
                            "left"
                        } else {
                            "right"
                        }),
                    ),
                    ("height", number(top - base)),
                    ("thickness", number(0.008)),
                    ("material", text(self.finish(room))),
                    ("collidable", boolean(false)),
                ],
            );
            return;
        }
        let path = make_path(output);
        let host = output.add(
            source,
            "wall",
            &name,
            [
                ("path", text(&path)),
                ("position", vector([0., 0., base])),
                ("height", number(top - base)),
                ("thickness", number(PARTITION)),
                ("material", text(&self.finishes.wall)),
                ("collidable", boolean(output.collidable)),
            ],
        );
        for (side, room) in run.sides.into_iter().enumerate() {
            let Some(room) = room else { continue };
            // AML face selector directions are in the host's frame, which uses the
            // building axes here. The wall path gives the independent opening axis.
            let face = [["back", "front"], ["right", "left"]][run.axis][side];
            let finish = self.finish(room);
            if finish != self.finishes.wall {
                output.add(
                    self.rooms[room].source,
                    "face-material",
                    &format!("{name}-{face}"),
                    [
                        ("host", text(&host)),
                        ("face", text(face)),
                        ("material", text(finish)),
                    ],
                );
            }
        }
        for opening in self
            .openings
            .iter()
            .filter(|opening| opening.run == index && !opening.exterior)
        {
            self.fit_opening(run, opening, &host, output);
        }
    }

    fn finish(&self, room: usize) -> &str {
        if self.theme == Theme::GraphicPop && self.rooms[room].commons {
            &self.finishes.ruby
        } else {
            &self.finishes.wall
        }
    }

    fn fit_opening(
        &self,
        run: &Run,
        opening: &Opening<'_>,
        host: &str,
        output: &mut InteriorOutput,
    ) {
        let source = opening.source;
        let width = opening.width;
        let head = opening.sill + opening.height;
        // A threshold-free notch crosses the base of the wall. The walking
        // surface then belongs to the floor alone, even at the exact sill plane.
        let cut_base = if opening.door { -0.01 } else { opening.sill };
        let aperture = output.add(
            source,
            "opening",
            "rough-opening",
            [
                ("host", text(host)),
                ("shape", text("rectangle")),
                ("mode", text(if opening.door { "notch" } else { "through" })),
                (
                    "center",
                    Value::Vector(vec![
                        opening.center - metres_1(run.span.start),
                        (cut_base + head) / 2.,
                    ]),
                ),
                ("width", number(width)),
                ("height", number(head - cut_base)),
            ],
        );
        if opening.door {
            self.interior_door(run, opening, output);
        } else {
            const BORDER: f64 = 0.045;
            const GLASS_SEAT: f64 = BORDER - 0.001;
            const GLASS_DEPTH: f64 = 0.016;
            output.add(
                source,
                "frame",
                "window-frame",
                [
                    ("opening", text(&aperture)),
                    ("border", number(BORDER)),
                    ("depth", number(0.10)),
                    ("offset", number(-0.05)),
                    ("material", text(&self.finishes.metal)),
                    ("collidable", boolean(output.collidable)),
                ],
            );
            // The pane seats 1 mm inside the rebate. Its faces never coincide
            // with the rough opening's outer frame or the enclosing wall.
            let start = opening.ends()[0] + GLASS_SEAT;
            let wall = metres_1(run.line);
            let [x, y] = if run.axis == 0 {
                [start, wall - GLASS_DEPTH / 2.]
            } else {
                [wall + GLASS_DEPTH / 2., start]
            };
            output.add(
                source,
                "box",
                "window-glass",
                [
                    (
                        "position",
                        vector([x, y, self.envelope.floor + opening.sill + GLASS_SEAT]),
                    ),
                    ("rotation", vector([0., 0., 90. * run.axis as f64])),
                    ("width", number(width - 2. * GLASS_SEAT)),
                    ("depth", number(GLASS_DEPTH)),
                    ("height", number(opening.height - 2. * GLASS_SEAT)),
                    ("material", text(&self.finishes.glazing)),
                    ("collidable", boolean(output.collidable)),
                ],
            );
        }
    }

    fn interior_door(&self, run: &Run, opening: &Opening<'_>, output: &mut InteriorOutput) {
        let source = opening.source;
        let open = source.boolean("open", false);
        let [low, high] = opening.ends();
        let reverse = (run.side(opening.room) == 0) == (run.axis == 0);
        let along = if reverse { high } else { low };
        let direction = if reverse { -1. } else { 1. };
        let angle = 90. * run.axis as f64 + if reverse { 180. } else { 0. };
        let mut forward = [0.; 2];
        forward[run.axis] = direction;
        let left = [-forward[1], forward[0]];
        let wall = metres_1(run.line);
        let at = |x: f64, y: f64, z: f64| {
            let mut point = [wall; 2];
            point[run.axis] = along;
            [
                point[0] + forward[0] * x + left[0] * (y - PARTITION / 2.),
                point[1] + forward[1] * x + left[1] * (y - PARTITION / 2.),
                self.envelope.floor + z,
            ]
        };
        let mut parameters = json!({
            "width": opening.width, "height": opening.height, "depth": PARTITION, "open": open,
        });
        let name = match self.theme {
            Theme::GraphicPop => "graphic-pop-door",
            Theme::SculptedWhite => {
                parameters["accentTint"] = json!("#cbdbe8");
                "sculpted-white-door"
            }
            Theme::BlueGlass => {
                parameters["accentTint"] = json!("#456787");
                "blue-glass-door"
            }
        };
        output.add(
            source,
            "visual-item",
            name,
            [
                (
                    "src",
                    text("@standard/tokyo-y2k/graphic-pop/door.geometry.json"),
                ),
                ("position", vector(at(0., 0., 0.))),
                ("rotation", vector([0., 0., angle])),
                ("parameters", text(&parameters.to_string())),
                ("baked-lighting", text("probes")),
            ],
        );
        if !output.collidable {
            return;
        }
        let blocker = |output: &mut InteriorOutput, name, x, y, width, depth, height| {
            output.add(
                source,
                "box",
                name,
                [
                    ("position", vector(at(x, y, 0.))),
                    ("rotation", vector([0., 0., angle])),
                    ("width", number(width)),
                    ("depth", number(depth)),
                    ("height", number(height)),
                    ("visible", boolean(false)),
                ],
            );
        };
        if open {
            let leaf_width = opening.width - 0.09;
            blocker(
                output,
                "open-leaf-collision",
                0.045,
                0.0535 - leaf_width,
                0.043,
                leaf_width,
                opening.height - 0.064,
            );
            blocker(
                output,
                "hinge-jamb-collision",
                0.,
                0.,
                0.039,
                PARTITION,
                opening.height,
            );
            blocker(
                output,
                "strike-jamb-collision",
                opening.width - 0.039,
                0.,
                0.039,
                PARTITION,
                opening.height,
            );
        } else {
            blocker(
                output,
                "closed-leaf-collision",
                0.,
                0.0535,
                opening.width,
                0.043,
                opening.height,
            );
        }
    }

    fn fit_zone(
        &self,
        zone: usize,
        signs: &[meeting_signs::Sign<'_>],
        meeting_number: Option<usize>,
        output: &mut InteriorOutput,
    ) -> Result<(), Diagnostic> {
        let members: Vec<_> = self
            .rooms
            .iter()
            .enumerate()
            .filter(|(index, _)| self.zones[*index] == zone)
            .map(|(_, room)| room)
            .collect();
        let mut regions =
            clipping::union_solid_rings(members.iter().map(|room| ring(&room.outline)).collect());
        let room = &self.rooms[zone];
        if regions.len() != 1 || regions[0].len() != 1 {
            return Err(room_error(
                room.source,
                "A joined interior zone must form one room outline with no unfilled islands.",
            ));
        }
        let mut outline = regions.remove(0).remove(0);
        if area(&outline) < 0. {
            outline.reverse();
        }
        let outline_mm: Vec<_> = outline.iter().map(|&[x, y, _]| lattice([x, y])).collect();
        let commons = members.iter().any(|room| room.commons);
        reflections::fit(
            output,
            room.source,
            &outline_mm,
            self.envelope.floor,
            room.ceiling,
            self.envelope.reflection_frontage(),
            i32::from(commons && self.theme == Theme::BlueGlass),
        )?;
        let ceiling = output.profile(room.source, "ceiling-collision-plan", outline.clone());
        output.add(
            room.source,
            "slab",
            "ceiling-collision",
            [
                ("profile", text(&ceiling)),
                ("elevation", number(room.ceiling + 0.24)),
                ("thickness", number(0.045)),
                ("visible", boolean(false)),
                ("playable", boolean(false)),
                ("collidable", boolean(output.collidable)),
            ],
        );
        let mut fit = FitZone {
            source: room.source,
            outline: outline_mm.into_iter().map(metres).collect(),
            walls: Vec::new(),
            keep_clear: Vec::new(),
            windows: Vec::new(),
            floor: self.envelope.floor,
            ceiling: room.ceiling,
            commons,
            klali_showcase: self.interior.text("casework-display") == Some("klali"),
        };
        for (index, run) in self.runs.iter().enumerate() {
            if self.joined[index] {
                continue;
            }
            let Some(member) = run
                .sides
                .into_iter()
                .flatten()
                .find(|room| self.zones[*room] == zone)
            else {
                continue;
            };
            self.fit_wall(index, run, member, signs, &mut fit);
        }
        graphic_pop::fit(&fit, output, self.theme, meeting_number, self.assets)
    }

    fn fit_wall(
        &self,
        index: usize,
        run: &Run,
        room: usize,
        signs: &[meeting_signs::Sign<'_>],
        fit: &mut FitZone<'_>,
    ) {
        let min = lattice(self.envelope.min);
        let max = lattice(self.envelope.max);
        let normal_sign = if run.side(room) == 0 { 1. } else { -1. };
        let normal = 1 - run.axis;
        let face_offset = if run.is_envelope(min, max) {
            if run.runs_along_street(min) {
                0.
            } else {
                0.008
            }
        } else {
            PARTITION / 2.
        };
        let mut reservations: Vec<_> = self
            .openings
            .iter()
            .filter(|opening| opening.run == index)
            .map(Opening::reserved_span)
            .collect();
        if fit.commons {
            reservations.extend(
                signs
                    .iter()
                    .filter_map(|sign| sign.reserved_span(index, run.side(room))),
            );
        }
        if run.runs_along_street(min) {
            // All fixed glazing stays in the stock storefront even when it is not
            // named as an editable opening in the room plan.
            reservations.extend(
                EXTERIOR_SLOTS
                    .iter()
                    .filter_map(|key| self.envelope.slot(key))
                    .map(|slot| (mm(slot.range[0]) - 25)..(mm(slot.range[1]) + 25)),
            );
        }
        reservations.sort_by_key(|span| span.start);
        let mut cursor = run.span.start;
        for span in reservations {
            self.dressable_span(
                run,
                cursor..span.start.min(run.span.end),
                normal_sign,
                face_offset,
                fit,
            );
            cursor = cursor.max(span.end);
        }
        self.dressable_span(run, cursor..run.span.end, normal_sign, face_offset, fit);
        if self.theme == Theme::BlueGlass {
            for window in self
                .openings
                .iter()
                .filter(|opening| opening.run == index && !opening.door)
            {
                let [low, high] = window.ends();
                fit.windows.push(Self::finished_span(
                    run,
                    mm(low),
                    mm(high),
                    normal_sign,
                    face_offset,
                ));
            }
        }
        for door in self
            .openings
            .iter()
            .filter(|opening| opening.run == index && opening.door)
        {
            let [left, right] = door.ends();
            let face = metres_1(run.line) + normal_sign * face_offset;
            let approach = face + normal_sign * (door.width + 0.18).max(1.20);
            let mut first = [face.min(approach); 2];
            let mut second = [face.max(approach); 2];
            first[run.axis] = left - 0.20;
            second[run.axis] = right + 0.20;
            debug_assert!(first[normal] < second[normal]);
            fit.keep_clear.push([first, second]);
        }
    }

    fn dressable_span(
        &self,
        run: &Run,
        span: Range<i32>,
        normal_sign: f64,
        offset: f64,
        fit: &mut FitZone<'_>,
    ) {
        if span.start >= span.end {
            return;
        }
        fit.walls.push(Self::finished_span(
            run,
            span.start,
            span.end,
            normal_sign,
            offset,
        ));
    }

    fn finished_span(
        run: &Run,
        start: i32,
        end: i32,
        normal_sign: f64,
        offset: f64,
    ) -> [[f64; 2]; 2] {
        let mut ends = [metres(run.point(start)), metres(run.point(end))];
        for point in &mut ends {
            point[1 - run.axis] += normal_sign * offset;
        }
        if (run.axis == 0) != (normal_sign > 0.) {
            ends.reverse();
        }
        ends
    }
}
