use superspec_engine::{compile_collision_with_assets, validation::ray_blocked};
#[path = "support/catalog_asset.rs"]
mod support;
const STOCK: &str = "@standard/tokyo-office/narrow-stepped-midrise.prefab.json";
const VARIANTS: &str = include_str!("../src/studiospec/fixtures/narrow/variants.aml");
fn assets(key: &str) -> Result<Vec<u8>, String> {
    match key {
        "tall.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/narrow/tall.prefab.json").to_vec())
        }
        "upper.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/narrow/upper.prefab.json").to_vec())
        }
        _ => support::catalog_asset(key),
    }
}
fn building(key: &str, attributes: &str) -> String {
    format!(
        r#"<architecture version="1" id="test" validation="premap"><object id="narrow" src="{key}" {attributes}/></architecture>"#
    )
}
#[test]
fn stock_entry_has_seated_treads_and_closes_at_the_glass() {
    let aml = building(STOCK, r#"position="8 2 0" rotation="0 0 90""#);
    let scene = compile_collision_with_assets(&aml, 1, &assets).unwrap();
    let world = |[x, y, z]: [f64; 3]| [8. - y, 2. + x, z];
    let blocked = |from, to| ray_blocked(&scene, world(from), world(to));
    for (y, z) in [(-6., 0.19), (-5.73, 0.341), (-5.38, 0.49), (-4.80, 0.49)] {
        assert!(!blocked([2.53, y, z + 0.10], [2.53, y, z + 0.01]));
        assert!(blocked([2.53, y, z + 0.01], [2.53, y, z - 0.01]));
    }
    assert!(!blocked([2.53, -6.7, 1.6], [2.53, -5.17, 1.6]));
    assert!(blocked([2.53, -5.17, 1.6], [2.53, -4.9, 1.6]));
    assert!(!blocked([2.53, -4.9, 1.6], [2.53, -3.3, 1.6]));
    assert!(blocked([2.53, -3.3, 1.6], [2.53, -2.9, 1.6]));
    assert!(blocked([4.17, -5.968, 0.8], [4.34, -5.968, 0.8]));
    assert!(!blocked([-6.9, 3.7, 1.4], [-6.52, 3.7, 1.4]));
    assert!(blocked([-6.52, 3.7, 1.4], [-6.38, 3.7, 1.4]));
    assert!(!blocked([-4.1, 5.5, 1.4], [-4.1, 5.17, 1.4]));
    assert!(blocked([-4.1, 5.17, 1.4], [-4.1, 5.06, 1.4]));
}

#[test]
fn authored_ground_keeps_its_open_entry_below_the_upper_shell() {
    let mut scene = compile_collision_with_assets(VARIANTS, 1, &assets).unwrap();
    assert!(!ray_blocked(&scene, [42.55, -6., 1.4], [42.55, -3.8, 1.4]));
    assert!(ray_blocked(&scene, [40.5, -6., 1.4], [40.5, -3.8, 1.4]));
    assert!(ray_blocked(&scene, [42.55, -6., 4.0], [42.55, -3.8, 4.0]));
    superspec_engine::validation::audit(&mut scene, &|| false).unwrap();
    let report = scene.manifest.validation.as_ref().unwrap();
    assert_eq!(report.routes.len(), 1);
    assert_eq!(report.routes[0].verified_routes, 1);
    let draft = superspec_engine::Session::default()
        .compile_draft(VARIANTS, 1, &assets, &|| false)
        .unwrap();
    for id in ["y2k-reception", "y2k-west-lights", "y2k-east-lights"] {
        let prefix = format!("{id}/");
        assert!(
            draft.manifest.meshes.iter().any(|mesh| mesh.visible
                && (mesh.object_id == id || mesh.object_id.starts_with(&prefix))),
            "Missing {id}"
        );
    }
    let lighting = draft.manifest.lighting.unwrap();
    assert_eq!(
        lighting
            .lights
            .iter()
            .filter(|light| light.id.starts_with("y2k-light-"))
            .count(),
        4
    );
}

#[test]
fn alternate_vent_uses_its_own_clearance() {
    for (key, is_stock, rise) in [(STOCK, true, 0.), ("tall.prefab.json", false, 9.6)] {
        let aml = building(key, "");
        let scene = compile_collision_with_assets(&aml, 1, &assets).unwrap();
        assert_eq!(
            ray_blocked(&scene, [3., 2., 33.4 + rise], [3., 2., 31.24 + rise]),
            is_stock
        );
        assert!(ray_blocked(
            &scene,
            [1.94, 0.65, 33.4 + rise],
            [1.94, 0.65, 31.24 + rise]
        ));
    }
}

#[test]
fn window_courses_use_multi_instance_render_batches() {
    let aml = building(STOCK, r#"position="8 2 0" rotation="0 0 90""#);
    let packet = superspec_engine::Session::default()
        .compile_draft(&aml, 1, &assets, &|| false)
        .unwrap();
    let mut batches = packet
        .manifest
        .batches
        .iter()
        .filter(|batch| {
            batch.object_id == "narrow/__root/upper-course/visual" && batch.instance_count == 8
        })
        .peekable();
    assert!(batches.peek().is_some(), "Window courses were not batched");
    for batch in batches {
        let placements = packet.batches.view(batch).placements;
        for (index, placement) in placements
            .chunks_exact(superspec_model::batches::PLACEMENT_FLOATS)
            .enumerate()
        {
            assert_eq!(&placement[..2], &placements[..2]);
            assert!((placement[2] - placements[2] - index as f32 * 3.2).abs() < 0.001);
        }
    }
}
