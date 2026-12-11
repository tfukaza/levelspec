use superspec_engine::{Session, compile_collision_with_assets, validation::ray_blocked};
#[path = "support/catalog_asset.rs"]
mod support;

const STOCK: &str = "@standard/tokyo-office/screened-service-midrise.prefab.json";
fn assets(key: &str) -> Result<Vec<u8>, String> {
    match key {
        "tall.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/screened/tall.prefab.json").to_vec())
        }
        "upper.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/screened/upper.prefab.json").to_vec())
        }
        _ => support::catalog_asset(key),
    }
}
fn placed(key: &str, transform: &str) -> String {
    format!(
        r#"<architecture version="1" id="screened-test" validation="premap"><object id="service" src="{key}" {transform}/></architecture>"#
    )
}

#[test]
fn passage_and_treads_survive_a_quarter_turn_and_translation() {
    let source = placed("tall.prefab.json", r#"position="8 2 0" rotation="0 0 90""#);
    let scene = compile_collision_with_assets(&source, 1, &assets).unwrap();
    let world = |[x, y, z]: [f64; 3]| [8. - y, 2. + x, z];
    let blocked = |from, to| ray_blocked(&scene, world(from), world(to));
    assert!(!blocked([3., -6.2, 1.4], [3., -4.6, 1.4]));
    assert!(blocked([0., -5.7, 1.4], [0., -4.7, 1.4]));
    for [x, y, top] in [
        [3., -4.05, 0.368],
        [4.25, -1.71, 2.168],
        [3.7, -0.75, 5.588],
        [4.25, -4.72, 14.588],
        [4.25, -4.72, 37.1],
        [1.8, -5.1, 37.1],
    ] {
        assert!(
            !blocked([x, y, top + 0.15], [x, y, top + 0.01]),
            "space above [{x}, {y}, {top}]"
        );
        assert!(
            blocked([x, y, top + 0.01], [x, y, top - 0.01]),
            "support at [{x}, {y}, {top}]"
        );
    }
    assert!(blocked([5.02, -1.62, 2.24], [4.84, -1.62, 2.24]));
    assert!(!blocked([5.02, -1.62, 3.25], [4.68, -1.62, 3.25]));
    assert!(blocked([5.02, -5.20, 4.15], [4.84, -5.20, 4.15]));
}

#[test]
fn vertical_instance_batches_use_the_same_course_under_a_quarter_turn() {
    let source = placed("tall.prefab.json", r#"position="8 2 0" rotation="0 0 90""#);
    let packet = Session::default()
        .compile_draft(&source, 1, &assets, &|| false)
        .unwrap();
    let stock = packet
        .manifest
        .batches
        .iter()
        .filter(|batch| {
            batch.object_id == "service/__root/stair-course/visual" && batch.instance_count == 9
        })
        .collect::<Vec<_>>();
    assert!(!stock.is_empty(), "Missing multi-instance vertical flights");
    let course_lod = packet
        .manifest
        .geometry_lods
        .iter()
        .find(|lod| lod.id.starts_with("service/__root/stair-course/visual"))
        .unwrap();
    assert_eq!(course_lod.levels[1].distance, 115.);
    assert!(
        course_lod
            .levels
            .iter()
            .all(|level| !level.batches.is_empty())
    );
    for batch in stock {
        let placements = packet.batches.view(batch).placements;
        for (index, placement) in placements
            .chunks_exact(superspec_model::batches::PLACEMENT_FLOATS)
            .enumerate()
        {
            assert_eq!(&placement[..2], &placements[..2]);
            assert!((placement[2] - placements[2] - index as f32 * 3.6).abs() < 0.001);
        }
    }
}

#[test]
fn roof_collision_tracks_the_fitted_unit() {
    for (key, stock, rise) in [(STOCK, true, 0.), ("tall.prefab.json", false, 10.8)] {
        let source = placed(key, "");
        let scene = compile_collision_with_assets(&source, 1, &assets).unwrap();
        assert_eq!(
            ray_blocked(&scene, [-3.2, 0.8, 28.9 + rise], [-3.2, 0.8, 27.4 + rise]),
            stock
        );
        assert!(ray_blocked(
            &scene,
            [-1., 0.8, 28.9 + rise],
            [-1., 0.8, 28.6 + rise]
        ));
        if !stock {
            assert!(ray_blocked(
                &scene,
                [-4.03, 0.03, 27.33 + rise],
                [-4.03, 0.03, 26.95 + rise]
            ));
        }
    }
}

#[test]
fn authored_podium_keeps_ground_clear_and_meets_the_first_exterior_landing() {
    let source = placed("upper.prefab.json", "");
    let scene = compile_collision_with_assets(&source, 1, &assets).unwrap();
    assert!(!ray_blocked(&scene, [0., -6., 2.], [0., 4., 2.]));
    assert!(!ray_blocked(&scene, [3., -5., 2.], [3., -1., 2.]));
    assert!(ray_blocked(&scene, [3., -5., 3.8], [3., -5., 3.77]));
}

#[test]
fn the_comparison_scene_loads_the_stock_and_taller_prefabs() {
    let scene = compile_collision_with_assets(
        include_str!("../src/studiospec/fixtures/screened/variants.aml"),
        1,
        &assets,
    )
    .unwrap();
    let world = scene.manifest.game_objects.unwrap();
    assert_eq!(world.placements.len(), 2);
    assert!(world.prefabs.contains_key(STOCK));
    assert!(world.prefabs.contains_key("tall.prefab.json"));
}
