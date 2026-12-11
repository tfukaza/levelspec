use crate::{Scene, compile_collision_with_assets, validation::ray_blocked};
use superspec_types::diagnostic::Diagnostic;

const COMPOSITION: &str = include_str!("fixtures/tokyo-office-composition.aml");

fn composition_asset(key: &str) -> Result<Vec<u8>, String> {
    match key {
        "framed-ground.prefab.json" => {
            Ok(include_bytes!("fixtures/framed-ground.prefab.json").to_vec())
        }
        "framed-upper.prefab.json" => {
            Ok(include_bytes!("fixtures/framed-upper.prefab.json").to_vec())
        }
        "tokyo-office-dark-ribbon.prefab.json" => {
            Ok(include_bytes!("fixtures/tokyo-office-dark-ribbon.prefab.json").to_vec())
        }
        _ => Err(format!("Unexpected asset {key}")),
    }
}

fn physical(aml: &str) -> Result<Scene, Diagnostic> {
    compile_collision_with_assets(aml, 1, &composition_asset)
}

#[test]
fn placed_prefab_rooms_preserve_door_poses_fixed_glass_and_authored_diagnostics() {
    let source = include_str!("fixtures/framed-ground.aml");
    for open in [true, false] {
        let scene =
            physical(&source.replace("open=\"true\"", &format!("open=\"{open}\""))).unwrap();
        let world = |[x, y, z]: [f64; 3]| [30. - y, 40. + x, 3. + z];
        let hit = |a, b| ray_blocked(&scene, world(a), world(b));
        assert_eq!(hit([-1.25, -6., 1.4], [-1.25, -2., 1.4]), !open);
        assert_eq!(hit([-1.25, -1., 1.4], [-1.25, 0.6, 1.4]), !open);
        assert!(hit([1.3, -1., 1.6], [1.3, 0.6, 1.6]));
        assert!(hit([-4., -6., 1.4], [-4., -2., 1.4]));
    }
    let invalid = source.replace("to=\"meeting\"", "to=\"missing\"");
    let diagnostic = physical(&invalid).unwrap_err();
    assert!(diagnostic.message.contains("missing"), "{diagnostic:?}");
    assert!(
        physical(&source.replace("framed-ground.prefab.json", "framed-upper.prefab.json"))
            .unwrap_err()
            .message
            .contains("floorplan component")
    );
}

#[test]
fn authored_and_generated_building_members_share_ownership_and_keep_clear_entrances() {
    let mut scene = physical(COMPOSITION).unwrap();
    let objects = &scene.manifest.architecture.as_ref().unwrap().objects;
    let owner = |id: &str| {
        objects
            .iter()
            .find(|object| object.id == id)
            .unwrap()
            .attributes
            .get("building-id")
            .and_then(|value| match value {
                superspec_aml::architecture::Value::Text(text) => Some(text.as_str()),
                _ => None,
            })
    };
    assert_eq!(
        owner("framed-shell/front-wall"),
        Some("framed-lobby-office")
    );
    assert_eq!(owner("reception-floor"), Some("framed-lobby-office"));
    assert_eq!(owner("street-screen"), Some("framed-lobby-office"));
    assert_eq!(owner("hybrid-front"), Some("hybrid-office"));
    assert_eq!(
        owner("framed-upper/__root/wall-street-1/visual"),
        Some("hybrid-office")
    );
    assert_eq!(
        owner("dark-ribbon/__root/wall-street-1/visual"),
        Some("dark-ribbon-office")
    );
    assert_eq!(owner("street-court"), None);
    assert!(
        !objects
            .iter()
            .any(|object| object.id == "framed-upper/__root/foundation/visual")
    );

    let through = |x, z| ray_blocked(&scene, [x, -6.8, z], [x, -2., z]);
    assert!(!through(-1.25, 1.4));
    assert!(through(-4.1, 1.4));
    assert!(!through(23. - 1.15, 1.4));
    assert!(through(23. - 1.15, 3.9));
    assert!(through(23. - 4.1, 1.4));
    crate::validation::audit(&mut scene, &|| false).unwrap();
    let report = scene.manifest.validation.as_ref().unwrap();
    assert_eq!(report.routes.len(), 1);
    assert_eq!(report.routes[0].verified_routes, 1);
}

#[test]
fn membership_is_metadata_and_reports_ambiguous_assignments() {
    let source = |metadata| {
        format!(
            r#"<architecture version="1" id="membership">{metadata}
               <group id="complete"><box id="piece" width="2" depth="1" height="1"/></group>
            </architecture>"#
        )
    };
    let document = source(r#"<building-membership id="tower" members="complete"/>"#);
    let parsed = superspec_aml::architecture::parse(&document).unwrap();
    let round_trip = superspec_aml::format::serialize(&parsed).unwrap();
    let assigned = physical(&round_trip).unwrap();
    let baseline = physical(&source("")).unwrap();
    assert_eq!(assigned.positions, baseline.positions);
    assert_eq!(assigned.indices, baseline.indices);
    assert_eq!(assigned.manifest.colliders, baseline.manifest.colliders);
    let conflict = physical(&source(
        r#"<building-membership id="tower" members="complete"/>
           <building-membership id="podium" members="piece"/>"#,
    ))
    .unwrap_err();
    assert_eq!(conflict.code, "AML_BUILDING_MEMBERSHIP");
    assert!(conflict.message.contains("inherits building tower"));
    let missing = physical(&source(
        r#"<building-membership id="tower" members="missing"/>"#,
    ))
    .unwrap_err();
    assert_eq!(missing.code, "AML_BUILDING_MEMBERSHIP");
}

#[test]
fn fitted_parts_keep_placement_identity_and_rear_clearance() {
    let mut document = superspec_aml::architecture::parse(COMPOSITION).unwrap();
    crate::studiospec::prefabs::expand(&mut document, &|key| {
        composition_asset(key).map(Into::into)
    })
    .unwrap();
    super::assets::expand(&mut document, &|key| Err(format!("Unexpected {key}"))).unwrap();
    let framed = document
        .elements
        .iter()
        .find(|node| node.id == "framed-shell")
        .unwrap();
    let dark = document
        .elements
        .iter()
        .find(|node| node.id == "dark-ribbon")
        .unwrap();
    let planter = framed.children[0]
        .children
        .iter()
        .find(|node| node.id == "framed-shell/__root/entry-planter")
        .unwrap();
    assert!(
        planter.children[0]
            .text("src")
            .unwrap()
            .ends_with("dark-ribbon-kit/reception-planter.geometry.json")
    );
    assert!((planter.vector("position", [0.; 3])[1] + 0.567 - (-5.659 + 0.437)).abs() < 1e-8);
    let reverse = dark.children[0]
        .children
        .iter()
        .find(|node| node.id == "dark-ribbon/__root/entry-planter")
        .and_then(|placement| placement.children.first())
        .unwrap();
    assert!(
        reverse
            .text("src")
            .unwrap()
            .ends_with("framed-kit/entry-planter.geometry.json")
    );
    assert!(planter.children[0].boolean("studiospec-model", false));
    assert!(reverse.boolean("studiospec-model", false));

    let unsupported = COMPOSITION.replace("src=\"framed-ground.prefab.json\"",
        r#"src="framed-ground.prefab.json" overrides='{"storefront-pivot-leaves/visual":{"src":"missing.geometry.json"}}'"#);
    let error = physical(&unsupported).unwrap_err();
    assert_eq!(error.code, "AML_PREFAB");
    assert!(error.message.contains("storefront-pivot-leaves"));
}

#[test]
fn a_prefab_palette_is_shareable_and_accepts_a_placement_override() {
    let mut document = superspec_aml::architecture::parse(r#"<architecture version="1" id="palette">
       <object id="first" src="framed-upper.prefab.json"/>
       <object id="second" src="framed-upper.prefab.json" overrides='{"roof-main-unit/visual":{"src":"@standard/tokyo-office/framed-kit/roof-mechanical-unit.geometry.json"}}'/>
    </architecture>"#).unwrap();
    crate::studiospec::prefabs::expand(&mut document, &|key| {
        composition_asset(key).map(Into::into)
    })
    .unwrap();
    let unit = |i: usize| {
        document.elements[i].children[0]
            .children
            .iter()
            .find(|part| part.id.ends_with("/roof-main-unit"))
            .unwrap()
    };
    let first = unit(0);
    let second = unit(1);
    assert!(
        first.children[0]
            .text("src")
            .unwrap()
            .ends_with("paired-roof-vents.geometry.json")
    );
    assert!(
        second.children[0]
            .text("src")
            .unwrap()
            .ends_with("roof-mechanical-unit.geometry.json")
    );
    assert_eq!(
        first.vector("position", [0.; 3]),
        second.vector("position", [0.; 3])
    );
    assert_ne!(first.id, second.id);
}
