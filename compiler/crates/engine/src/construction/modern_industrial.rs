//! Modern Industrial generation and its earlier rectangular kits.
use super::procedural::{generated, text, vector};
use std::collections::BTreeSet;
use superspec_aml::architecture::Document;
use superspec_types::{
    architecture::{Node, V3, Value},
    diagnostic::Diagnostic,
};

mod elevation;
mod facade;
mod midrise;
mod office;
mod office_interior;
mod production_hall;
pub(super) use facade::Industrial;

const CONCRETE: &str = "industrial-kit-concrete";
const FLOOR: &str = "industrial-kit-floor-concrete";
const GALLERY_CONCRETE: &str = "industrial-kit-gallery-concrete";
const POWER_WALL: &str = "industrial-kit-power-wall-concrete";
const KERB: &str = "industrial-kit-garden-kerb-concrete";
const PAVING: &str = "industrial-kit-paving";
const SOIL: &str = "industrial-kit-soil";
const WINDOW: &str = "@standard/window/courtyard-window.geometry.json";
const WALL: f64 = 0.24;
const SLAB: f64 = 0.25;
const GALLERY: f64 = 2.2;

pub(super) fn expand_legacy(document: &mut Document) -> Result<(), Diagnostic> {
    let mut buildings = document
        .metadata
        .iter()
        .filter(|node| node.kind == "industrial-building");
    let Some(first) = buildings.next() else {
        return Ok(());
    };
    let mut parts = Vec::new();
    let mut generated_count = 0;
    let mut claimed: BTreeSet<_> = document.declarations.keys().cloned().collect();
    let mut pending: Vec<_> = document.metadata.iter().chain(&document.elements).collect();
    while let Some(node) = pending.pop() {
        claimed.insert(node.id.clone());
        if node.kind != "definition" {
            pending.extend(&node.children);
        }
    }
    let default_concrete = document
        .declarations
        .contains_key(CONCRETE)
        .then_some(CONCRETE);
    for building in std::iter::once(first).chain(buildings) {
        let kit = Kit::new(building, default_concrete);
        let assembly = if building.text("kit") == Some("massing") {
            kit.massing()
        } else {
            kit.courtyard()
        };
        generated_count += assembly.children.len();
        if generated_count > 4096 {
            return Err(building.fail(
                "AML_COMPLEXITY",
                "Industrial kits support at most 4096 generated parts per scene.",
            ));
        }
        for part in &assembly.children {
            if !claimed.insert(part.id.clone()) {
                return Err(building.fail(
                    "AML_DUPLICATE_ID",
                    format!("The kit part ID {} is in use.", part.id),
                ));
            }
        }
        parts.push(assembly);
    }
    let materials: BTreeSet<_> = parts
        .iter()
        .flat_map(|assembly| &assembly.children)
        .filter_map(|part| part.text("material"))
        .collect();
    for (id, role) in [
        (CONCRETE, "wall-concrete"),
        (FLOOR, "floor-concrete"),
        (GALLERY_CONCRETE, "gallery-concrete"),
        (POWER_WALL, "power-wall-concrete"),
        (KERB, "garden-kerb-concrete"),
        (PAVING, "paving-tile"),
        (SOIL, "garden-soil"),
    ] {
        if materials.contains(id) && !document.declarations.contains_key(id) {
            if !claimed.insert(id.into()) {
                return Err(first.fail(
                    "AML_DUPLICATE_ID",
                    format!("The kit material ID {id} is in use."),
                ));
            }
            let material = generated(first, "material", id.into(), [("role", text(role))]);
            document.declarations.insert(id.into(), material);
        }
    }
    document.elements.extend(parts);
    Ok(())
}

struct Kit<'a> {
    source: &'a Node,
    assembly: Node,
    width: f64,
    depth: f64,
    concrete_override: Option<&'a str>,
}

impl<'a> Kit<'a> {
    fn new(source: &'a Node, default_concrete: Option<&'static str>) -> Self {
        let placement = ["label", "frame", "position", "rotation"]
            .into_iter()
            .filter_map(|key| {
                source
                    .attributes
                    .get(key)
                    .cloned()
                    .map(|value| (key, value))
            });
        Self {
            source,
            assembly: generated(source, "assembly", source.id.clone(), placement),
            width: source.number("width", 0.),
            depth: source.number("depth", 0.),
            concrete_override: source.text("material").or(default_concrete),
        }
    }

    fn add(
        &mut self,
        kind: &str,
        name: &str,
        attributes: impl IntoIterator<Item = (&'static str, Value)>,
    ) -> &mut Node {
        let id = format!("{}/{name}", self.source.id);
        self.assembly
            .children
            .push(generated(self.source, kind, id, attributes));
        self.assembly.children.last_mut().expect("added kit part")
    }

    fn block(&mut self, name: &str, base: V3, size: V3, material: &str) -> &mut Node {
        let material = if matches!(
            material,
            CONCRETE | FLOOR | GALLERY_CONCRETE | POWER_WALL | KERB
        ) {
            self.concrete_override.unwrap_or(material)
        } else {
            material
        };
        self.add(
            "box",
            name,
            [
                ("position", vector(base)),
                ("width", Value::Number(size[0])),
                ("depth", Value::Number(size[1])),
                ("height", Value::Number(size[2])),
                ("material", text(material)),
            ],
        )
    }

    fn item(
        &mut self,
        name: &str,
        entry: &str,
        position: V3,
        yaw: f64,
        parameters: serde_json::Value,
    ) -> &mut Node {
        self.add(
            "visual-item",
            name,
            [
                ("src", text(entry)),
                ("position", vector(position)),
                ("rotation", vector([0., 0., yaw])),
                ("parameters", Value::Text(parameters.to_string())),
            ],
        )
    }

    // Window X starts at the jamb and local -Y is the finished face.
    fn windows(&mut self, name: &str, start: V3, yaw: f64, span: f64, height: f64) {
        let count = (span / 0.825).round().clamp(1., (span / 0.8).floor()) as usize;
        let width = span / count as f64;
        let direction = match yaw {
            -90. => [0., -1.],
            90. => [0., 1.],
            180. => [-1., 0.],
            _ => [1., 0.],
        };
        for index in (0..count).step_by(12) {
            let distance = width * index as f64;
            self.item(
                &format!("{name}-{}", index / 12 + 1),
                WINDOW,
                [start[0] + direction[0] * distance, start[1] + direction[1] * distance, start[2]],
                yaw,
                serde_json::json!({"width": width, "height": height, "bayCount": (count - index).min(12)}),
            );
        }
    }

    fn massing(mut self) -> Node {
        let height = self.source.number("height", 0.);
        self.block("body", [0.; 3], [self.width, self.depth, height], CONCRETE);
        if height >= 3. && self.depth >= 3. {
            let margin = (self.depth * 0.22).max(0.4);
            let span = self.depth - 2. * margin;
            let z = height - 2.55;
            let sides = self.source.text("clerestory").unwrap_or("both");
            // Set the back of the assembly just ahead of the solid facade.
            if sides != "east" {
                self.windows(
                    "west-clerestory",
                    [-0.08, self.depth - margin, z],
                    -90.,
                    span,
                    2.15,
                );
            }
            if sides != "west" {
                self.windows(
                    "east-clerestory",
                    [self.width + 0.08, margin, z],
                    90.,
                    span,
                    2.15,
                );
            }
        }
        self.assembly
    }

    fn courtyard(mut self) -> Node {
        let (w, d) = (self.width, self.depth);
        let pitch = self.source.number("height", 3.55);
        let storeys = self.source.number("storeys", 2.) as usize;
        let roof = pitch * storeys as f64;
        let join = 0.02;
        self.block("floor", [0., 0., -SLAB], [w, d, SLAB], FLOOR);
        self.block("west-wall", [0., 0., 0.], [WALL, d, roof], CONCRETE);
        self.block("east-wall", [w - WALL, 0., 0.], [WALL, d, roof], CONCRETE);
        // Preserve the solid overlaps and let the power wall finish own the exposed joints.
        let power_wall = self
            .block(
                "north-wall",
                [WALL - join, d - WALL, 0.],
                [w - 2. * (WALL - join), WALL, roof],
                POWER_WALL,
            )
            .id
            .clone();
        self.assembly
            .attributes
            .insert("material-owner".into(), text(&power_wall));
        let entry = 2.4;
        let shoulder = (w - entry) * 0.5;
        self.block(
            "entry-west",
            [WALL - join, 0., 0.],
            [shoulder - WALL + join, WALL, roof],
            CONCRETE,
        );
        self.block(
            "entry-east",
            [shoulder + entry, 0., 0.],
            [shoulder - WALL + join, WALL, roof],
            CONCRETE,
        );
        self.block(
            "entry-lintel",
            [shoulder - join, 0., pitch - SLAB],
            [entry + 2. * join, WALL, roof - pitch + SLAB],
            CONCRETE,
        );
        self.block(
            "entry-tile",
            [shoulder, 0., 0.003],
            [entry, 0.8, 0.008],
            PAVING,
        )
        .attributes
        .insert("collidable".into(), Value::Boolean(false));
        for (side, x) in [("west", GALLERY), ("east", w - GALLERY)] {
            let at = [x, GALLERY - 0.4, 0.];
            let (radius, height, segments) = (0.26, pitch - SLAB, 48);
            self.add(
                "cylinder",
                &format!("entry-{side}-pier-collision"),
                [
                    ("position", vector(at)),
                    ("radius", Value::Number(radius)),
                    ("height", Value::Number(height)),
                    ("segments", Value::Number(f64::from(segments))),
                    ("visible", Value::Boolean(false)),
                ],
            );
            self.item(
                &format!("entry-{side}-pier"),
                "@standard/concrete/circular-pillar.geometry.json",
                at,
                0.,
                serde_json::json!({"radius": radius, "height": height, "segments": segments}),
            );
        }

        let inner_x = w - 2. * GALLERY;
        let inner_y = d - 2. * GALLERY;
        for level in 1..=storeys {
            let z = level as f64 * pitch - SLAB;
            for (edge, base, size) in [
                (
                    "west",
                    [WALL, WALL, z],
                    [GALLERY - WALL, d - 2. * WALL, SLAB],
                ),
                (
                    "east",
                    [w - GALLERY, WALL, z],
                    [GALLERY - WALL, d - 2. * WALL, SLAB],
                ),
                ("south", [GALLERY, WALL, z], [inner_x, GALLERY - WALL, SLAB]),
                (
                    "north",
                    [GALLERY, d - GALLERY, z],
                    [inner_x, GALLERY - WALL, SLAB],
                ),
            ] {
                self.block(
                    &format!("gallery-{level}-{edge}"),
                    base,
                    size,
                    GALLERY_CONCRETE,
                );
            }
        }
        for level in 0..storeys {
            let z = level as f64 * pitch;
            let h = pitch - SLAB;
            self.windows(
                &format!("west-windows-{level}"),
                [GALLERY, GALLERY, z],
                90.,
                inner_y,
                h,
            );
            self.windows(
                &format!("east-windows-{level}"),
                [w - GALLERY, d - GALLERY, z],
                -90.,
                inner_y,
                h,
            );
            self.pane(
                &format!("west-glass-{level}"),
                [GALLERY - 0.02, GALLERY, z],
                [0.04, inner_y, h],
            );
            self.pane(
                &format!("east-glass-{level}"),
                [w - GALLERY - 0.02, GALLERY, z],
                [0.04, inner_y, h],
            );
            if level > 0 {
                self.windows(
                    &format!("south-windows-{level}"),
                    [w - GALLERY, GALLERY, z],
                    180.,
                    inner_x,
                    h,
                );
                self.windows(
                    &format!("north-windows-{level}"),
                    [GALLERY, d - GALLERY, z],
                    0.,
                    inner_x,
                    h,
                );
                self.pane(
                    &format!("south-glass-{level}"),
                    [GALLERY, GALLERY - 0.02, z],
                    [inner_x, 0.04, h],
                );
                self.pane(
                    &format!("north-glass-{level}"),
                    [GALLERY, d - GALLERY - 0.02, z],
                    [inner_x, 0.04, h],
                );
            }
        }
        self.garden();
        self.assembly
    }

    fn pane(&mut self, name: &str, base: V3, size: V3) {
        self.block(name, base, size, CONCRETE)
            .attributes
            .insert("visible".into(), Value::Boolean(false));
    }

    fn garden(&mut self) {
        let (cx, cy) = (self.width * 0.5, self.depth * 0.5);
        let (width, depth) = ((cx * 0.55).min(4.), (cy * 0.65).min(6.));
        let (x, y) = (cx - 0.5 * width, cy - 0.5 * depth);
        self.block("garden-base", [x, y, 0.], [width, depth, 0.18], KERB);
        self.block(
            "garden-soil",
            [x + 0.12, y + 0.12, 0.18],
            [width - 0.24, depth - 0.24, 0.035],
            SOIL,
        );
        self.add(
            "foliage",
            "garden-grass",
            [
                ("role", text("courtyard-grass")),
                ("position", vector([cx, cy, 0.218])),
                ("width", Value::Number(width - 0.3)),
                ("depth", Value::Number(depth - 0.3)),
            ],
        );
        for (name, role, offset) in [
            ("garden-tree", "courtyard-mature-tree", -0.23),
            ("garden-young-tree", "courtyard-young-tree", 0.23),
        ] {
            self.add(
                "foliage",
                name,
                [
                    ("role", text(role)),
                    ("position", vector([cx, cy + offset * depth, 0.215])),
                ],
            );
        }
        self.item(
            "bench",
            "@standard/wood/bench.geometry.json",
            [cx, self.depth - 0.65, 0.],
            180.,
            serde_json::json!({}),
        );
        for (name, entry) in [
            (
                "service-socket",
                "@standard/power/courtyard-socket.geometry.json",
            ),
            (
                "service-plug",
                "@standard/power/courtyard-plug-body.geometry.json",
            ),
        ] {
            let at = [cx - 1.75, self.depth - WALL - 0.001, 1.45];
            self.item(name, entry, at, -90., serde_json::json!({}))
                .attributes
                .insert("scale".into(), vector([0.68; 3]));
        }
    }
}
