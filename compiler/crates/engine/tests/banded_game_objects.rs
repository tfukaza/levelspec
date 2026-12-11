use superspec_engine::{Session, compile_collision_with_assets, validation::ray_blocked};
#[path = "support/catalog_asset.rs"]
mod support;

fn assets(key: &str) -> Result<Vec<u8>, String> {
    match key {
        "upper.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/banded/upper.prefab.json").to_vec())
        }
        "extended.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/banded/extended.prefab.json").to_vec())
        }
        _ => support::catalog_asset(key),
    }
}
fn placed(src: &str, angle: f64) -> String {
    format!(
        r#"<architecture version="1" id="banded-test" validation="premap"><object id="banded" src="{src}" rotation="0 0 {angle}"/></architecture>"#
    )
}
#[test]
fn rotated_ribbons_retain_kit_instances_pitch_and_the_authored_visual_lod() {
    let scene = Session::default()
        .compile_draft(&placed("upper.prefab.json", 90.), 1, &assets, &|| false)
        .unwrap();
    let owner = "banded/__root/ribbon-1-street-stock/visual";
    let mut stock = scene
        .manifest
        .batches
        .iter()
        .filter(|batch| batch.object_id == owner)
        .peekable();
    assert!(stock.peek().is_some());
    for batch in stock {
        assert_eq!(batch.instance_count, 7);
        let placements = scene.batches.view(batch).placements;
        let last = placements
            .chunks_exact(superspec_model::batches::PLACEMENT_FLOATS)
            .last()
            .unwrap();
        assert!((last[0] - placements[0]).abs() < 0.001);
        assert!((last[1] - placements[1] - 24.48).abs() < 0.001);
    }
    let lod = scene
        .manifest
        .geometry_lods
        .iter()
        .find(|lod| lod.id.starts_with(owner))
        .unwrap();
    assert_eq!(lod.levels[1].distance, 72.);
    assert!(!lod.levels[0].batches.is_empty() && !lod.levels[1].batches.is_empty());
}
#[test]
fn rotated_recess_and_upper_storey_coping_retain_their_canonical_collision() {
    let scene =
        compile_collision_with_assets(&placed("extended.prefab.json", 90.), 1, &assets).unwrap();
    // The wider variant adds 8.16 m in +X before rotation; the recessed entry faces +X after rotation.
    assert!(!ray_blocked(&scene, [13., 21.08, 1.4], [11.3, 21.08, 1.4]));
    assert!(ray_blocked(&scene, [13., 21.08, 1.4], [10.8, 21.08, 1.4]));
    assert!(ray_blocked(
        &scene,
        [11.8, 21.08, 0.28],
        [11.8, 21.08, 0.05]
    ));
    assert!(ray_blocked(&scene, [13., 19.08, 1.4], [11.3, 19.08, 1.4]));
    let shell =
        compile_collision_with_assets(&placed("upper.prefab.json", 0.), 1, &assets).unwrap();
    assert!(!ray_blocked(&shell, [0., -13., 3.], [0., -9., 3.]));
    assert!(ray_blocked(&shell, [0., -13., 6.], [0., -9., 6.]));
    assert!(!ray_blocked(&shell, [0., 0., 30.55], [0., 0., 30.4]));
    assert!(ray_blocked(&shell, [0., 0., 30.4], [0., 0., 30.15]));
    assert!(ray_blocked(&shell, [0., -13., 30.5], [0., -10., 30.5]));
}
#[test]
fn the_banded_comparison_scene_loads_both_stock_and_authored_prefabs() {
    let scene = compile_collision_with_assets(
        include_str!("../src/studiospec/fixtures/banded/variants.aml"),
        1,
        &assets,
    )
    .unwrap();
    let world = scene.manifest.game_objects.unwrap();
    assert_eq!(world.placements.len(), 2);
    assert!(
        world
            .prefabs
            .contains_key("@standard/tokyo-office/banded-corner.prefab.json")
    );
    assert!(world.prefabs.contains_key("extended.prefab.json"));
}
#[test]
fn embedded_geometry_sources_are_optional_host_overrides() {
    let dependencies = superspec_engine::worldspec::shipped::library_dependencies_with(
        &placed("upper.prefab.json", 0.),
        &|key| assets(key).map(Into::into),
    )
    .unwrap();
    let key = "@standard/tokyo-office/banded-kit/upper-run.geometry.json";
    assert!(dependencies.optional.contains(key));
    assert!(!dependencies.required.contains(key));
}
