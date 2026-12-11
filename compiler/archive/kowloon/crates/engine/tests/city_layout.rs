use superspec_engine::{compile, compile_collision_with_assets, compile_with_assets};

fn compile_stocked_city(aml: &str) -> superspec_engine::Scene {
    let advertised: std::collections::BTreeSet<String> = superspec_engine::library_assets(aml)
        .unwrap()
        .into_iter()
        .collect();
    compile_with_assets(aml, 1, &|id| {
        assert!(advertised.contains(id), "Missing city dependency: {id}");
        let name = superspec_catalog::image_name(id).expect("shipped stock texture");
        std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src/materialspec/assets/images")
                .join(name),
        )
        .map_err(|e| e.to_string())
    })
    .unwrap()
}

#[test]
fn an_added_fixture_keeps_the_profileless_city_rig() {
    let source = r#"<architecture version="1" id="city-rig"><city>
      <pipe-run id="service" position="0 0 0" points="0 0 2; 4 0 2"/>
    </city></architecture>"#;
    let before = compile_stocked_city(source).manifest;
    let with_fixture = source.replace(
        "</architecture>",
        r#"
      <box id="ceiling" position="1 1 3" anchor="bottom-center"
           width="1" depth="0.5" height="0.06" collidable="false" lighting-fixture="runtime"/>
    </architecture>"#,
    );
    let after = compile_stocked_city(&with_fixture).manifest;
    let mut lighting = after.lighting.unwrap();
    let index = lighting
        .lights
        .iter()
        .position(|light| light.id == "fixture-ceiling")
        .unwrap();
    let fixture = lighting.lights.remove(index);
    assert_eq!(fixture.runtime, Some(true));
    assert_eq!(fixture.aim, Some([0., 0., -1.]));
    assert_eq!(lighting, before.lighting.unwrap());
    assert_eq!(after.style, before.style);
}

#[test]
fn service_runs_follow_vertical_and_horizontal_legs() {
    let aml = r#"<architecture version="1" id="services"><city>
      <pipe-run id="riser" position="1 0 2" points="0 0 0; 0 0 2; 4 0 2" supports="-0.25 0 0; 0 0 0.25"/>
      <duct-run id="supply" position="1 0 2" points="0 0 0; 0 0 2; 4 0 2; 4 2 2"/>
    </city></architecture>"#;
    let scene = compile_stocked_city(aml);
    for (owner, skin) in [
        ("city/riser", "builtin:wall-rust"),
        ("city/supply", "builtin:galvanized-duct"),
    ] {
        let body = scene
            .manifest
            .meshes
            .iter()
            .find(|m| {
                m.object_id == owner
                    && m.material.as_deref() == Some(skin)
                    && m.bounds[1][0] - m.bounds[0][0] > 3.
            })
            .unwrap();
        assert!(body.bounds[0][2] <= 2.001 && body.bounds[1][2] >= 4.);
        assert!(
            scene
                .manifest
                .meshes
                .iter()
                .any(|m| m.object_id == owner && m.material.as_deref() == Some("builtin:metal"))
        );
    }
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn ceiling_girder_seats_its_plates_and_braces_at_both_ends() {
    for length in [1.6, 6.3] {
        let scene = compile_stocked_city(&format!(
            r#"<architecture version="1" id="girder"><city>
              <ceiling-girder id="span" position="0 0 0" length="{length}"/>
            </city></architecture>"#
        ));
        let meshes = &scene.manifest.meshes;
        for (name, x) in [("bearing-0", 0.), ("bearing-1", length - 0.018)] {
            let mut bounds = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
            for mesh in meshes.iter().filter(|m| m.id.contains(name)) {
                for axis in 0..3 {
                    bounds[0][axis] = bounds[0][axis].min(mesh.bounds[0][axis]);
                    bounds[1][axis] = bounds[1][axis].max(mesh.bounds[1][axis]);
                }
            }
            for (actual, expected) in
                bounds
                    .iter()
                    .flatten()
                    .zip([x, -0.115, -0.58, x + 0.018, 0.115, 0.])
            {
                assert!(
                    (actual - expected).abs() < 0.0001,
                    "{name}: {actual} vs {expected}"
                );
            }
        }
        for (name, x) in [("knee-0", 0.), ("knee-1", length - 0.65)] {
            let knee = meshes
                .iter()
                .find(|m| m.id.contains(name) && m.id.ends_with("/body"))
                .unwrap();
            assert!(knee.bounds[0][0] >= x && knee.bounds[1][0] <= x + 0.65);
            assert!(knee.bounds[0][2] < -0.52 && knee.bounds[1][2] >= -0.20);
        }
        assert!(meshes.iter().any(|m| m.id.contains("/web/")));
        assert!(scene.manifest.colliders.is_empty());
    }
}

#[test]
fn ceiling_girder_hangers_reach_only_the_surveyed_soffit_stations() {
    let aml = r#"<architecture version="1" id="hung"><city>
        <ceiling-girder id="hung" position="0 0 0" length="9"
            soffitGap="0.23" hangerStations="2.25 0 0; 4.5 0 0; 6.75 0 0"/>
        <ceiling-girder id="flush" position="0 3 0" length="9"/>
    </city></architecture>"#;
    let scene = compile_stocked_city(aml);
    let meshes = &scene.manifest.meshes;
    for (i, station) in [2.25, 4.5, 6.75].into_iter().enumerate() {
        let id = format!("soffit-foot-{i}/top");
        let foot = meshes.iter().find(|m| m.id.ends_with(&id)).unwrap();
        assert!((foot.bounds[0][2] - 0.23).abs() < 1e-5);
        assert!((foot.bounds[1][2] - 0.23).abs() < 1e-5);
        assert!((foot.bounds[0][0] + foot.bounds[1][0] - 2. * station).abs() < 1e-5);
        for side in 0..2 {
            let id = format!("hanger-strap-{i}-{side}/side");
            let strap = meshes.iter().find(|m| m.id.ends_with(&id)).unwrap();
            assert!((strap.bounds[0][2] - 0.012).abs() < 1e-5);
            assert!((strap.bounds[1][2] - 0.218).abs() < 1e-5);
        }
    }
    assert!(
        !meshes
            .iter()
            .any(|m| m.object_id == "city/flush" && m.bounds[1][2] > 0.00001)
    );
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn extraction_grille_recesses_the_blades_between_the_backer_and_rim() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="extraction"><city>
      <wall-extraction-grille id="grille" position="0 0 0"/>
    </city></architecture>"#,
    );
    let part = |name: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.object_id == "city/grille" && mesh.id.ends_with(name))
            .unwrap()
    };
    let blades = part("/blades");
    let frame = part("/frame");
    assert!(part("/seal").bounds[1][1].abs() < 1e-6);
    assert!(frame.bounds[0][1] < blades.bounds[0][1] - 0.005);
    assert!(part("/well").bounds[1][1] > blades.bounds[1][1] + 0.008);
    assert!((blades.bounds[1][0] - blades.bounds[0][0] - 0.596).abs() < 1e-5);
    assert_eq!(
        frame.material.as_deref(),
        Some("builtin:extraction-grille-frame")
    );
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn passage_drain_keeps_the_authored_castings_and_floor_collision() {
    let aml = r#"<architecture version="1" id="drain">
        <box id="floor" position="-6 -4 -0.2" width="4" depth="2" height="0.2" collidable="true"/>
        <city><passage-drain id="grate" position="-5.4 -3.234 0" modules="3"
            module-length="0.8" bed-width="0.224"/></city>
    </architecture>"#;
    let scene = compile_stocked_city(aml);
    assert!(scene.manifest.success);
    for (slot, material, triangles) in [
        ("bedding", "builtin:drain-bedding-mortar", 166),
        ("trough", "builtin:drain-trough-shadow", 10),
        ("frame", "builtin:drain-dark-iron", 40),
        ("iron", "builtin:aged-cast-iron", 2010),
        ("worn", "builtin:worn-cast-iron", 792),
    ] {
        let mesh = scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.object_id == "city/grate" && mesh.id.rsplit('/').next() == Some(slot))
            .expect("the floor fitting has a visible material partition");
        assert_eq!(mesh.index_count / 3, triangles);
        assert_eq!(mesh.material.as_deref(), Some(material));
        assert!(mesh.visible && !scene.manifest.colliders.contains(&mesh.id));
    }
    let collision = compile_collision_with_assets(aml, 1, &|id| Err(id.to_owned())).unwrap();
    assert_eq!(collision.manifest.colliders, scene.manifest.colliders);
    assert!(!collision.manifest.colliders.is_empty());
    let iron = scene
        .manifest
        .materials
        .iter()
        .find(|m| m.id == "builtin:aged-cast-iron")
        .unwrap();
    assert_eq!(iron.emissive_factor, Some([0.145, 0.14, 0.13]));
    assert_eq!(iron.normal_scale, Some(0.75));
    assert_eq!(iron.companions().len(), 4);
}

#[test]
fn sign_lamp_faces_outward_with_a_recessed_optic_and_wall_contact() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="passage"><city>
      <passage-sign-lamp id="sign-light" position="0 0 2.2"/>
    </city></architecture>"#,
    );
    let part = |name: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.object_id == "city/sign-light" && mesh.id.ends_with(name))
            .unwrap()
    };
    let plate = part("/backplate");
    let hood = part("/hood");
    let lens = part("/glass");
    assert!(plate.bounds[1][1].abs() < 1e-5);
    assert!(plate.bounds[1][0] - plate.bounds[0][0] > 0.44);
    assert!(hood.bounds[0][1] < lens.bounds[0][1] - 0.02);
    assert!(lens.bounds[0][2] < 2.15 && lens.bounds[0][2] > 2.12);
    assert_eq!(lens.material.as_deref(), Some("builtin:sign-lamp-opal"));
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn ceiling_fixtures_hang_below_the_mount_and_keep_the_guard_outside_the_glass() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="ceiling"><city>
      <ceiling-bulkhead id="cage" position="0 0 3"/>
      <ceiling-twin-strip id="strip" position="2 0 3" length="1.5"/>
    </city></architecture>"#,
    );
    let meshes = &scene.manifest.meshes;
    assert!(meshes.iter().all(|m| m.bounds[1][2] <= 3.0001));
    let dome = meshes
        .iter()
        .filter(|m| {
            m.object_id == "city/cage"
                && m.material.as_deref() == Some("builtin:bulkhead-prismatic-glass")
        })
        .map(|m| m.bounds[0][2])
        .reduce(f64::min)
        .expect("bulkhead lens");
    assert!(meshes.iter().any(|m| m.object_id == "city/cage"
        && m.material.as_deref() == Some("builtin:fixture-enamel")
        && m.bounds[0][2] < dome - 0.01));
    let tubes: Vec<_> = meshes
        .iter()
        .filter(|m| {
            m.object_id == "city/strip" && m.material.as_deref() == Some("builtin:opal-diffuser")
        })
        .collect();
    assert_eq!(tubes.len(), 2);
    assert!(
        tubes
            .iter()
            .all(|m| (m.bounds[1][0] - m.bounds[0][0] - 1.44).abs() < 0.001)
    );
    assert!(tubes.iter().any(|m| m.bounds[1][1] < 0.) && tubes.iter().any(|m| m.bounds[0][1] > 0.));
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn procedural_wall_dresses_an_existing_collider_without_changing_it() {
    let base = r#"<architecture version="1" id="wall">
      <box id="brush" position="2 3 0" width="0.5" depth="4" height="2.5" visible="false"/>
    </architecture>"#;
    let aml = base.replace(
        "</architecture>",
        r#"<city>
          <procedural-wall id="dressed" position="2.5 3 0" heading="90" width="4" depth="0.5" height="2.5" seed="7"/>
          <procedural-wall id="plain" position="8 3 0" width="4" depth="0.5" height="2.5" dressing="false"/>
        </city></architecture>"#,
    );
    let scene = compile_stocked_city(&aml);
    let material_for = |owner: &str, material: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.object_id == owner && mesh.material.as_deref() == Some(material))
    };
    let concrete = material_for("city/dressed", "builtin:concrete").unwrap();
    for (value, expected) in concrete
        .bounds
        .iter()
        .flatten()
        .zip([2., 3., 0., 2.5, 7., 2.5])
    {
        assert!((value - expected).abs() < 1e-5);
    }
    assert!(material_for("city/dressed", "builtin:wall-posters").is_some());
    assert!(material_for("city/plain", "builtin:wall-posters").is_none());
    assert!(
        scene
            .manifest
            .assets
            .iter()
            .any(|asset| asset.id == "superspec-material:posters-atlas.jpg")
    );
    let collision = compile_collision_with_assets(&aml, 1, &|_| unreachable!()).unwrap();
    let original = compile_collision_with_assets(base, 1, &|_| unreachable!()).unwrap();
    assert_eq!(collision.manifest.colliders, original.manifest.colliders);
    assert_eq!(scene.manifest.colliders, original.manifest.colliders);
}

#[test]
fn strips_and_tree_rows_follow_the_aml_and_keep_the_physical_base() {
    let aml = r#"<architecture version="1" id="block">
      <box id="ground" width="8" depth="5" height="0.1"/>
      <city>
        <road id="crossing" position="10 20 1" heading="90" length="8" width="3"/>
        <avenue id="walk" position="8 2 0.105" length="32" width="8.2"/>
        <sidewalk id="kerb" position="10 20 1.15" length="8" width="1.5"/>
        <tree id="elm" position="8 3 0.3" count="3" step="-7 0 0" scale="0.45"/>
        <lamp id="lantern" position="12 2 0.15"/>
      </city></architecture>"#;
    let scene = compile(aml, 1).unwrap();
    let meshes = &scene.manifest.meshes;
    let road = meshes
        .iter()
        .find(|m| m.object_id == "city/crossing")
        .unwrap();
    for (got, want) in road
        .bounds
        .iter()
        .flatten()
        .zip([10., 20., 0.9, 13., 28., 1.])
    {
        assert!((got - want).abs() < 1e-5, "{:?}", road.bounds);
    }
    let tree = |i| {
        scene
            .manifest
            .batches
            .iter()
            .find(|b| {
                b.object_id == format!("city/elm/{i}") && b.foliage.as_ref().unwrap().mass.is_some()
            })
            .unwrap()
    };
    for (i, x) in [(1, 8.), (2, 1.), (3, -6.)] {
        let batch = tree(i);
        assert_eq!(scene.batches.placements[batch.instance_start * 10], x);
        for level in scene
            .manifest
            .batches
            .iter()
            .filter(|b| b.object_id == batch.object_id)
        {
            let start = level.instance_start * 10;
            assert_eq!(&scene.batches.placements[start..start + 3], &[x, 3., 0.3]);
            assert_eq!(&scene.batches.placements[start + 7..start + 10], &[0.45; 3]);
        }
        assert_eq!(batch.source.line, 7);
        assert!(
            !batch
                .foliage
                .as_ref()
                .unwrap()
                .mass
                .as_ref()
                .unwrap()
                .sites
                .is_empty()
        );
    }
    let lighting = scene.manifest.lighting.as_ref().unwrap();
    assert_eq!(lighting.style.as_deref(), Some("@kowloon/illustration"));
    assert!(lighting.lights.iter().any(|light| light.casts_shadow));
    assert!(scene.manifest.batches.iter().any(|b| {
        b.object_id == "city/walk"
            && b.foliage
                .as_ref()
                .unwrap()
                .mass
                .as_ref()
                .is_some_and(|m| m.look == "sprays")
    }));
    for id in ["walk", "kerb", "lantern"] {
        assert!(meshes.iter().any(|m| m.object_id == format!("city/{id}")));
    }
    let collision = compile_collision_with_assets(aml, 1, &|_| unreachable!()).unwrap();
    assert_eq!(scene.manifest.colliders, collision.manifest.colliders);
    assert!(
        collision
            .manifest
            .meshes
            .iter()
            .all(|m| !m.object_id.starts_with("city/"))
    );
}

#[test]
fn corner_building_resolves_its_nested_item_definitions() {
    let aml = include_str!("support/corner-avenue.aml");
    let scene = compile_stocked_city(aml);
    // Leaf-site counts from the original ItemSpec avenue's lane-plants document.
    let mass = |owner: &str| {
        scene
            .manifest
            .batches
            .iter()
            .filter(|b| b.object_id == owner)
            .find_map(|b| b.foliage.as_ref()?.mass.as_ref())
            .unwrap()
    };
    for (i, sites) in [1844, 1880, 1982, 1978].into_iter().enumerate() {
        let canopy = mass(&format!("city/median/{}", i + 1));
        assert_eq!(
            (canopy.look.as_str(), canopy.sites.len()),
            ("leaves", sites)
        );
    }
    assert_eq!(mass("city/understory/1").sites.len(), 608);
    let bed = mass("city/promenade");
    assert_eq!((bed.look.as_str(), bed.sites.len()), ("sprays", 52194));
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id == "city/corner" && m.bounds[1][2] > 5.)
    );
}

#[test]
fn bad_rows_fail_at_the_placement_and_can_be_corrected() {
    let bad = "<architecture version=\"1\" id=\"block\"><city>\n<tree id=\"row\" count=\"3\" position=\"0 0 0\"/></city></architecture>";
    let error = superspec_profiles::parse(bad).unwrap_err();
    assert_eq!((error.code, error.source.line), ("AML_CITY", 2));
    let good = bad.replace("count=", "step=\"2 0 0\" count=");
    let parsed = superspec_profiles::parse(&good).unwrap();
    let serialized = superspec_profiles::serialize(&parsed).unwrap();
    assert!(serialized.contains("step=\"2 0 0\""));
    assert!(superspec_profiles::parse(&good.replace("count=\"3", "count=\"1025")).is_err());
}

#[test]
fn grass_field_loads_the_local_companion_once_for_a_row() {
    let aml = r#"<architecture version="1" id="beds"><city>
        <grass-field id="court" src="planting/court.glb" position="1 2 3" count="2" step="4 0 0"/>
      </city></architecture>"#;
    let reads = std::cell::Cell::new(0);
    let scene = compile_with_assets(aml, 1, &|path| {
        assert_eq!(path, "planting/court.glb");
        reads.set(reads.get() + 1);
        Ok(include_bytes!("fixtures/weed-underpainting/legacy.glb").to_vec())
    })
    .unwrap();
    assert_eq!(reads.get(), 1);
    let [first, second] = scene.manifest.meshes.as_slice() else {
        panic!("two placed meshes")
    };
    assert!((second.bounds[0][0] - first.bounds[0][0] - 4.).abs() < 1e-5);
    assert_eq!(second.material, first.material);
    assert!(scene.manifest.colliders.is_empty());
    assert!(compile(aml, 1).unwrap_err().message.contains("court.glb"));
    let invalid = aml.replace("planting/court.glb", "../court.glb");
    assert_eq!(compile(&invalid, 1).unwrap_err().code, "AML_CITY");
}

#[test]
fn weed_rows_preserve_metric_roots_scale_and_heading() {
    let aml = r#"<architecture version="1" id="weeds"><city>
      <weed id="local" position="0 0 0"/>
      <weed id="row" position="7 2 1" heading="90" scale="0.5" count="2" step="3 0 0"/>
    </city></architecture>"#;
    let scene = compile(aml, 1).unwrap();
    let bounds = |owner: &str| {
        let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for mesh in scene
            .manifest
            .meshes
            .iter()
            .filter(|m| m.object_id == owner)
        {
            for k in 0..3 {
                low[k] = low[k].min(mesh.bounds[0][k]);
                high[k] = high[k].max(mesh.bounds[1][k]);
            }
        }
        assert!(low[0].is_finite(), "{owner}");
        (low, high)
    };
    let (low, high) = bounds("city/local");
    for (id, x) in [("city/row/1", 7.), ("city/row/2", 10.)] {
        let (a, b) = bounds(id);
        let min = [x - 0.5 * high[1], 2. + 0.5 * low[0], 1. + 0.5 * low[2]];
        let max = [x - 0.5 * low[1], 2. + 0.5 * high[0], 1. + 0.5 * high[2]];
        for k in 0..3 {
            assert!((a[k] - min[k]).abs() < 1e-5 && (b[k] - max[k]).abs() < 1e-5);
        }
    }
    assert!(scene.manifest.colliders.is_empty());
    assert_eq!(
        scene.manifest.meshes.len(),
        6,
        "paint and blades on each root"
    );
    assert_eq!(
        scene.manifest.assets.len(),
        2,
        "shared pigment and leaf normals"
    );
    let clusters: Vec<_> = scene
        .manifest
        .meshes
        .iter()
        .filter(|m| m.id.contains("/underpainting/"))
        .collect();
    assert_eq!(clusters.len(), 3);
    for mesh in clusters {
        let material = scene
            .manifest
            .materials
            .iter()
            .find(|m| Some(&m.id) == mesh.material.as_ref())
            .unwrap();
        assert_ne!(material.texture, material.normal_texture);
        assert_eq!(material.normal_scale, Some(0.56));
        for texture in [&material.texture, &material.normal_texture] {
            assert!(
                scene
                    .manifest
                    .assets
                    .iter()
                    .any(|a| Some(&a.id) == texture.as_ref())
            );
        }
        let tangents = &scene.manifest.mesh_tangents[&mesh.id];
        assert_eq!(tangents.len(), mesh.vertex_count);
        assert!(tangents.iter().all(|t| t[3].abs() == 1.));
    }
}

#[test]
fn row_ids_and_dimensions_are_checked_before_rendering() {
    for body in [
        r#"<tree id="a" position="0 0 0" count="2" step="4 0 0"/><lamp id="a/1" position="3 0 0"/>"#,
        r#"<avenue id="narrow" width="1" position="0 0 0"/>"#,
    ] {
        let aml =
            format!(r#"<architecture version="1" id="test"><city>{body}</city></architecture>"#);
        let e = compile_collision_with_assets(&aml, 0, &|_| unreachable!()).unwrap_err();
        assert_eq!(e.code, "AML_CITY");
    }
}

#[test]
fn legacy_four_storey_lots_keep_their_distinct_fitted_frontages() {
    for (seed, width, corners, fronts) in [(8, 14, true, 2), (9, 6, false, 1)] {
        let aml = format!(
            r#"<architecture version="1" id="test"><city>
          <building id="lot" position="0 0 0" floors="4" seed="{seed}" width="{width}" depth="6" facade-kit="legacy"/>
        </city></architecture>"#
        );
        let scene = compile_stocked_city(&aml);
        let meshes = &scene.manifest.meshes;
        let part = |path: &str| meshes.iter().any(|m| m.id.contains(path));
        assert_eq!(part("/part/cornerSign-"), corners);
        assert!(part("/part/streetSign-0/"));
        assert_eq!(part("/part/streetSign-1/"), fronts == 2);
        assert!(part("/lettering"));
        // The rear edge spans the authored width, independently of shop fittings and overhangs.
        assert!(meshes.iter().any(|m| m.id.contains("/part/side-2/")
            && m.bounds[1][0] - m.bounds[0][0] >= width as f64 - 0.75));
    }
}

#[test]
fn roast_frontage_uses_the_food_atlas_behind_clear_display_glass() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="market"><city>
        <building id="restaurant" position="0 0 0" floors="4" seed="4" facade-kit="legacy" front-trade="roast"/>
    </city></architecture>"#,
    );
    let bay = "/side-0/part/ground/ground/part/shop-0/shop-0/";
    for material in [
        "builtin:restaurant-food",
        "builtin:restaurant-tiles",
        "builtin:kitchen-metal",
        "builtin:kitchen-worktop",
        "builtin:display-glass",
        "builtin:market-hero-props",
    ] {
        assert!(
            scene
                .manifest
                .meshes
                .iter()
                .any(|mesh| mesh.id.contains(bay) && mesh.material.as_deref() == Some(material)),
            "{material}"
        );
    }
    assert!(
        !scene
            .manifest
            .meshes
            .iter()
            .any(|m| m.id.contains(bay) && m.id.contains("/part/stock/"))
    );
    let glass = scene
        .manifest
        .materials
        .iter()
        .find(|m| m.id == "builtin:display-glass")
        .unwrap();
    assert_eq!(glass.opacity, Some(0.055));
}

#[test]
fn invalid_city_lots_fail_at_the_building() {
    for attrs in [
        r#"footprint="0 0; 0 7; 9 7; 10 0""#,
        r#"footprint="0 0; 10 7; 10 0; 0 7""#,
        r#"footprint="0 0; 10 0""#,
        r#"footprint="0 0; 10 0; 10 0; 0 7""#,
        r#"footprint="0 0; 10 0; 9 7; 0 7" width="10""#,
        r#"footprint="0 0; 10 0; 9 7; 0 7" model="reference-corner""#,
        r#"depth="5.9""#,
        r#"width="14.1""#,
        r#"seed="100001""#,
        r#"seed="-1""#,
        r#"model="reference-corner" floors="8""#,
        r#"front-trade="unknown""#,
        r#"facade="unknown""#,
        r#"facade="shophouse" facade-kit="unknown""#,
        r#"facade="shophouse" facade-kit="legacy" projection="cantilever""#,
        r#"facade="shophouse" facade-kit="shared" projection="unknown""#,
        r#"model="reference-corner" facade="postwar""#,
        r#"start-floor="0""#,
        r#"floors="5-2""#,
        r#"floors="2-13""#,
        r#"model="reference-corner" floors="3-4""#,
    ] {
        let aml = format!(
            "<architecture version=\"1\" id=\"test\"><city>\n<building id=\"lot\" position=\"0 0 0\" {attrs}/></city></architecture>"
        );
        let err = superspec_profiles::parse(&aml).unwrap_err();
        assert_eq!((err.code, err.source.line), ("AML_CITY", 2));
    }
}

#[test]
fn shared_facade_wall_tints_share_catalog_maps() {
    let scene = compile_stocked_city(
        r##"<architecture version="1" id="kit"><city>
          <building id="house" position="0 0 0" floors="2" graphics-detail="2" facade="shophouse" paint="#c88a76"/>
          <building id="block" position="11 0 0" floors="2" graphics-detail="2" facade="postwar" facade-kit="shared" paint="#93b5b7"/>
          <building id="legacy" position="22 0 0" floors="2" graphics-detail="2" facade="shophouse" facade-kit="legacy"/>
        </city></architecture>"##,
    );
    for (owner, color) in [("city/house", "#c88a76"), ("city/block", "#93b5b7")] {
        let id = format!("builtin:render-weathered-tint-{}", &color[1..]);
        let finish = scene
            .manifest
            .materials
            .iter()
            .find(|mat| mat.id == id)
            .unwrap();
        assert_eq!(finish.color, color);
        assert_eq!(
            finish.texture.as_deref(),
            Some("superspec-material:concrete-shared.png")
        );
        assert_eq!(
            finish.normal_texture.as_deref(),
            Some("superspec-material:concrete-shared-normal.png")
        );
        assert!(scene.manifest.meshes.iter().any(|mesh| {
            mesh.object_id == owner && mesh.visible && mesh.material.as_ref() == Some(&id)
        }));
        assert!(scene.manifest.meshes.iter().any(|mesh| {
            mesh.object_id == owner
                && mesh.id.contains("/wall-bay-")
                && mesh.material.as_deref() == Some("builtin:display-glass")
        }));
    }
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .any(|mesh| mesh.object_id == "city/legacy")
    );
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .all(|mesh| { mesh.object_id != "city/legacy" || !mesh.id.contains("/kit-0/") })
    );
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn shared_facade_dressing_uses_the_shipped_atlases_only_at_medium() {
    let city = |detail| {
        format!(
            r##"<architecture version="1" id="signs"><city>
              <building id="shop" position="0 0 0" floors="3" seed="9"
                        graphics-detail="{detail}" facade="shophouse" paint="#c88a76" projection="none"/>
            </city></architecture>"##
        )
    };
    let sign_parts = [
        "/part/kit-shop-fascia-",
        "/part/kit-upper-plaque-",
        "/part/kit-hanging-board-",
    ];
    let lettering = "superspec-material:lettering.png";
    let posters = "superspec-material:posters-atlas.jpg";
    for detail in 0..=2 {
        let aml = city(detail);
        let assets: Vec<String> = superspec_engine::library_assets(&aml)
            .unwrap()
            .into_iter()
            .collect();
        for id in [
            lettering,
            posters,
            "superspec-material:building-plaster-plain.png",
        ] {
            assert_eq!(assets.iter().any(|asset| asset == id), detail == 0, "{id}");
        }
        let scene = compile_stocked_city(&aml);
        let finish = scene
            .manifest
            .materials
            .iter()
            .find(|material| material.id == "builtin:lettering");
        let notices = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.id.contains("/part/street-notices-"))
            .collect::<Vec<_>>();
        let patches = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.id.contains("/part/spandrel-patch/"))
            .collect::<Vec<_>>();
        if detail == 0 {
            let finish = finish.unwrap();
            assert_eq!(finish.texture.as_deref(), Some(lettering));
            assert_eq!(finish.alpha_cutoff, Some(0.5));
            assert!(scene.manifest.materials.iter().any(|material| {
                material.id == "builtin:plaster-tint-c88a76"
                    && material.texture.as_deref()
                        == Some("superspec-material:building-plaster-plain.png")
            }));
            for part in sign_parts {
                assert!(
                    scene.manifest.meshes.iter().any(|mesh| {
                        mesh.id.contains(part)
                            && mesh.id.ends_with("/lettering")
                            && mesh.visible
                            && mesh.material.as_deref() == Some("builtin:lettering")
                    }),
                    "missing atlas lettering on {part}"
                );
            }
            assert_eq!(notices.len(), 2, "three shop bays have two internal piers");
            for (index, x) in [3.4, 6.4].into_iter().enumerate() {
                let notice = notices
                    .iter()
                    .find(|mesh| mesh.id.contains(&format!("/part/street-notices-{index}/")))
                    .unwrap();
                assert!(notice.visible);
                assert_eq!(notice.material.as_deref(), Some("builtin:wall-posters"));
                assert!(notice.bounds[0][0] >= x - 0.20 && notice.bounds[1][0] <= x + 0.20);
                assert!(notice.bounds[1][1] < 0.0 && notice.bounds[1][2] < 2.45);
            }
            assert!(!patches.is_empty());
            for patch in patches {
                let z = (patch.bounds[1][2] - 3.35).rem_euclid(3.0);
                assert!(patch.visible && z < 0.86, "paint patch crosses a window");
                assert_eq!(
                    patch.material.as_deref(),
                    Some("builtin:plaster-tint-c88a76")
                );
            }
        } else {
            assert!(finish.is_none());
            assert!(notices.is_empty() && patches.is_empty());
            assert!(
                scene
                    .manifest
                    .meshes
                    .iter()
                    .all(|mesh| { sign_parts.iter().all(|part| !mesh.id.contains(part)) })
            );
        }
    }
}

#[test]
fn shared_facades_project_enclosed_upper_bays_and_wrap_the_rounded_corner() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="projection"><city>
          <building id="upper" position="0 0 0" floors="4" graphics-detail="2" facade="shophouse" facade-kit="shared" projection="cantilever"/>
          <building id="bays" position="11 0 0" floors="6" seed="6" graphics-detail="2" facade="postwar" facade-kit="shared" projection="staggered"/>
          <building id="other" position="22 0 0" floors="6" seed="17" graphics-detail="2" facade="postwar" facade-kit="shared" projection="staggered"/>
          <building id="corner" position="33 0 0" floors="4" graphics-detail="2" facade="verandah" facade-kit="shared"/>
        </city></architecture>"#,
    );
    let fronts = |owner| {
        scene.manifest.meshes.iter().filter(move |mesh| {
            mesh.object_id == owner
                && mesh.id.contains("/kit-0/")
                && mesh.id.contains("/wall-bay-")
                && mesh.id.ends_with("/wall/wall/front")
        })
    };
    let first: Vec<_> = fronts("city/upper")
        .filter(|mesh| mesh.id.contains("/wall-bay-0-"))
        .collect();
    assert!(!first.is_empty());
    assert!(
        first
            .iter()
            .all(|mesh| (mesh.bounds[0][1] + 0.90).abs() < 0.001)
    );
    assert!(
        fronts("city/upper")
            .filter(|mesh| mesh.id.contains("/wall-bay-1-"))
            .any(|mesh| mesh.bounds[0][1].abs() < 0.001)
    );
    let projected = |owner| {
        fronts(owner)
            .filter(|mesh| (mesh.bounds[0][1] + 1.05).abs() < 0.001)
            .map(|mesh| mesh.id.split_once("/kit-0/").unwrap().1)
            .collect::<std::collections::BTreeSet<_>>()
    };
    let bays = projected("city/bays");
    assert_eq!(
        bays.len(),
        5,
        "one enclosed projection on each upper storey"
    );
    assert_ne!(
        bays,
        projected("city/other"),
        "seed changes the bay locations"
    );
    for (owner, part) in [
        ("city/upper", "/cantilever-slab-"),
        ("city/bays", "/projected-return-"),
        ("city/corner", "/kit-curve-"),
    ] {
        assert!(
            scene.manifest.meshes.iter().any(|mesh| {
                mesh.object_id == owner
                    && mesh.visible
                    && mesh.id.contains(part)
                    && (owner != "city/corner" || mesh.id.contains("/verandah-"))
            }),
            "missing {part} on {owner}"
        );
    }
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn shared_overbuilds_extend_every_upper_storey_over_a_flush_ground_floor() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="overbuild"><city>
          <building id="wide" position="0 0 0" floors="5" seed="6" graphics-detail="2" facade="postwar" facade-kit="shared" projection="overbuild"/>
          <building id="deep" position="11 0 0" floors="3" seed="9" graphics-detail="2" facade="shophouse" facade-kit="shared" projection="overbuild"/>
        </city></architecture>"#,
    );
    for (owner, depth, upper_floors) in [("city/wide", 1.20, 4), ("city/deep", 1.55, 2)] {
        let primary = || {
            scene.manifest.meshes.iter().filter(|mesh| {
                mesh.object_id == owner && mesh.visible && mesh.id.contains("/kit-0/")
            })
        };
        let ground = primary()
            .find(|mesh| mesh.id.contains("/shop-bay-") && mesh.id.ends_with("/wall/wall/front"))
            .unwrap();
        assert!(ground.bounds[0][1].abs() < 0.001);

        for level in 0..upper_floors {
            let part = format!("/wall-bay-{level}-");
            let upper: Vec<_> = primary()
                .filter(|mesh| mesh.id.contains(&part) && mesh.id.ends_with("/wall/wall/front"))
                .collect();
            assert_eq!(upper.len(), 4);
            assert!(
                upper
                    .iter()
                    .all(|mesh| (mesh.bounds[0][1] + depth).abs() < 0.001)
            );
        }
        for part in [
            "/overbuild-return-",
            "/overbuild-soffit/",
            "/overbuild-roof-strip/",
        ] {
            assert!(
                primary().any(|mesh| {
                    mesh.id.contains(part) && (mesh.bounds[0][1] + depth - 0.25).abs() < 0.001
                }),
                "missing enclosure {part} on {owner}"
            );
        }
    }
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn ultra_storey_bands_follow_the_overbuild_and_corbels_meet_its_soffit() {
    for detail in [0, 3] {
        let scene = compile_stocked_city(&format!(
            r#"<architecture version="1" id="ultra-envelope"><city>
              <building id="house" position="0 0 0" floors="4" seed="6" graphics-detail="{detail}"
                        facade="postwar" facade-kit="shared" projection="overbuild" corner="square"
                        street-sides="1" balconies="1:2:1:off;1:2:2:on;1:2:3:off;1:2:4:off;1:3:off;1:4:on"/>
            </city></architecture>"#,
        ));
        let front = |part: &str| {
            scene
                .manifest
                .meshes
                .iter()
                .filter(|mesh| {
                    mesh.visible && mesh.id.contains("/kit-0/") && mesh.id.contains(part)
                })
                .collect::<Vec<_>>()
        };
        let balcony_bay = |floor, bay| {
            front(&format!("/wall-bay-{floor}-{bay}/part/balcony/"))
                .into_iter()
                .next()
        };
        for bay in 0..4 {
            assert_eq!(balcony_bay(0, bay).is_some(), bay == 1);
            assert!(balcony_bay(1, bay).is_none());
            assert!(balcony_bay(2, bay).is_some());
        }
        let bands = front("/storey-band-");
        if detail == 0 {
            assert!(bands.is_empty());
            assert!(front("/roof-eave/").is_empty());
            continue;
        }
        let balcony_door = front("/wall-bay-0-1/part/balcony-door/");
        assert!(!balcony_door.is_empty());
        assert_eq!(bands.len(), 3);
        for (band, level) in bands.iter().zip([3.35, 6.35, 9.35]) {
            assert!((band.bounds[1][2] - level).abs() < 0.01);
            assert!(band.bounds[0][1] < -1.33 && band.bounds[1][1] > -1.20);
            assert!(band.bounds[1][0] - band.bounds[0][0] > 8.);
        }
        assert_eq!(front("/roof-eave/").len(), 1);
        let bracket = front("/projection-support/")[0];
        let soffit = front("/overbuild-soffit/")
            .into_iter()
            .find(|mesh| mesh.id.ends_with("/bottom"))
            .unwrap();
        assert!((bracket.bounds[1][2] - soffit.bounds[0][2]).abs() < 0.001);
        assert!(bracket.bounds[0][2] < soffit.bounds[0][2] - 0.28);
        assert!(scene.manifest.colliders.is_empty());
    }
}

#[test]
fn elevated_building_starts_with_an_upper_bay_at_the_authored_deck() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="elevated-envelope"><city>
          <building id="house" position="0 0 7.52" width="6" depth="7.65" start-floor="3" floors="4"
                    seed="5" graphics-detail="3" facade="postwar" projection="none" corner="square"
                    pavement="false" street-sides="1" balconies="1:3:1:on;1:3:2:off;1:4:off;1:5:off;1:6:off"/>
        </city></architecture>"#,
    );
    assert!(scene.manifest.meshes.iter().all(|mesh| {
        !mesh.id.contains("/shop-bay-")
            && !mesh.id.contains("/ground-jamb-")
            && !mesh.id.contains("/street-notices-")
    }));
    let front = |part: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.visible && mesh.id.contains("/kit-0/") && mesh.id.contains(part))
            .collect::<Vec<_>>()
    };
    for (row, z) in [7.52, 10.52, 13.52, 16.52].into_iter().enumerate() {
        let walls = front(&format!("/wall-bay-{row}-"));
        let wall = walls
            .iter()
            .find(|mesh| mesh.id.ends_with("/wall/wall/front"))
            .unwrap();
        assert!((wall.bounds[0][2] - z).abs() < 0.001);
    }
    assert!(front("/wall-bay-4-").is_empty());
    let landing = front("/wall-bay-0-0/part/balcony/");
    assert!(landing.iter().any(|mesh| mesh.bounds[0][1] < -1.1));
    assert!(
        landing
            .iter()
            .any(|mesh| mesh.id.ends_with("/metal") && mesh.bounds[1][2] > 8.5),
        "steel railing must keep its slot through the façade kit"
    );
    assert!(front("/wall-bay-0-1/part/balcony/").is_empty());
    assert!(!front("/wall-bay-0-0/part/balcony-door/").is_empty());
    assert!((front("/parapet/")[0].bounds[0][2] - 19.52).abs() < 0.001);
    assert!(scene.manifest.colliders.is_empty());
}

#[test]
fn medium_shared_verandahs_seat_concrete_brackets_and_clip_downpipes_to_the_wall() {
    for detail in [0, 1, 2] {
        let scene = compile_stocked_city(&format!(
            r#"<architecture version="1" id="verandah"><city>
              <building id="corner" position="0 0 0" floors="4" graphics-detail="{detail}"
                        facade="verandah" facade-kit="shared"/>
            </city></architecture>"#,
        ));
        let meshes = &scene.manifest.meshes;
        if detail > 0 {
            assert!(meshes.iter().all(|mesh| {
                !mesh.id.contains("/kit-verandah-weathered-rail-")
                    && !mesh.id.contains("/kit-downpipe-")
            }));
            continue;
        }
        for edge in 0..2 {
            for floor in 0..3 {
                let rail = format!("/kit-verandah-weathered-rail-{edge}-{floor}/");
                let slab = format!("/kit-verandah-slab-{edge}-{floor}/");
                let bracket = meshes
                    .iter()
                    .find(|mesh| {
                        mesh.id.contains(&rail) && mesh.id.ends_with("/support/support/concrete")
                    })
                    .unwrap();
                let underside = meshes
                    .iter()
                    .find(|mesh| mesh.id.contains(&slab) && mesh.id.ends_with("/bottom"))
                    .unwrap();
                assert!(bracket.visible);
                assert!((bracket.bounds[1][2] - underside.bounds[0][2]).abs() < 0.001);
                assert!((bracket.bounds[1][2] - bracket.bounds[0][2] - 0.29).abs() < 0.001);
                for axis in 0..2 {
                    assert!(bracket.bounds[0][axis] >= underside.bounds[0][axis] - 0.001);
                    assert!(bracket.bounds[1][axis] <= underside.bounds[1][axis] + 0.001);
                }
            }
        }
        let pipe = meshes
            .iter()
            .find(|mesh| mesh.id.contains("/kit-downpipe-0/") && mesh.id.ends_with("/metal"))
            .unwrap();
        assert!(pipe.visible && pipe.bounds[0][1] < -0.12);
        assert!(
            pipe.bounds[1][1].abs() < 0.001,
            "clips reach the facade plane"
        );
        assert!(pipe.bounds[1][2] - pipe.bounds[0][2] > 10.0);
        assert!(meshes.iter().any(|mesh| {
            mesh.visible && mesh.id.contains("/kit-downpipe-0/") && mesh.id.ends_with("/paint")
        }));
    }
}

#[test]
fn city_lot_corners_drive_the_roof_and_round_trip_in_local_metres() {
    let aml = r#"<architecture version="1" id="test"><city>
        <building id="corner" position="2 1 0" floors="4" seed="4" footprint="0 0; 10 0; 8.0001 7; 0 7"/>
    </city></architecture>"#;
    let canonical =
        superspec_profiles::serialize(&superspec_profiles::parse(aml).unwrap()).unwrap();
    assert!(canonical.contains(r#"footprint="0 0; 10 0; 8 7; 0 7""#));
    let scene = compile_stocked_city(&canonical);
    let roof = scene
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.id.ends_with("/kit-roof/top"))
        .unwrap();
    let mut points = scene.positions
        [roof.vertex_start * 3..(roof.vertex_start + roof.vertex_count) * 3]
        .chunks_exact(3);
    // In the world frame the east roof edge slopes from x=12 to x=10 over 7 m of depth.
    let back: Vec<_> = points.clone().filter(|v| v[1] > 7.5).collect();
    assert!(!back.is_empty() && back.iter().all(|v| v[0] < 10.2));
    assert!(points.any(|v| v[0] > 11.5 && v[1] < 2.));
}

#[test]
fn repeated_building_designs_are_instanced_from_their_first_copy() {
    let aml = r#"<architecture version="1" id="test"><city>
        <building id="a" position="0 0 0" floors="3" seed="9"/>
        <building id="b" position="30 4 0" heading="90" floors="3" seed="9" count="2" step="0 15 0"/>
        <building id="c" position="-30 0 0" floors="4" seed="4"/>
    </city></architecture>"#;
    let scene = compile_stocked_city(aml);
    let meshes = |owner: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .filter(|m| m.object_id == owner)
            .count()
    };
    let batches = &scene.manifest.batches;
    // The repeated design's batches share an ordered list of independently movable placements.
    assert!(!batches.is_empty());
    assert!(batches.iter().all(|b| b.object_id == "city/a"
        && b.template.as_deref() == Some(b.id.as_str())
        && b.id.starts_with("city/a/")));
    let placements = &scene.batches.placements;
    let first = &batches[0];
    let at = |index: usize| {
        &placements[(first.instance_start + index) * superspec_model::batches::PLACEMENT_FLOATS..]
            [..superspec_model::batches::PLACEMENT_FLOATS]
    };
    assert_eq!(first.instance_count, 3);
    assert_eq!(
        scene.manifest.batch_placement_owners["city/a"],
        ["city/a", "city/b/1", "city/b/2"]
    );
    assert_eq!(at(0), [0., 0., 0., 0., 0., 0., 1., 1., 1., 1.]);
    // The second copy: turned a quarter about Z and moved to its own origin.
    let second = at(1);
    assert!(
        (second[5] - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-6
            && (second[6] - std::f32::consts::FRAC_1_SQRT_2).abs() < 1e-6
    );
    assert!((second[0] - 30.).abs() < 1e-4 && (second[1] - 4.).abs() < 1e-4);
    // Kowloon buildings have no tangents, colliders or decals: the whole design is instanced, its
    // tinted lettering included, and the second copy owns no meshes. The design placed once stays
    // ordinary meshes.
    assert_eq!(
        (meshes("city/a"), meshes("city/b/1"), meshes("city/b/2")),
        (0, 0, 0)
    );
    assert!(meshes("city/c") > 100);
    assert!(batches.iter().any(|b| b.id.contains("/lettering")));
    // Every vertex tint of the template is kept in the batch buffers.
    assert!(scene.batches.colors.iter().any(|c| *c != 1.));
}

#[test]
fn twelve_storey_infill_lot_fits_the_item_budget() {
    let aml = r#"<architecture version="1" id="test"><city>
        <building id="tower" position="0 0 0" seed="31" floors="12" width="14" depth="14" facade-kit="legacy"/>
    </city></architecture>"#;
    let scene = compile_stocked_city(aml);
    for part in ["/part/party-2/", "/part/party-3/", "/part/streetSign-0/"] {
        assert!(
            scene.manifest.meshes.iter().any(|m| m.id.contains(part)),
            "{part}"
        );
    }
    assert!(scene.manifest.meshes.iter().any(|m| m.bounds[1][2] > 36.0));
}

#[test]
fn plant_edits_reuse_only_intrinsic_designs_and_match_a_fresh_scene() {
    let aml = r#"<architecture version="1" id="trees"><city>
        <tree id="single" position="0 0 0"/>
        <tree id="row" position="8 0 0" count="2" step="0 4 0"/>
        <shrub id="hedge" position="5 2 0" count="2" step="2 0 0"/>
    </city></architecture>"#;
    let session = superspec_engine::Session::default();
    let no_assets = |path: &str| Err(format!("unexpected companion {path}"));
    let before = session.compile(aml, 1, &no_assets).unwrap();
    let stats = session.bake_stats().unwrap();
    // The tree at station 1 has its own seed, unlike identical station-0 trees or shrubs.
    assert_eq!((stats.plant_hits, stats.plant_misses), (2, 3));
    let changed = aml.replace(
        r#"id="single" position="0 0 0""#,
        r#"id="moved" position="7 8 2" heading="65" scale="0.65""#,
    );
    let edited = session.compile(&changed, 2, &no_assets).unwrap();
    let stats = session.bake_stats().unwrap();
    assert_eq!((stats.plant_hits, stats.plant_misses), (7, 3));
    let group = edited
        .manifest
        .batches
        .iter()
        .filter(|b| b.object_id == "city/moved")
        .collect::<Vec<_>>();
    assert_eq!(group.len(), 4);
    for level in group {
        assert_eq!(&edited.batches.view(level).placements[..3], &[7., 8., 2.]);
    }
    assert!(
        before
            .manifest
            .batches
            .iter()
            .all(|b| b.object_id != "city/moved")
    );
    assert_eq!(
        edited.packet(),
        superspec_engine::compile(&changed, 2).unwrap().packet()
    );
}
#[test]
fn concrete_members_keep_the_placement_and_all_six_weathering_surfaces() {
    let aml = r#"<architecture version="1" id="block"><city>
      <pillar id="pier" position="10 20 1" width="0.6" depth="0.8" height="3"/>
      <wall id="screen" position="1 2 0" heading="90" width="4" depth="0.25" height="2"/>
    </city></architecture>"#;
    let scene = compile(aml, 1).unwrap();
    for (id, bounds) in [
        ("city/pier", [10., 20., 1., 10.6, 20.8, 4.]),
        ("city/screen", [0.75, 2., 0., 1., 6., 2.]),
    ] {
        let mut meshes = scene.manifest.meshes.iter().filter(|m| m.object_id == id);
        let member = meshes.next().unwrap();
        assert!(meshes.next().is_none());
        assert_eq!(member.index_count, 36);
        for (value, expected) in member.bounds.iter().flatten().zip(bounds) {
            assert!((value - expected).abs() < 1e-5, "{id}: {:?}", member.bounds);
        }
        let normals: std::collections::BTreeSet<_> = scene.normals
            [3 * member.vertex_start..3 * (member.vertex_start + member.vertex_count)]
            .chunks_exact(3)
            .map(|n| [n[0].round() as i8, n[1].round() as i8, n[2].round() as i8])
            .collect();
        assert_eq!(normals.len(), 6);
    }
    assert!(scene.manifest.colliders.is_empty());
    let bad = aml.replace("height=\"3\"", "height=\"-1\"");
    let err = superspec_profiles::parse(&bad).unwrap_err();
    assert_eq!((err.code, err.source.line), ("AML_CITY", 2));
}
#[test]
fn enclosed_battens_replace_both_tubes_and_fit_short_and_long_covers() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="batten"><city>
      <ceiling-twin-strip id="short" position="0 0 0" length="0.4" enclosed="true"/>
      <ceiling-twin-strip id="long" position="0 1 0" length="2.4" enclosed="true"/>
    </city></architecture>"#,
    );
    assert!(scene.manifest.colliders.is_empty());
    for (owner, length) in [("city/short", 0.4), ("city/long", 2.4)] {
        let fixture: Vec<_> = scene
            .manifest
            .meshes
            .iter()
            .filter(|m| m.object_id == owner)
            .collect();
        let lens = fixture
            .iter()
            .find(|m| m.material.as_deref() == Some("builtin:batten-opal-glass"))
            .expect("enclosed cover has an opal lens");
        assert!((lens.bounds[1][0] - lens.bounds[0][0] - length + 0.060).abs() < 0.001);
        assert!((lens.bounds[0][2] + 0.10455).abs() < 0.001);
        assert!(
            fixture.iter().all(|m| m.bounds[1][2] <= 0.0001
                && m.material.as_deref() != Some("builtin:opal-diffuser"))
        );
        for slot in [
            "builtin:wall-cable",
            "builtin:cabinet-zinc",
            "builtin:batten-ivory",
            "builtin:fixture-enamel",
        ] {
            assert!(
                fixture.iter().any(|m| m.material.as_deref() == Some(slot)),
                "{owner} lacks {slot}"
            );
        }
    }
}

#[test]
fn eight_storey_kowloon_building_fits_the_placed_vertex_allowance() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="tall-building">
        <city><building id="prototype" position="0 0 0" floors="8" seed="8"/></city>
    </architecture>"#,
    );
    assert!(scene.manifest.vertex_count <= 1_000_000);
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .any(|mesh| mesh.bounds[1][2] >= 24.)
    );
}
#[test]
fn passage_stencil_selects_its_own_wall_facing_art_and_visibility() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="stencils"><city>
        <passage-stencil id="east" position="2 3 1.58" heading="180" left="true"/>
        <passage-stencil id="west" position="-2 3 1.58"/>
    </city></architecture>"#,
    );
    assert!(scene.manifest.colliders.is_empty());
    for (id, art, name, normal, x) in [
        (
            "city/east",
            "passage-left.png",
            "builtin:passage-stencil-left",
            [0., 1., 0.],
            2.,
        ),
        (
            "city/west",
            "passage.png",
            "builtin:passage-stencil-right",
            [0., -1., 0.],
            -2.,
        ),
    ] {
        let mesh = scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.object_id == id)
            .unwrap();
        assert_eq!((mesh.index_count, mesh.vertex_count), (6, 4));
        assert!((mesh.bounds[0][0] - (x - 0.75_f64)).abs() < 1e-6);
        assert!((mesh.bounds[1][2] - (1.58 + 0.28125)).abs() < 1e-6);
        assert!(
            scene.normals[3 * mesh.vertex_start..3 * (mesh.vertex_start + mesh.vertex_count)]
                .chunks_exact(3)
                .all(|row| row.iter().zip(normal).all(|(&a, b)| (a - b).abs() < 1e-6))
        );
        assert_eq!(mesh.material.as_deref(), Some(name));
        let finish = scene
            .manifest
            .materials
            .iter()
            .find(|finish| finish.id == name)
            .unwrap();
        assert_eq!(
            finish.texture.as_deref(),
            Some(format!("superspec-material:{art}").as_str())
        );
        assert_eq!(finish.emissive_texture, finish.texture);
        assert_eq!(finish.alpha_cutoff, Some(0.34));
        assert_eq!(
            (finish.casts_shadow, finish.outline),
            (Some(false), Some(false))
        );
    }
}

#[test]
fn maintenance_station_keeps_submillimetre_placement_and_independent_finish_flags() {
    let scene = compile_stocked_city(
        r#"<architecture version="1" id="maintenance"><city>
        <maintenance-station id="riser" position="2 3 1.50045" reach="0.14" radius="0.055" variant="1"/>
    </city></architecture>"#,
    );
    assert!(scene.manifest.colliders.is_empty());
    let fixture: Vec<_> = scene
        .manifest
        .meshes
        .iter()
        .filter(|mesh| mesh.object_id == "city/riser")
        .collect();
    assert_eq!(fixture.len(), 5);
    let ink = fixture
        .iter()
        .find(|mesh| mesh.material.as_deref() == Some("builtin:maintenance-ink"))
        .unwrap();
    assert_eq!(ink.index_count, 6);
    assert!((ink.bounds[0][1] - 3.1378).abs() < 1e-6);
    assert!((ink.bounds[1][2] - (1.50045 + 0.1 + 0.17 + 0.34 * 0.045 * 0.13)).abs() < 1e-6);
    for mesh in fixture {
        let finish = scene
            .manifest
            .materials
            .iter()
            .find(|finish| Some(&finish.id) == mesh.material.as_ref())
            .unwrap();
        let marking = finish.id.ends_with("-ink") || finish.id.ends_with("-docket");
        assert_eq!(finish.casts_shadow, marking.then_some(false));
        assert_eq!(finish.outline, marking.then_some(false));
    }
}
