//! The hollow Framed Window envelope, with a native ground frontage host.
use super::{
    floorplan::{
        FIRST_OFFICE_SILL, FLOOR, FRONT, GLAZING_LEFT, GROUND_BASE, LEFT, MIN_RIBBON,
        STREET_GROUND_HEIGHT,
    },
    procedural::{generated, text, vector},
};
use serde_json::json;
use superspec_aml::architecture::{Node, Value};

const HOST_DEPTH: f64 = 1.04;
const CORNER_RETURN: f64 = 0.46;
const REAR_WALL_DEPTH: f64 = 0.37;
const APPROACH_FRONT: f64 = -5.756;
const APPROACH_DEPTH: f64 = 1.07;
const DOOR_SILL: f64 = 0.386;
const DOOR_HINGE_INSET: f64 = 0.055;
const OPEN_LEAF_DEPTH: f64 = 1.024;
const OPEN_LEAF_THICKNESS: f64 = 0.048;
const OPEN_LEAF_START: f64 = 0.004;
const LEAF_FLOOR_GAP: f64 = 0.015;
const LEAF_HEAD_GAP: f64 = 0.003;
const JAMB_WIDTH: f64 = 0.066;
const HEADER_HEIGHT: f64 = 0.068;
const KIT: &str = "@standard/tokyo-office/framed-kit/";

/// Keep the physical opening and glass blockers aligned with the retained
/// storefront model and its threshold.
struct Storefront {
    opening: [[f64; 2]; 2],
    door: [f64; 2],
    door_height: f64,
    insert_plane: f64,
    threshold: f64,
}

const PORTAL: Storefront = Storefront {
    opening: [[GLAZING_LEFT, 0.36], [GLAZING_LEFT + MIN_RIBBON, 3.79]],
    door: [-2.34, -0.16],
    door_height: 2.31,
    insert_plane: -4.76,
    threshold: 0.371,
};

pub(super) struct GroundEnvelope {
    pub min: [f64; 2],
    pub max: [f64; 2],
    pub floor: f64,
    pub ceiling_limit: f64,
    pub entrance_floor_min_y: f64,
}

pub(super) struct OpeningSlot {
    pub range: [f64; 2],
    pub sill: f64,
    pub head: f64,
    pub is_door: bool,
}

pub(super) struct ReflectionFrontage {
    pub room_y: f64,
    pub glazing_y: f64,
    pub aperture: [f64; 2],
    pub sill: f64,
    pub head: f64,
}

pub(super) fn ground(width: f64, depth: f64) -> GroundEnvelope {
    GroundEnvelope {
        min: [LEFT + CORNER_RETURN, FRONT + HOST_DEPTH],
        max: [
            LEFT + width - CORNER_RETURN,
            FRONT + depth - REAR_WALL_DEPTH,
        ],
        floor: PORTAL.threshold,
        ceiling_limit: STREET_GROUND_HEIGHT,
        entrance_floor_min_y: APPROACH_FRONT + APPROACH_DEPTH,
    }
}

impl GroundEnvelope {
    pub(super) fn slot(&self, key: &str) -> Option<OpeningSlot> {
        storefront_slot(key)
    }

    pub(super) fn reflection_frontage(&self) -> ReflectionFrontage {
        let [[west, sill], [east, head]] = PORTAL.opening;
        ReflectionFrontage {
            room_y: self.min[1],
            glazing_y: PORTAL.insert_plane,
            aperture: [west, east],
            sill,
            head,
        }
    }
}

fn storefront_slot(key: &str) -> Option<OpeningSlot> {
    let [[left, bottom], [right, _]] = PORTAL.opening;
    let [west, east] = PORTAL.door;
    let head = DOOR_SILL + PORTAL.door_height;
    let (range, sill, is_door) = match key {
        "storefront-entry" => (PORTAL.door, DOOR_SILL, true),
        "storefront-west-sidelight" => ([left, west], bottom, false),
        "storefront-east-sidelight" => ([east, right], bottom, false),
        _ => return None,
    };
    Some(OpeningSlot {
        range,
        sill,
        head,
        is_door,
    })
}

fn number(value: f64) -> Value {
    Value::Number(value)
}

struct Shell<'a> {
    source: &'a Node,
    assembly: &'a mut Node,
    declarations: Vec<Node>,
    collidable: bool,
}

impl Shell<'_> {
    fn id(&self, name: &str) -> String {
        format!("{}/{name}", self.source.id)
    }

    fn node(
        &self,
        name: &str,
        kind: &str,
        attributes: impl IntoIterator<Item = (&'static str, Value)>,
    ) -> Node {
        generated(self.source, kind, self.id(name), attributes)
    }

    fn push(
        &mut self,
        name: &str,
        kind: &str,
        attributes: impl IntoIterator<Item = (&'static str, Value)>,
    ) {
        self.assembly
            .children
            .push(self.node(name, kind, attributes));
    }

    fn profile(&mut self, name: &str, points: &[[f64; 2]]) -> String {
        let profile = self.node(
            name,
            "profile",
            [(
                "points",
                Value::Points(points.iter().map(|&[x, y]| [x, y, 0.]).collect()),
            )],
        );
        let id = profile.id.clone();
        self.declarations.push(profile);
        id
    }

    fn blocker(&mut self, name: &str, origin: [f64; 3], size: [f64; 3]) {
        self.blocker_from(self.source, name, origin, size);
    }

    fn blocker_from(&mut self, source: &Node, name: &str, origin: [f64; 3], size: [f64; 3]) {
        if self.collidable {
            self.assembly.children.push(generated(
                source,
                "box",
                self.id(name),
                [
                    ("position", vector(origin)),
                    ("width", number(size[0])),
                    ("depth", number(size[1])),
                    ("height", number(size[2])),
                    ("visible", Value::Boolean(false)),
                ],
            ));
        }
    }

    fn exterior_prism(&mut self, name: &str, profile: &str, z: f64, height: f64) {
        self.push(
            name,
            "extrusion",
            [
                ("profile", text(profile)),
                ("position", vector([LEFT, FRONT, z])),
                ("distance", number(height)),
                ("visible", Value::Boolean(false)),
            ],
        );
    }

    fn boundary(&mut self, width: f64) {
        let facade_recipe = json!({"tint":[0.67244,0.65141,0.60383],"panelWidth":1.22,
            "panelHeight":3.36,"jointWidth":0.025,"roughness":0.58,"contrast":0.29});
        let exterior = self.node(
            "facade-enamel",
            "material",
            [
                (
                    "recipe",
                    text("@standard/tokyo-office/facade-panels.material.ts"),
                ),
                ("recipe-parameters", text(&facade_recipe.to_string())),
                ("recipe-mapping", text("metric")),
                ("color", text("#d6d3cc")),
            ],
        );
        let exterior_id = exterior.id.clone();
        self.declarations.push(exterior);
        let profile = self.profile(
            "street-section",
            &[
                [0., 0.],
                [width, 0.],
                [width - CORNER_RETURN, HOST_DEPTH],
                [CORNER_RETURN, HOST_DEPTH],
            ],
        );
        let host = self.id("front-wall");
        self.push(
            "front-wall",
            "extrusion",
            [
                ("profile", text(&profile)),
                ("position", vector([LEFT, FRONT, GROUND_BASE])),
                ("distance", number(STREET_GROUND_HEIGHT)),
                ("material", text(&exterior_id)),
                ("collidable", Value::Boolean(self.collidable)),
            ],
        );
        let [[left, bottom], [right, top]] = PORTAL.opening;
        self.push(
            "storefront-aperture",
            "opening",
            [
                ("host", text(&host)),
                ("shape", text("rectangle")),
                (
                    "center",
                    Value::Vector(vec![
                        (left + right) / 2. - LEFT,
                        (bottom + top) / 2. - GROUND_BASE,
                    ]),
                ),
                ("width", number(right - left)),
                ("height", number(top - bottom)),
            ],
        );
        self.push(
            "directory-recess",
            "opening",
            [
                ("host", text(&host)),
                ("shape", text("rectangle")),
                ("center", Value::Vector(vec![12.3525, 1.5125])),
                ("width", number(1.605)),
                ("height", number(0.985)),
                ("mode", text("recess")),
                ("depth", number(0.43)),
            ],
        );
    }

    fn storefront(&mut self) {
        let [[left, _], [right, top]] = PORTAL.opening;
        let y = PORTAL.insert_plane;
        for (name, key) in [
            ("west-sidelight", "storefront-west-sidelight"),
            ("east-sidelight", "storefront-east-sidelight"),
        ] {
            let slot = storefront_slot(key).expect("fixed sidelight");
            let [start, end] = slot.range;
            self.blocker(
                name,
                [start, y, slot.sill],
                [end - start, 0.068, slot.head - slot.sill],
            );
        }
        let head = DOOR_SILL + PORTAL.door_height;
        self.blocker(
            "transom",
            [left, y, head],
            [right - left, 0.068, top - head],
        );
        if let Some(door) = self
            .source
            .children
            .iter()
            .find(|node| node.kind == "interior")
            .and_then(|interior| {
                interior.children.iter().find(|node| {
                    node.kind == "door" && node.text("slot") == Some("storefront-entry")
                })
            })
        {
            self.entry(door);
        }
    }

    fn entry(&mut self, door: &Node) {
        let slot = storefront_slot("storefront-entry").expect("fixed lobby entry");
        let [west, east] = slot.range;
        let y = PORTAL.insert_plane;
        let open = door.boolean("open", false);
        let height = slot.head - slot.sill;
        let asset = if open {
            "storefront-pivot-open"
        } else {
            "storefront-pivot-leaves"
        };
        let open_parameters = open.then(|| {
            (
                "parameters",
                text(
                    &json!({
                        "width": east - west,
                        "height": height,
                        "hinge": DOOR_HINGE_INSET,
                        "leafDepth": OPEN_LEAF_DEPTH,
                        "leafThickness": OPEN_LEAF_THICKNESS,
                        "leafStart": OPEN_LEAF_START,
                        "leafBase": LEAF_FLOOR_GAP,
                        "headGap": LEAF_HEAD_GAP,
                        "jambWidth": JAMB_WIDTH,
                        "headerHeight": HEADER_HEIGHT,
                    })
                    .to_string(),
                ),
            )
        });
        self.assembly.children.push(generated(
            door,
            "visual-item",
            self.id("storefront-pivot-leaves"),
            [
                ("src", text(&format!("{KIT}{asset}.geometry.json"))),
                ("position", vector([west, y, slot.sill])),
                ("building-role", text("storefront-pivot-leaves")),
                ("building-shared-item", Value::Boolean(true)),
                ("baked-lighting", text("probes")),
            ]
            .into_iter()
            .chain(open_parameters),
        ));
        if open {
            for (jamb, x) in [("west", west), ("east", east - JAMB_WIDTH)] {
                self.blocker_from(
                    door,
                    &format!("storefront-open-jamb-{jamb}"),
                    [x, y - 0.042, slot.sill],
                    [JAMB_WIDTH, 0.087, height - HEADER_HEIGHT],
                );
            }
            self.blocker_from(
                door,
                "storefront-open-header",
                [west, y - 0.044, slot.head - HEADER_HEIGHT],
                [east - west, 0.092, HEADER_HEIGHT],
            );
            for (leaf, center) in [
                ("west", west + DOOR_HINGE_INSET),
                ("east", east - DOOR_HINGE_INSET),
            ] {
                self.blocker_from(
                    door,
                    &format!("storefront-open-leaf-{leaf}"),
                    [
                        center - OPEN_LEAF_THICKNESS / 2.,
                        y + OPEN_LEAF_START,
                        slot.sill + LEAF_FLOOR_GAP,
                    ],
                    [
                        OPEN_LEAF_THICKNESS,
                        OPEN_LEAF_DEPTH,
                        height - HEADER_HEIGHT - LEAF_FLOOR_GAP - LEAF_HEAD_GAP,
                    ],
                );
            }
        } else {
            self.blocker_from(
                door,
                "storefront-closed-leaves",
                [west, y - 0.044, slot.sill],
                [east - west, 0.092, height],
            );
        }
    }

    fn approach(&mut self) {
        if !self.collidable {
            return;
        }
        // Section through the stock two-rise cast flight, its drain and the
        // saddle into the room. The native collision stops at the finish plane.
        let section = self.profile(
            "approach-section",
            &[
                [0., 0.],
                [APPROACH_DEPTH, 0.],
                [APPROACH_DEPTH, PORTAL.threshold],
                [0.724, 0.359],
                [0.472, 0.331],
                [0.279, 0.331],
                [0.279, 0.165],
                [0., 0.165],
            ],
        );
        self.push(
            "approach",
            "extrusion",
            [
                ("profile", text(&section)),
                ("position", vector([-6.51, APPROACH_FRONT, 0.])),
                ("rotation", vector([90., 0., 90.])),
                ("distance", number(9.74)),
                ("visible", Value::Boolean(false)),
            ],
        );
    }

    fn shell_collision(&mut self, width: f64, depth: f64, height: f64, floors: usize) {
        if !self.collidable {
            return;
        }
        let base = GROUND_BASE + STREET_GROUND_HEIGHT;
        let left_pier = PORTAL.opening[0][0] - LEFT;
        let right_pier = 4.01;
        let ribbon = width - left_pier - right_pier;
        let back_face = depth - REAR_WALL_DEPTH;
        // Front-to-return joints share a plan miter all the way from the
        // footing to the roof instead of overlapping in the collision solid.
        let return_plan = self.profile(
            "return-plan",
            &[
                [0., 0.],
                [CORNER_RETURN, HOST_DEPTH],
                [CORNER_RETURN, back_face],
                [width - CORNER_RETURN, back_face],
                [width - CORNER_RETURN, HOST_DEPTH],
                [width, 0.],
                [width, depth],
                [0., depth],
            ],
        );
        self.exterior_prism("side-and-rear-envelope", &return_plan, 0., height);
        self.exterior_prism("front-footing", &self.id("street-section"), 0., GROUND_BASE);
        let west_plan = self.profile(
            "west-pier-plan",
            &[
                [0., 0.],
                [left_pier, 0.],
                [left_pier, HOST_DEPTH],
                [CORNER_RETURN, HOST_DEPTH],
            ],
        );
        let right_start = width - right_pier;
        let east_plan = self.profile(
            "east-pier-plan",
            &[
                [right_start, 0.],
                [width, 0.],
                [width - CORNER_RETURN, HOST_DEPTH],
                [right_start, HOST_DEPTH],
            ],
        );
        self.exterior_prism("upper-front-west-pier", &west_plan, base, height - base);
        self.exterior_prism("upper-front-east-pier", &east_plan, base, height - base);
        self.blocker(
            "roof-weather-deck",
            [LEFT - 0.025, FRONT - 0.025, height],
            [width + 0.05, depth + 0.05, 0.27],
        );
        // Fixed upper panes block access at the glazing plane, leaving the
        // actual recess clear on either side of each ribbon.
        let mut top = base;
        for floor in 0..floors {
            let sill = FIRST_OFFICE_SILL + floor as f64 * FLOOR;
            let x = LEFT + left_pier;
            self.blocker(
                &format!("upper-front-sill-{}", floor + 1),
                [x, FRONT, top],
                [ribbon, HOST_DEPTH, sill - top],
            );
            let glass_y = if floor == 0 { -4.671 } else { -4.7005 };
            self.blocker(
                &format!("upper-front-glazing-{}", floor + 1),
                [x, glass_y, sill],
                [ribbon, 0.055, 2.63],
            );
            top = sill + 2.63;
        }
        self.blocker(
            "front-crown",
            [LEFT + left_pier, FRONT, top],
            [ribbon, HOST_DEPTH, height - top],
        );
    }
}

pub(super) fn expand(
    source: &Node,
    assembly: &mut Node,
    width: f64,
    depth: f64,
    height: f64,
    floors: usize,
) -> Vec<Node> {
    let mut shell = Shell {
        source,
        assembly,
        declarations: Vec::new(),
        collidable: source.boolean("collidable", true),
    };
    shell.boundary(width);
    shell.storefront();
    shell.approach();
    shell.shell_collision(width, depth, height, floors);
    shell.declarations
}

#[cfg(test)]
mod tests {
    use super::{Value, expand, generated, ground, text};
    use crate::{Scene, compile_collision_with_assets, validation::ray_blocked};

    const OFFICE: &str = r#"<object id="office" prefab='{"format":"studiospec-prefab","version":1,"root":{"id":"fitted","components":[{"type":"construction.generate","id":"floorplan","config":{"settings":{"input":"building","generator":"framed-floorplan"},"parameters":{"width":15.79,"depth":11.70,"floors":3,"seed":0,"shell":"ground-access"}}}]}}'/>"#;

    fn collision(elements: &str) -> Scene {
        compile_collision_with_assets(
            &format!(r#"<architecture version="1" id="hollow-office">{elements}</architecture>"#),
            1,
            &|key| Err(format!("Unexpected external asset {key}")),
        )
        .unwrap()
    }

    #[test]
    fn frontage_slots_stay_fixed_when_the_room_envelope_grows() {
        let stock = ground(14.4, 10.4);
        let wider = ground(15.79, 11.70);
        assert_eq!(wider.min, stock.min);
        assert!((wider.max[0] - stock.max[0] - 1.39).abs() < 1e-9);
        assert!((wider.max[1] - stock.max[1] - 1.30).abs() < 1e-9);
        assert!(stock.entrance_floor_min_y < stock.min[1]);
        let entry = stock.slot("storefront-entry").unwrap();
        let west = stock.slot("storefront-west-sidelight").unwrap();
        let east = stock.slot("storefront-east-sidelight").unwrap();
        assert!(entry.is_door && !west.is_door && !east.is_door);
        assert_eq!(entry.range, [-2.34, -0.16]);
        assert_eq!(west.range[1], entry.range[0]);
        assert_eq!(east.range[0], entry.range[1]);
        assert_eq!(wider.slot("storefront-entry").unwrap().range, entry.range);
        assert!(wider.slot("random-window").is_none());
    }

    #[test]
    fn storefront_changes_single_insert_and_collision_together() {
        let document = superspec_aml::architecture::parse(&format!(
            r#"<architecture version="1" id="root">{OFFICE}</architecture>"#,
        ))
        .unwrap();
        let building = &document.elements[0];
        for open in [None, Some(false), Some(true)] {
            let mut source = building.clone();
            if let Some(open) = open {
                let mut interior = generated(building, "interior", String::new(), []);
                interior.children.push(generated(
                    building,
                    "door",
                    "entry".into(),
                    [
                        ("slot", text("storefront-entry")),
                        ("open", Value::Boolean(open)),
                    ],
                ));
                source.children.push(interior);
            }
            let mut assembly = generated(building, "assembly", "office".into(), []);
            expand(&source, &mut assembly, 15.79, 11.70, 16.75, 3);
            let has = |name: &str| {
                assembly
                    .children
                    .iter()
                    .any(|node| node.id == format!("office/{name}"))
            };
            let inserts: Vec<_> = assembly
                .children
                .iter()
                .filter(|node| node.text("building-role") == Some("storefront-pivot-leaves"))
                .collect();
            assert_eq!(inserts.len(), usize::from(open.is_some()));
            if let Some(open) = open {
                let suffix = if open {
                    "storefront-pivot-open.geometry.json"
                } else {
                    "storefront-pivot-leaves.geometry.json"
                };
                assert!(inserts[0].text("src").unwrap().ends_with(suffix));
                assert_eq!(
                    inserts[0].vector("position", [0.; 3]),
                    [-2.34, -4.76, 0.386]
                );
            }
            assert_eq!(has("storefront-closed-leaves"), open == Some(false));
            assert_eq!(has("storefront-open-leaf-west"), open == Some(true));
            assert_eq!(has("storefront-open-leaf-east"), open == Some(true));
            assert!(has("west-sidelight") && has("east-sidelight") && has("transom"));
            if open == Some(true) {
                assert_open_leaf_clearance(&assembly, inserts[0]);
            }
        }
    }

    fn assert_open_leaf_clearance(assembly: &super::Node, insert: &super::Node) {
        use crate::geometry_recipes::definition::{Values, parse};

        let key = insert.text("src").unwrap();
        let definition = parse(key, superspec_catalog::text(key).unwrap()).unwrap();
        let overrides: Values = serde_json::from_str(insert.text("parameters").unwrap()).unwrap();
        let values = definition.resolve_parameters(&overrides).unwrap();
        let derived = definition.resolve_derived(&values).unwrap();
        let insert_sill = insert.vector("position", [0.; 3])[2];
        let visual_leaf_base = insert_sill + values["leafBase"].as_f64().unwrap();
        let visual_leaf_top = visual_leaf_base + derived["leafHeight"];
        let visual_header_base = insert_sill + values["height"].as_f64().unwrap()
            - values["headerHeight"].as_f64().unwrap();

        let object = |id: &str| assembly.children.iter().find(|node| node.id == id).unwrap();
        let base = |node: &super::Node| node.vector("position", [0.; 3])[2];
        let close = |actual: f64, expected: f64| {
            assert!((actual - expected).abs() < 1e-9, "{actual} != {expected}");
        };
        let header_base = base(object("office/storefront-open-header"));
        close(header_base, visual_header_base);
        for id in [
            "office/storefront-open-leaf-west",
            "office/storefront-open-leaf-east",
        ] {
            let leaf = object(id);
            let leaf_base = base(leaf);
            let leaf_top = leaf_base + leaf.number("height", 0.);
            close(leaf_base, visual_leaf_base);
            close(leaf_top, visual_leaf_top);
            close(header_base - leaf_top, 0.003);
        }
    }

    #[test]
    fn door_passage_and_fixed_lights_follow_the_building_transform() {
        for rotated in [false, true] {
            let buildings = if rotated {
                format!(r#"<group id="lot" position="30 40 3" rotation="0 0 90">{OFFICE}</group>"#,)
            } else {
                OFFICE.to_owned()
            };
            let output = collision(&buildings);
            let sample = |[x, y, z]: [f64; 3]| {
                if rotated {
                    [30. - y, 40. + x, 3. + z]
                } else {
                    [x, y, z]
                }
            };
            let blocked = |a, b| ray_blocked(&output, sample(a), sample(b));
            assert!(!blocked([-1.25, -6., 1.4], [-1.25, -2., 1.4]));
            assert!(blocked([-4., -6., 1.4], [-4., -2., 1.4]));
            assert!(blocked([1.4, -6., 1.4], [1.4, -2., 1.4]));
            assert!(blocked([-1.25, -6., 3.1], [-1.25, -2., 3.1]));
            assert!(blocked([-7.4, -5.5, 1.4], [-6.2, -3.7, 1.4]));
            assert!(blocked([-1.25, -5.6, 0.18], [-1.25, -5.6, 0.15]));
            assert!(blocked([-1.25, -5.4, 0.34], [-1.25, -5.4, 0.32]));
            assert!(!blocked([-1.25, -2., 0.1], [-1.25, -2., 12.]));
        }
    }

    #[test]
    fn separate_authored_finish_and_floor_can_bind_to_the_hollow_ground() {
        let output = collision(&format!(
            r##"{OFFICE}
                <material id="lobby-white" color="#ebe3d2"/>
                <face-material id="lobby-front-finish" host="office/front-wall" face="back" material="lobby-white"/>
                <profile id="floor-plan" points="-5.6 -4.686;2.8 -4.686;2.8 2;-5.6 2"/>
                <slab id="lobby-floor" profile="floor-plan" elevation="0.371" thickness="0.12"/>"##,
        ));
        let context = output.manifest.architecture.as_ref().unwrap();
        assert!(
            context
                .objects
                .iter()
                .any(|object| object.id == "office/front-wall")
        );
        assert_eq!(context.floors.len(), 1);
        assert_eq!(context.floors[0].id, "lobby-floor");
        assert!(ray_blocked(&output, [-1.25, -2., 0.5], [-1.25, -2., 0.35]));
        assert!(!ray_blocked(&output, [-1.25, -6., 1.4], [-1.25, -2., 1.4]));
    }
}
