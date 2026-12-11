use superspec_engine::{compile_collision_with_assets, validation::ray_blocked};
#[path = "support/catalog_asset.rs"]
mod support;
const ASSET: &str = "@standard/external-stair-block.prefab.json";
const VARIANTS: &str = include_str!("../src/studiospec/fixtures/external-stair/variants.aml");
fn assets(key: &str) -> Result<Vec<u8>, String> {
    match key {
        "tall.prefab.json" => Ok(include_bytes!(
            "../src/studiospec/fixtures/external-stair/tall.prefab.json"
        )
        .to_vec()),
        "upper.prefab.json" => Ok(include_bytes!(
            "../src/studiospec/fixtures/external-stair/upper.prefab.json"
        )
        .to_vec()),
        "4.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/external-stair/4.prefab.json").to_vec())
        }
        "5.prefab.json" => {
            Ok(include_bytes!("../src/studiospec/fixtures/external-stair/5.prefab.json").to_vec())
        }
        _ => support::catalog_asset(key),
    }
}
#[test]
fn transformed_collision_has_treads_clear_turns_and_an_open_roof_exit() {
    let aml = format!(
        r#"<architecture version="1" id="test" validation="premap"><object id="stair" src="{ASSET}" position="12 3 0" rotation="0 0 90"/></architecture>"#
    );
    let scene = compile_collision_with_assets(&aml, 1, &assets).unwrap();
    let world = |[x, y, z]: [f64; 3]| [12. - y, 3. + x, z];
    let blocked = |a, b| ray_blocked(&scene, world(a), world(b));
    for dx in [0., 9.53] {
        for (x, y, z) in [
            (-6.85, -8.70, 0.147),
            (-6.85, -8.40, 0.294),
            (-6.65, -7.70, 0.44),
            (-6.025, -7.67, 0.633),
            (-3.52, -7.67, 2.565),
            (-2.85, -7.17, 2.565),
            (-3.52, -6.65, 2.758),
            (-6.72, -6.67, 4.69),
            (-6.03, -7.67, 30.378),
            (-2.86, -7.17, 32.445),
            (-6.72, -7.60, 34.70),
        ] {
            assert!(
                blocked([dx + x, y, z + 0.015], [dx + x, y, z - 0.015]),
                "Missing tread at ({x}, {y}, {z})"
            );
            assert!(
                !blocked([dx + x, y, z + 0.11], [dx + x, y, z + 0.025]),
                "Blocked above tread at ({x}, {y}, {z})"
            );
        }
        assert!(!blocked([dx - 2.87, -7.65, 3.25], [dx - 2.87, -6.6, 3.25]));
        assert!(!blocked([dx - 6.7, -7., 35.53], [dx - 6.7, -5.8, 35.53]));
    }
    assert!(blocked([0., -3.2, 35.76], [0., -2.87, 35.76]));
    assert!(blocked([0.5, -6.5, 1.35], [0.5, -6.05, 1.35]));
    assert!(blocked([-2.4, -6.6, 1.40], [-2.4, -6.3, 1.40]));
    assert!(blocked([-8.0, -1.0, 0.75], [-7.62, -1.0, 0.75]));
    assert!(blocked([-8.0, -1.0, 2.8], [-7.62, -1.0, 2.8]));
}

#[test]
fn manual_podium_preserves_a_passable_entry_and_the_roof_remix_fits_its_own_clearance() {
    let mut scene = compile_collision_with_assets(VARIANTS, 1, &assets).unwrap();
    assert!(!ray_blocked(
        &scene,
        [44.52, -8., 1.52],
        [44.52, -3.38, 1.52]
    ));
    assert!(ray_blocked(&scene, [42., -7., 1.52], [42., -5.9, 1.52]));
    superspec_engine::validation::audit(&mut scene, &|| false).unwrap();
    let report = scene.manifest.validation.as_ref().unwrap();
    assert_eq!(report.routes[0].verified_routes, 1);
    assert!(report.diagnostics.is_empty(), "{:?}", report.diagnostics);
    let theta = -9_f64.to_radians();
    let world = |x: f64, y: f64, z| {
        [
            23. + x * theta.cos() - y * theta.sin(),
            x * theta.sin() + y * theta.cos(),
            z,
        ]
    };
    assert!(ray_blocked(
        &scene,
        world(-6.24, -3.75, 48.1),
        world(-6.24, -3.75, 47.53)
    ));
    assert!(!ray_blocked(
        &scene,
        world(-5.2, -2.4, 49.2),
        world(-5.2, -2.4, 47.5)
    ));
    assert!(ray_blocked(
        &scene,
        world(-5.2, 0.1, 49.2),
        world(-5.2, 0.1, 47.5)
    ));
}

#[test]
fn stair_course_exports_with_multiple_placement_transforms() {
    let aml = String::from(
        r#"<architecture version="1" id="stair-batch-placements" validation="premap">
          <object id="stair" src="4.prefab.json"/>
          <group id="scaled-placement" position="14.65 14.5 8.5" rotation="0 0 90" scale="0.65 0.65 0.65">
            <object id="stair-scaled" src="4.prefab.json"/>
          </group>
        </architecture>"#,
    );
    let packet = superspec_engine::Session::default()
        .compile_draft(&aml, 1, &assets, &|| false)
        .unwrap();
    for (role, local_positions) in [
        (
            "upper-stair-course",
            &[[0., 0., 4.25], [0., 0., 8.5], [0., 0., 12.75]][..],
        ),
        (
            "upper-envelope-course",
            &[
                [0., 0., 3.02],
                [0., 0., 7.27],
                [0., 0., 11.52],
                [0., 0., 15.77],
            ][..],
        ),
        ("ground-stair-approach", &[[0., 0., 0.], [9.53, 0., 0.]][..]),
    ] {
        let find_batch = |id| {
            packet
                .manifest
                .batches
                .iter()
                .find(|batch| batch.object_id == format!("{id}/__root/{role}/visual"))
                .unwrap_or_else(|| panic!("No shared batch for {id}/__root/{role}/visual"))
        };
        let stock = find_batch("stair");
        let scaled = find_batch("stair-scaled");
        assert_eq!(scaled.mesh_artifact_id, stock.mesh_artifact_id);
        for (batch, scale, origin, quarter_turn) in [
            (stock, 1., [0.; 3], false),
            (scaled, 0.65, [14.65, 14.5, 8.5], true),
        ] {
            assert_eq!(batch.instance_count as usize, local_positions.len());
            let placements = packet.batches.view(batch).placements;
            for (placement, &[x, y, z]) in placements
                .chunks_exact(superspec_model::batches::PLACEMENT_FLOATS)
                .zip(local_positions)
            {
                let (x, y) = if quarter_turn { (-y, x) } else { (x, y) };
                for (axis, offset) in [x, y, z].into_iter().enumerate() {
                    let expected = origin[axis] + offset * scale;
                    assert!((placement[axis] - expected).abs() < 0.0001);
                }
                assert_eq!(&placement[7..10], &[scale; 3]);
                let half_yaw = if quarter_turn {
                    std::f32::consts::FRAC_PI_4
                } else {
                    0.
                };
                assert!((placement[5] - half_yaw.sin()).abs() < 0.0001);
                assert!((placement[6] - half_yaw.cos()).abs() < 0.0001);
            }
        }
    }
}

#[test]
fn fifteen_buildings_preserve_separate_infill_and_two_bank_reuse() {
    let buildings = (0..15)
        .map(|index| {
            let key = ["5.prefab.json", ASSET, "tall.prefab.json"][index % 3];
            let x = index % 5 * 22;
            let y = index / 5 * 22;
            let yaw = index % 4 * 90;
            format!(
                r#"<object id="stair-{index}" src="{key}" position="{x} {y} 0" rotation="0 0 {yaw}"/>"#
            )
        })
        .collect::<String>();
    let aml = format!(
        r#"<architecture version="1" id="repeated-stairs" validation="premap">{buildings}</architecture>"#
    );
    let packet = superspec_engine::Session::default()
        .compile_draft(&aml, 1, &assets, &|| false)
        .unwrap();
    let roof_artifacts = |index| {
        packet
            .manifest
            .batches
            .iter()
            .filter(|batch| {
                batch.object_id == format!("stair-{index}/__root/roof-riser-collar/visual")
                    && batch.instance_count == 1
            })
            .map(|batch| batch.mesh_artifact_id.as_str())
            .collect::<std::collections::BTreeSet<_>>()
    };
    let stock_roof_artifacts = roof_artifacts(0);
    assert!(!stock_roof_artifacts.is_empty());
    for index in 0..15 {
        assert!(packet.manifest.batches.iter().any(|batch| batch.object_id
            == format!("stair-{index}/__root/ground-stair-approach/visual")
            && batch.instance_count == 2));
        assert_eq!(roof_artifacts(index), stock_roof_artifacts);
    }
}
