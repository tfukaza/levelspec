use std::path::Path;
use superspec_engine::{Session, compile_collision_with_assets, compile_with_assets};

const COURTYARD: &str = include_str!("../src/worldspec/fixtures/courtyard-building.aml");

fn assets(id: &str) -> Result<Vec<u8>, String> {
    let name = superspec_catalog::image_name(id).ok_or_else(|| format!("Unexpected asset {id}"))?;
    std::fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/materialspec/assets/images")
            .join(name),
    )
    .map_err(|error| error.to_string())
}

#[test]
fn city_courtyard_uses_the_shared_kit_and_keeps_authored_collision() {
    let physical = compile_collision_with_assets(COURTYARD, 1, &|_| {
        panic!("Collision-only export requested a building texture")
    })
    .unwrap();
    let visual = compile_with_assets(COURTYARD, 1, &assets).unwrap();
    assert_eq!(visual.manifest.colliders, physical.manifest.colliders);
    for edge in 0..8 {
        let part = format!("city/ring/part/kit-{edge}/");
        assert!(
            visual
                .manifest
                .meshes
                .iter()
                .any(|m| m.id.starts_with(&part)),
            "Missing kit facade {edge}"
        );
    }
    assert!(
        visual
            .manifest
            .meshes
            .iter()
            .any(|m| m.id.ends_with("/kit-roof/top"))
    );
    assert!(
        visual
            .manifest
            .meshes
            .iter()
            .any(|m| m.id.contains("/part/window-"))
    );
}

#[test]
fn failed_city_building_asset_load_recovers_in_the_same_session() {
    let source = r#"<architecture version="1" id="shop-test"><city>
      <building id="shop" position="0 0 0" floors="2" seed="4" front-trade="provisions"/>
    </city></architecture>"#;
    let session = Session::default();
    let failure = session
        .compile(source, 1, &|asset| {
            Err(format!("Deliberately missing {asset}"))
        })
        .unwrap_err();
    assert!(failure.message.contains("Deliberately missing"));
    assert_eq!(failure.source.line, 2);

    let recovered = session.compile(source, 2, &assets).unwrap();
    let fresh = Session::default().compile(source, 2, &assets).unwrap();
    assert_eq!(recovered.packet(), fresh.packet());
}

#[test]
fn lot_plan_resolves_frontage_and_floor_range_before_selecting_render_detail() {
    let source = r#"<architecture version="1" id="road-lots"><city>
      <road id="east-lane" position="14.8 10 0" heading="-90" length="12" width="4"/>
      <building id="east" position="0 0 0" seed="41" floors="2-5"/>
      <building id="quiet" position="-40 0 0" floors="2-5"/>
      <building id="reference" position="25 0 0" model="reference-corner"/>
    </city></architecture>"#;
    let read = |source: &str| {
        compile_with_assets(source, 1, &assets)
            .unwrap()
            .manifest
            .architecture
            .unwrap()
            .item_parameters
    };
    let a = read(source);
    let b = read(&source.replace("floors=\"2-5\"", "floors=\"2-5\" graphics-detail=\"2\""));
    assert_eq!(a["east"]["primaryEdge"], 1);
    assert_eq!(
        a["east"]["streets"],
        serde_json::json!([false, true, false, false])
    );
    assert_eq!(a["east"]["sharedKit"], true);
    assert_eq!(a["reference"]["seed"], 3);
    for id in ["east", "quiet"] {
        assert!((2..=5).contains(&a[id]["floors"].as_u64().unwrap()));
        let mut reduced = b[id].clone();
        assert_eq!(reduced.remove("graphicsDetail").unwrap(), 2);
        assert_eq!(a[id], reduced);
    }
    assert_ne!(a["east"]["seed"], a["quiet"]["seed"]);
    assert_eq!(a, read(source));
}

#[test]
fn ultra_household_retrofits_fit_the_projecting_street_wall() {
    let compile = |detail| {
        let aml = format!(
            r#"<architecture version="1" id="retrofits"><city>
              <building id="shop" position="0 0 0" width="11.4" depth="8" floors="6" seed="12"
                        facade="postwar" projection="overbuild" graphics-detail="{detail}" street-sides="1"
                        balconies="1:2:off;1:3:off;1:4:off;1:5:off;1:6:off"/>
            </city></architecture>"#
        );
        compile_with_assets(&aml, 1, &assets).unwrap()
    };
    let ultra = compile(3);
    let high = compile(0);
    for part in [
        "/part/window-cage/",
        "/part/sheet-window-hood/",
        "/part/rainwater-stack/",
        "/part/drain-offset/",
    ] {
        let fits_street_wall = |mesh: &superspec_model::Mesh| {
            mesh.visible
                && mesh.id.contains("/part/kit-0/")
                && mesh.id.contains(part)
                && mesh.bounds[0][1] < -0.10
                && mesh.bounds[0][0] >= 0.
                && mesh.bounds[1][0] <= 11.4
        };
        assert!(ultra.manifest.meshes.iter().any(fits_street_wall), "{part}");
        assert!(
            high.manifest
                .meshes
                .iter()
                .all(|mesh| !mesh.id.contains(part)),
            "{part}"
        );
    }
    assert_eq!(ultra.manifest.colliders, high.manifest.colliders);
}

#[test]
fn ultra_roof_equipment_is_seeded_visual_dressing() {
    let compile = |detail| {
        let aml = format!(
            r#"<architecture version="1" id="roof-details"><city>
              <building id="rounded" position="0 0 0" floors="5" seed="8" facade="verandah"
                        corner="round" graphics-detail="{detail}"/>
              <building id="elevated" position="20 0 7.52" footprint="6 0; 6 7.65; 0 7.65; 0 0"
                        floors="4" seed="5" facade="postwar" start-floor="3" projection="none" graphics-detail="{detail}"/>
              <building id="small" position="40 0 0" footprint="0 0; 2.2 0; 2.2 2.2; 0 2.2" floors="2" seed="9"
                        facade="postwar" projection="none" ground-shops="false" graphics-detail="{detail}"/>
            </city></architecture>"#
        );
        compile_with_assets(&aml, 1, &assets).unwrap()
    };
    let ultra = compile(3);
    let high = compile(0);
    assert_eq!(ultra.manifest.colliders, high.manifest.colliders);
    assert!(
        high.manifest
            .meshes
            .iter()
            .all(|m| !m.id.contains("/ultra-roof"))
    );
    for (lot, height) in [("rounded", 15.35), ("elevated", 19.52)] {
        for material in ["metal", "cable"] {
            let mesh = ultra
                .manifest
                .meshes
                .iter()
                .find(|m| m.id == format!("city/{lot}/part/ultra-roof-0/ultra-roof-0/{material}"))
                .unwrap_or_else(|| panic!("{lot} has no Ultra roof {material}"));
            assert!(mesh.bounds[0][2] >= height - 0.02, "{}", mesh.id);
            assert!(mesh.bounds[1][2] > height + 1.2, "{}", mesh.id);
        }
    }
    let plants = ultra
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.id == "city/rounded/part/ultra-roof-0/ultra-roof-0/balcony-plants")
        .expect("the rounded roof carries a plant cluster");
    assert!(plants.bounds[1][2] > 16.);
    let finish = ultra
        .manifest
        .materials
        .iter()
        .find(|material| Some(material.id.as_str()) == plants.material.as_deref())
        .expect("the plant cluster has a delivered material");
    assert_eq!(
        finish.texture.as_deref(),
        Some("superspec-material:balcony-plants.png")
    );
}
