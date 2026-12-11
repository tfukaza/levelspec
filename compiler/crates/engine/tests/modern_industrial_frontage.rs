use superspec_engine::Session;
use superspec_types::architecture::Value;
#[path = "support/industrial_entry.rs"]
mod entry;
use entry::{door, partition_glb};

fn street(elements: &str) -> superspec_model::Scene {
    Session::default()
        .compile_collision(
            &format!(
                r#"<architecture version="1" id="street" theme="modern-industrial">
                    {elements}
                </architecture>"#
            ),
            0,
            &|_| panic!("collision compilation loaded a finish"),
        )
        .unwrap()
}

const LOT: &str =
    r#"<building id="office" width="20" depth="10" floors="2" subtheme="office-glass"/>"#;

#[test]
fn imported_visual_mesh_keeps_its_transformed_passage_and_never_becomes_a_collider() {
    let lot = LOT.replace("/>", r#" front-edge="0"/>"#);
    let session = Session::default();
    let plain = street(&lot);
    let bytes = partition_glb();
    let placed = |visible| {
        let aml = format!(
            r#"<architecture version="1" id="street" theme="modern-industrial">{lot}
            <group id="turn" position="0 -2.5 0" rotation="0 0 90">
                <visual-mesh id="partition" src="panels.glb" scale="1 2 1" visible="{visible}" collidable="false"/>
            </group></architecture>"#
        );
        session
            .compile_collision(&aml, 0, &|name| {
                assert_eq!(name, "panels.glb");
                Ok(bytes.clone())
            })
            .unwrap()
    };
    // The GLB node offset puts the panels at y=-0.5. The AML transform
    // doubles the six-to-eight metre gap and turns it along the X axis.
    let visible = placed(true);
    let jambs = door(&visible).unwrap();
    assert!(
        jambs
            .iter()
            .all(|p| p[0] > 12. && p[0] < 16. && p[1].abs() < 0.5),
        "{jambs:?}"
    );
    assert_eq!(visible.manifest.colliders, plain.manifest.colliders);
    assert_eq!(door(&placed(false)), door(&plain));
}

#[test]
fn street_on_short_side_wins_over_longest_edge_in_world_space() {
    // After the group rotation the short end at local x=20 faces north at y=60.
    // A second path above the roof runs along the long side.
    let building =
        format!(r#"<group id="parcel" position="30 40 3" rotation="0 0 90">{LOT}</group>"#);
    let paths = r#"<path id="street-axis" points="19 62 3;31 62 3"/>
                   <path id="bridge" points="31 40 13;31 60 13"/>"#;
    let jambs = door(&street(&format!("{building}{paths}"))).unwrap();
    for [x, y, z] in jambs {
        assert!(
            (20.0..30.0).contains(&x) && (59.5..60.1).contains(&y) && (3.0..3.5).contains(&z),
            "{jambs:?}"
        );
    }
    assert_eq!(Some(jambs), door(&street(&format!("{paths}{building}"))));
}

#[test]
fn pedestrian_paving_can_supply_frontage_without_an_axis() {
    let facade = LOT.replace("/>", r#" collidable="false"/>"#);
    let scene = street(&format!(
        r#"{facade}
        <box id="shell" width="20" depth="10" height="7" visible="false"/>
        <box id="paving" position="-4 0 -1" width="4" depth="10" height="1"/>"#
    ));
    let jambs = door(&scene).unwrap();
    assert!(jambs.iter().all(|p| p[0].abs() < 0.5), "{jambs:?}");
    assert_eq!(scene.manifest.colliders.len(), 2);
}

#[test]
fn pinned_front_moves_the_whole_door_clear_of_the_stairs() {
    let lot = LOT.replace("/>", r#" front-edge="0"/>"#);
    let empty = door(&street(&lot)).unwrap();
    let x = (empty[0][0] + empty[1][0]) * 0.5;
    // The elevated end of a four-metre-wide flight almost touches the facade.
    let scene = street(&format!(
        r#"{lot}
        <path id="other-street" points="0 12 0;20 12 0"/>
        <path id="flight" points="{x} -4.1 0;{x} -0.1 2"/>
        <stairs id="steps" path="flight" width="4" count="12"/>"#
    ));
    let jambs = door(&scene).unwrap();
    assert!(jambs.iter().all(|p| p[1].abs() < 0.5), "{jambs:?}");
    assert!(
        jambs.iter().all(|p| p[0] < x - 2.) || jambs.iter().all(|p| p[0] > x + 2.),
        "{jambs:?}"
    );
}

#[test]
fn blocked_front_never_presents_a_door_into_a_wall() {
    let wall = r#"<path id="wall-line" points="-1 -0.4 0;21 -0.4 0"/>
        <wall id="barrier" path="wall-line" thickness="0.4" height="3"/>"#;
    let auto = door(&street(&format!("{wall}{LOT}"))).unwrap();
    assert!(auto.iter().all(|p| p[1] > 0.5), "{auto:?}");
    let pinned = LOT.replace("/>", r#" front-edge="0"/>"#);
    assert_eq!(door(&street(&format!("{pinned}{wall}"))), None);
}

#[test]
fn closed_offices_keep_glazing_and_omit_the_entrance() {
    for (floors, height) in [(2, 8), (7, 28)] {
        let site = format!(
            r#"<building id="office" width="48" depth="18" floors="{floors}" height="{height}"
                subtheme="office-glass" front-edge="0" entrance="false"/>
            <box id="return" position="7 -1 0" width="0.5" depth="1" height="3"/>"#
        );
        let scene = street(&site);
        assert_eq!(door(&scene), None);
        let objects = &scene.manifest.architecture.as_ref().unwrap().objects;
        let ground_glazing = if floors == 2 {
            "office/facade/0/0/glass/0/pane"
        } else {
            "office/mass/base/facade/0/0/field-0/level-0/glass"
        };
        let pane = objects
            .iter()
            .find(|object| object.id == ground_glazing)
            .unwrap();
        assert!(
            matches!(pane.attributes.get("material"), Some(Value::Text(name))
            if name == "building-finish/office-glass")
        );
    }
}

#[test]
fn adjoining_lots_do_not_face_each_other_across_a_party_wall() {
    let neighbor = r#"<building id="neighbor" position="0 -10 0"
        width="20" depth="10" floors="2" collidable="false"/>"#;
    let jambs = door(&street(&format!("{LOT}{neighbor}"))).unwrap();
    assert!(jambs.iter().all(|p| p[1] > 9.5), "{jambs:?}");
}

#[test]
fn ribbon_office_can_place_its_portal_on_a_short_street_end() {
    let scene = street(
        r#"<building id="office" width="20" depth="8" floors="2" subtheme="office-ribbon"/>
        <path id="street-axis" points="22 0 0;22 8 0"/>"#,
    );
    let jambs = door(&scene).unwrap();
    assert!(
        jambs.iter().all(|p| (18.0..20.0).contains(&p[0])),
        "{jambs:?}"
    );
}

#[test]
fn a_street_behind_a_barrier_does_not_outrank_a_clear_walk() {
    let scene = street(&format!(
        r#"{LOT}
        <path id="street-axis" points="0 -6 0;20 -6 0"/>
        <box id="wall" position="-2 -4 0" width="24" depth="0.25" height="3"/>
        <box id="walk" position="-2 0 -1" width="2" depth="10" height="1"/>"#
    ));
    let jambs = door(&scene).unwrap();
    assert!(jambs.iter().all(|p| p[0].abs() < 0.5), "{jambs:?}");
}

#[test]
fn a_corner_entry_also_keeps_the_generated_interior_stair_to_one_side() {
    let scene = street(&format!(
        r#"{LOT}
        <box id="edge" position="0 -1 0" width="16.9" depth="1" height="2"/>
        <path id="approach" points="18.5 -4 0;18.5 0 0"/>"#
    ));
    let jambs = door(&scene).unwrap();
    assert!(
        jambs.iter().all(|p| p[0] >= 17. && p[1].abs() < 0.5),
        "{jambs:?}"
    );
    let objects = &scene.manifest.architecture.as_ref().unwrap().objects;
    let flight = objects
        .iter()
        .find(|o| o.id.contains("/interior/stair/"))
        .unwrap();
    let Value::Text(parameters) = &flight.attributes["parameters"] else {
        panic!("missing stair width");
    };
    let parameters: serde_json::Value = serde_json::from_str(parameters).unwrap();
    assert!(flight.matrix[3][0] + parameters["width"].as_f64().unwrap() < jambs[0][0]);
}

#[test]
fn recessed_entries_fit_the_available_bays_instead_of_using_the_edge_midpoint() {
    for (style, width, depth, floors) in [
        ("office-metal", 20, 10, 2),
        ("office-ribbon", 12, 9, 2),
        ("office-glass", 36, 16, 6),
    ] {
        let lot = format!(
            r#"<building id="office" width="{width}" depth="{depth}" floors="{floors}"
            subtheme="{style}" front-edge="0"/>"#
        );
        let original = door(&street(&lot)).expect(style);
        let left = (original[0][0] + original[1][0]) * 0.5 - 1.;
        // Like a surveyed flight, the obstruction is an ordinary box without a stair tag.
        let obstacle = format!(
            r#"<box id="obstacle" position="{left} -2 0" width="2" depth="2" height="1.8"/>"#
        );
        let moved = door(&street(&format!("{lot}{obstacle}"))).expect(style);
        assert!(
            moved.iter().all(|p| p[1] > 0.4 && p[1] < 4.),
            "{style}: {moved:?}"
        );
        assert!(
            moved.iter().all(|p| p[0] < left) || moved.iter().all(|p| p[0] > left + 2.),
            "{style}: {moved:?}"
        );
    }
}
