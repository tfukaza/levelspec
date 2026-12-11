use superspec_engine::{Session, compile_collision_with_assets, validation::ray_blocked};
#[path = "support/catalog_asset.rs"]
mod support;

fn assets(key: &str) -> Result<Vec<u8>, String> {
    match key {
        "wide.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/dark-ribbon/wide.prefab.json").to_vec())
        }
        _ => support::catalog_asset(key),
    }
}
#[test]
fn both_dark_ribbon_placements_load_with_independent_canonical_solids() {
    let aml = include_str!("../src/studiospec/fixtures/dark-ribbon/terminal.aml");
    let scene = compile_collision_with_assets(aml, 1, &assets).unwrap();
    let world = scene.manifest.game_objects.as_ref().unwrap();
    assert_eq!(world.placements.len(), 2);
    assert!(
        world
            .prefabs
            .contains_key("@standard/tokyo-office/dark-ribbon-office.prefab.json")
    );
    assert!(ray_blocked(&scene, [0., -11., 2.], [0., 0., 2.]));
    assert!(!ray_blocked(&scene, [0., -11., 29.], [0., 0., 29.]));
}
#[test]
fn terminal_lod_excludes_the_interchanged_roof_unit_and_preserves_the_wall_projection() {
    let aml = r#"<architecture version="1" id="ribbon"><object id="wide" src="wide.prefab.json" rotation="0 0 90"/></architecture>"#;
    let scene = Session::default()
        .compile_draft(aml, 1, &assets, &|| false)
        .unwrap();
    let lod = scene
        .manifest
        .assembly_lods
        .iter()
        .find(|l| l.id.ends_with("terminal-lod"))
        .unwrap();
    assert_eq!(lod.levels[0].distance, Some(174.));
    assert!(
        lod.covered_source_ids
            .iter()
            .any(|id| id.contains("wall-street-1"))
    );
    assert!(
        lod.covered_source_ids
            .iter()
            .any(|id| id.contains("roof-deck"))
    );
    assert!(
        !lod.covered_source_ids
            .iter()
            .any(|id| id.contains("roof-main-unit") || id.contains("/body/"))
    );
    assert_eq!(scene.manifest.colliders.len(), 1);
}
