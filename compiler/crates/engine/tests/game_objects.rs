use superspec_engine::{compile, compile_with_assets};

#[test]
fn compiled_inline_objects_share_a_template_without_reading_files_or_evaluating_build_requests() {
    let prefab = r#"{"format":"studiospec-prefab","version":1,"root":{"id":"self","components":[{"id":"solid","type":"collision.boxes","config":{"boxes":[{"size":[1,1,1],"center":[0,0,0]}]}}]}}"#;
    let source = format!(
        r#"<architecture version="1" id="court"><object id="one" prefab='{prefab}' build='{{"generator":"unavailable"}}'/><object id="two" position="3 0 0" prefab='{prefab}'/></architecture>"#
    );
    let scene = compile_with_assets(&source, 0, &|_| Err("No external files".into())).unwrap();
    let objects = scene.manifest.game_objects.unwrap();
    assert_eq!(objects.prefabs.len(), 1);
    assert_eq!(objects.placements.len(), 2);
    assert_eq!(scene.manifest.colliders.len(), 2);
}

#[path = "support/catalog_asset.rs"]
mod catalog;

#[test]
fn inline_prefabs_resolve_project_models_and_build_settings_without_a_source_file() {
    let profile: serde_json::Value =
        serde_json::from_str(superspec_catalog::text("@standard/plaza.prefab.json").unwrap())
            .unwrap();
    let mut generator = profile["root"]["components"][0].clone();
    generator["config"]["parameters"] =
        serde_json::json!({"points":"0 0; 6 0; 6 4; 0 4", "density":"none"});
    let prefab = serde_json::json!({"format":"studiospec-prefab","version":1,"root":{"id":"site","components":[
        generator, {"id":"sign","type":"render.model","config":{"src":"./models/sign.glb"}}
    ]}});
    let aml = format!(
        r#"<architecture version="1" id="court"><object id="site" prefab='{prefab}'/></architecture>"#
    );
    let scene = compile_with_assets(&aml, 0, &|key| match key {
        "models/sign.glb" => catalog::catalog_asset("@standard/signs/critical-power-01.glb"),
        _ => catalog::catalog_asset(key),
    })
    .unwrap();
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .any(|mesh| mesh.visible && mesh.object_id == "site/__root/sign")
    );
    assert!(!scene.manifest.colliders.is_empty());
}

#[test]
fn shipped_prefabs_bind_to_existing_geometry_resources() {
    let mut visited = 0;
    fn verify(object: &superspec_model::prefab::Object, owner: &str, visited: &mut usize) {
        for component in &object.components {
            if component.kind != "render.model" {
                continue;
            }
            let src = component.config["src"].as_str().unwrap();
            let key = superspec_types::asset::resolve(
                owner,
                src,
                superspec_types::asset::ImportBase::Owner,
            )
            .unwrap();
            assert!(
                superspec_catalog::asset(&key).is_some(),
                "{owner}: missing {key}"
            );
            if key.ends_with(".geometry.json") {
                let source = superspec_catalog::text(&key).unwrap();
                let geometry =
                    superspec_engine::geometry_recipes::definition::parse(&key, source).unwrap();
                assert!(!geometry.parts.is_empty(), "{key}");
                *visited += 1;
            }
        }
        for child in &object.children {
            verify(child, owner, visited);
        }
    }
    for asset in superspec_catalog::assets()
        .iter()
        .filter(|asset| asset.key.ends_with(".prefab.json"))
    {
        let prefab: superspec_model::prefab::Prefab =
            serde_json::from_str(asset.text.unwrap()).unwrap();
        verify(&prefab.root, asset.key, &mut visited);
    }
    assert!(visited > 0);
}

#[test]
fn retired_item_source_is_rejected_at_current_catalog_keys() {
    let key = "@standard/concrete/slab.geometry.json";
    let current = superspec_catalog::text(key).unwrap();
    let old = current.replacen("studiospec-geometry", "itemspec", 1);
    let error = superspec_engine::geometry_recipes::definition::parse(key, &old).unwrap_err();
    assert_eq!(error.code, "ITEM_VERSION");
    assert!(superspec_catalog::asset("@standard/concrete/slab.item.json").is_none());
    let panel = "@standard/window/panel.geometry.json";
    let nested = superspec_catalog::text(panel).unwrap();
    let mut retired: serde_json::Value = serde_json::from_str(nested).unwrap();
    let part = retired["parts"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|part| part["generator"]["kind"] == "geometry")
        .unwrap();
    part["generator"]["kind"] = "item".into();
    assert!(
        superspec_engine::geometry_recipes::definition::parse(panel, &retired.to_string()).is_err()
    );
}

#[test]
fn construction_accepts_only_the_current_prefab_source_contract() {
    let old = br#"{"format":"buildingspec","version":1,"input":"building","generator":"building"}"#;
    for (name, expected) in [
        ("local.building.json", "Invalid src"),
        ("local.prefab.json", "field"),
    ] {
        let aml = format!(
            r#"<architecture version="1" id="test"><building id="one" src="{name}" width="8" depth="8"/></architecture>"#
        );
        let error = compile_with_assets(&aml, 0, &|key| {
            if key == name {
                Ok(old.to_vec())
            } else {
                catalog::catalog_asset(key)
            }
        })
        .unwrap_err();
        assert!(
            error.objects.iter().any(|id| id == "one") && error.message.contains(expected),
            "{error:?}"
        );
    }
    let obsolete_attribute = r#"<architecture version="1" id="test" building-spec="@standard/industrial-site.prefab.json"/>"#;
    assert!(compile(obsolete_attribute, 0).is_err());
}

#[test]
fn a_procedural_construction_component_uses_the_ordinary_object_placement() {
    let aml = r#"<architecture version="1" id="district">
        <object id="plaza" src="@standard/plaza.prefab.json" position="2 4 0"
            overrides='{"construction":{"parameters":{"points":"0 0; 6 0; 6 4; 0 4","density":"none"}}}'/>
    </architecture>"#;
    let scene =
        superspec_engine::compile_collision_with_assets(aml, 1, &catalog::catalog_asset).unwrap();
    assert!(!scene.manifest.colliders.is_empty());
    let world = scene.manifest.game_objects.unwrap();
    assert_eq!(world.placements[0].id, "plaza");
    assert_eq!(&world.placements[0].frame[12..15], &[2., 4., 0.]);
    assert!(
        world.prefabs[&world.placements[0].prefab]
            .root
            .components
            .is_empty()
    );
}

#[test]
fn a_prefab_model_retains_the_catalog_headers_geometry_uvs_and_asset_bytes() {
    let key = "@standard/tokyo-office/narrow-kit/upper-header.geometry.json";
    let prefab = serde_json::json!({
        "format": "studiospec-prefab", "version": 1,
        "root": {"id": "root", "components": [
            {"type": "render.model", "id": "header", "config": {"src": key}}
        ]}
    });
    let bytes = serde_json::to_vec(&prefab).unwrap();
    let read = |name: &str| {
        if name == "tower.prefab.json" {
            Ok(bytes.clone())
        } else {
            catalog::catalog_asset(name)
        }
    };
    let draft = |member: &str| {
        let aml = format!(r#"<architecture version="1" id="world">{member}</architecture>"#);
        superspec_engine::Session::default()
            .compile_draft(&aml, 1, &read, &|| false)
            .unwrap()
    };
    let placed = draft(r#"<object id="tower" src="tower.prefab.json" position="3 1 23.47"/>"#);
    let reference = draft(&format!(
        r#"<visual-item id="tower" src="{key}" position="3 1 23.47"/>"#
    ));
    assert!(
        placed
            .manifest
            .meshes
            .iter()
            .any(|m| m.visible && m.object_id == "tower/__root/header")
    );
    assert!(!reference.positions.is_empty());
    assert!(placed.positions == reference.positions, "positions differ");
    assert!(placed.normals == reference.normals, "normals differ");
    assert!(placed.uvs == reference.uvs, "uvs differ");
    assert!(placed.indices == reference.indices, "indices differ");
    assert!(
        placed.asset_bytes == reference.asset_bytes,
        "asset_bytes differ"
    );
    assert!(placed.manifest.colliders.is_empty());
}

#[test]
fn a_fixed_mesh_uses_its_authored_lighting_through_a_prefab() {
    use superspec_types::bake::BakeReceiver;

    let aml = r#"<architecture version="1" id="world">
        <visual-item id="direct" src="@standard/power/courtyard-socket.geometry.json"/>
        <object id="placed" src="@standard/power/courtyard-socket.prefab.json" position="2 0 0"/>
        <object id="probe" src="@standard/power/courtyard-socket.prefab.json" position="4 0 0" baked-lighting="probes"/>
    </architecture>"#;
    let scene = superspec_engine::Session::default()
        .compile_draft(aml, 1, &catalog::catalog_asset, &|| false)
        .unwrap();
    let objects = &scene.manifest.architecture.as_ref().unwrap().objects;
    let receiver = |id: &str| {
        objects
            .iter()
            .find(|object| object.id == id)
            .unwrap()
            .baked_lighting
    };
    assert_ne!(receiver("direct"), Some(BakeReceiver::Probes));
    assert_eq!(receiver("placed/__root/model"), receiver("direct"));
    assert_eq!(receiver("probe/__root/model"), Some(BakeReceiver::Probes));
}

#[test]
fn a_prefab_model_inherits_themes_and_keeps_its_explicit_finish_override() {
    let images = |placement: &str, theme: &str| {
        let source = format!(
            r#"<architecture version="1" id="world" theme="{theme}">{placement}</architecture>"#
        );
        compile_with_assets(&source, 1, &catalog::catalog_asset)
            .unwrap()
            .asset_bytes
    };
    let direct = r#"<visual-item id="slab" src="@standard/concrete/slab.geometry.json"/>"#;
    let prefab = r#"<object id="slab" src="@standard/concrete/slab.prefab.json"/>"#;
    let override_finish = r#"<object id="slab" src="@standard/concrete/slab.prefab.json" overrides='{"model":{"parameters":{"finish":"Photographic"}}}'/>"#;
    let painterly = images(direct, "modern-industrial");
    let photographic = images(direct, "modern-industrial-photographic");
    assert!(
        painterly != photographic,
        "the two source finishes must be distinct"
    );
    assert!(images(prefab, "modern-industrial") == painterly);
    assert!(images(override_finish, "modern-industrial") == photographic);
}

#[test]
fn repeated_models_keep_the_full_rotated_nonuniform_parent_frame() {
    let prefab = br#"{"format":"studiospec-prefab","version":1,"root":{"id":"root","components":[
        {"type":"render.model","id":"sign","config":{"src":"@standard/signs/critical-power-01.glb","repeat":{"count":2,"step":[0,0,2]}}}
    ]}}"#;
    let aml = r#"<architecture version="1" id="yard"><object id="signs" src="signs.prefab.json" rotation="90 0 0" scale="1 2 3"/></architecture>"#;
    let scene = compile_with_assets(aml, 0, &|name| {
        if name == "signs.prefab.json" {
            Ok(prefab.to_vec())
        } else {
            catalog::catalog_asset(name)
        }
    })
    .unwrap();
    let sign = "signs/__root/sign";
    let meshes = &scene.manifest.meshes;
    let first = meshes
        .iter()
        .find(|mesh| mesh.visible && mesh.id.contains("/repeat-0/"))
        .unwrap();
    let second_id = first.id.replace("/repeat-0/", "/repeat-1/");
    let second = meshes.iter().find(|mesh| mesh.id == second_id).unwrap();
    assert_eq!(first.object_id, sign);
    assert_eq!(second.object_id, sign);
    for (axis, expected) in [0., -6., 0.].iter().enumerate() {
        assert!((second.bounds[0][axis] - first.bounds[0][axis] - expected).abs() < 1e-4);
    }
}

#[test]
fn a_model_lod_publishes_its_far_draws_without_changing_its_collision() {
    let part = |id| {
        serde_json::json!({"id":id,"components":[{"id":"model","type":"render.model",
        "config":{"src":"@standard/signs/critical-power-01.glb"}}]})
    };
    let prefab = serde_json::json!({"format":"studiospec-prefab","version":1,"root":{"id":"fixture",
        "children":[part("near"),part("far")],"components":[
            {"id":"far-view","type":"render.lod","config":{"near":["near"],"far":"far","distance":120}},
            {"id":"solid","type":"collision.prism","config":{"points":[[0,0],[1,0],[0,1]],"depth":1}}]}});
    let bytes = serde_json::to_vec(&prefab).unwrap();
    let aml = r#"<architecture id="yard" version="1"><object id="signs" src="signs.prefab.json"/></architecture>"#;
    let scene = compile_with_assets(aml, 1, &|key| {
        if key == "signs.prefab.json" {
            Ok(bytes.clone())
        } else {
            catalog::catalog_asset(key)
        }
    })
    .unwrap();
    assert_eq!(scene.manifest.assembly_lods.len(), 1);
    assert_eq!(scene.manifest.colliders.len(), 1);
}

#[test]
fn two_gates_share_a_prefab_with_distinct_frames_and_moving_leaves() {
    let scene = compile(include_str!("../src/studiospec/fixtures/gates.aml"), 3).unwrap();
    let world = scene.manifest.game_objects.as_ref().unwrap();
    assert_eq!(world.prefabs.len(), 1);
    assert_eq!(world.placements.len(), 2);
    assert_eq!(world.placements[1].id, "east");
    assert_eq!(&world.placements[1].frame[12..15], &[4., 1., 0.]);
    assert!((world.placements[1].frame[1] - 1.).abs() < 1e-8);
    let objects = &scene.manifest.architecture.as_ref().unwrap().objects;
    for id in ["west", "east"] {
        assert!(
            scene
                .manifest
                .meshes
                .iter()
                .any(|m| m.visible && m.object_id.starts_with(&format!("{id}/__root/leaf/")))
        );
        assert!(
            scene
                .manifest
                .meshes
                .iter()
                .any(|m| m.object_id.starts_with(&format!("{id}/__root/"))
                    && scene.manifest.colliders.contains(&m.id))
        );
        assert!(
            !scene
                .manifest
                .meshes
                .iter()
                .any(|m| m.object_id.starts_with(&format!("{id}/__root/leaf/"))
                    && scene.manifest.colliders.contains(&m.id))
        );
        assert!(
            objects
                .iter()
                .filter(|o| o.id.starts_with(&format!("{id}/__root/leaf/")))
                .all(|o| o.is_dynamic())
        );
    }
}

#[test]
fn prefab_rejections_report_both_the_asset_and_its_placement() {
    let source = r#"<architecture version="1" id="game">
      <object id="gate" src="broken.prefab.json"/>
    </architecture>"#;
    let prefab = br#"{"format":"studiospec-prefab","version":1,"root":{"id":"root","children":[{"id":"same"},{"id":"same"}]}}"#;
    let error = compile_with_assets(source, 0, &|_| Ok(prefab.to_vec())).unwrap_err();
    assert_eq!(error.code, "AML_PREFAB");
    assert_eq!(error.source.line, 2);
    assert!(error.message.contains("broken.prefab.json"));
    assert!(error.message.contains("Duplicate child"));
}

#[test]
fn baked_geometry_collision_preserves_the_concrete_pillars_authored_surface() {
    let key = "@standard/concrete/circular-pillar.geometry.json";
    let parameters = serde_json::json!({"height": 2, "radius": 0.3, "segments": 12});
    let prefab = serde_json::json!({"format":"studiospec-prefab","version":1,
        "root":{"id":"column","components":[{"id":"shaft","type":"collision.geometry",
            "config":{"src":key,"parameters":parameters}}]}});
    let read = |path: &str| {
        if path == "column.prefab.json" {
            return Ok(serde_json::to_vec(&prefab).unwrap());
        }
        catalog::catalog_asset(path)
    };
    let transform = r#"position="3 2 1" rotation="90 0 0" scale="2 1 0.5""#;
    let world = |element: String| {
        format!(
            "<architecture version=\"1\" id=\"world\" validation=\"premap\">\n{element}</architecture>"
        )
    };
    let source = world(format!(
        r#"<object id="column" src="column.prefab.json" {transform}/>"#
    ));
    let physical = compile_with_assets(&source, 1, &read).unwrap();
    let reference = world(format!(
        r#"<visual-item id="column" src="{key}" parameters='{parameters}' {transform}/>"#
    ));
    let visual = superspec_engine::Session::default()
        .compile_draft(&reference, 1, &read, &|| false)
        .unwrap();
    let triangles = |scene: &superspec_engine::Scene, ids: &[String]| {
        let mut triangles = Vec::new();
        for mesh in scene.manifest.meshes.iter().filter(|m| ids.contains(&m.id)) {
            for triangle in
                scene.indices[mesh.index_start..mesh.index_start + mesh.index_count].chunks_exact(3)
            {
                let mut corners = [[0i32; 3]; 3];
                for (corner, &index) in corners.iter_mut().zip(triangle) {
                    *corner = std::array::from_fn(|axis| {
                        (scene.positions[(mesh.vertex_start + index as usize) * 3 + axis]
                            * 100_000.)
                            .round() as i32
                    });
                }
                corners.sort();
                triangles.push(corners);
            }
        }
        triangles.sort();
        triangles
    };
    let collider = &physical.manifest.meshes[0];
    assert_eq!(physical.manifest.colliders, [collider.id.clone()]);
    assert_eq!(collider.object_id, "column/__root/shaft");
    assert!(!collider.visible);
    assert!(physical.asset_bytes.is_empty());
    assert!(
        physical
            .manifest
            .game_objects
            .as_ref()
            .unwrap()
            .prefabs
            .values()
            .all(|prefab| prefab.root.components.is_empty())
    );
    for (actual, expected) in collider
        .bounds
        .iter()
        .flatten()
        .zip([2.4, 1., 0.7, 3.6, 2., 1.3])
    {
        assert!((actual - expected).abs() < 1e-5, "{actual} != {expected}");
    }
    let authored = triangles(&visual, &visual.manifest.geometry_lods[0].levels[0].meshes);
    assert!(authored.len() >= 40);
    assert_eq!(triangles(&physical, &physical.manifest.colliders), authored);
    let invalid = prefab.to_string().replace("circular-pillar", "missing");
    let error = compile_with_assets(&source, 1, &|path| {
        if path == "column.prefab.json" {
            Ok(invalid.as_bytes().to_vec())
        } else {
            Err(format!("Missing {path}"))
        }
    })
    .unwrap_err();
    assert_eq!(error.source.line, 2);
    assert!(error.message.contains("column/__root/shaft"));
    assert!(error.message.contains("missing.geometry.json"));
}

#[test]
fn component_overrides_share_resolved_variants_and_preserve_the_definition() {
    let source = r#"<architecture version="1" id="yard">
      <object id="ordinary" src="@standard/gates/garden.prefab.json"/>
      <object id="fast" src="@standard/gates/garden.prefab.json" overrides='{"leaf/hinge":{"travelSeconds":0.25}}'/>
      <object id="other" src="@standard/gates/garden.prefab.json" overrides='{"leaf/hinge":{"travelSeconds":0.25}}'/>
    </architecture>"#;
    let compiled = compile(source, 2).unwrap();
    let world = compiled.manifest.game_objects.unwrap();
    assert_eq!(world.prefabs.len(), 2);
    let speed = |id| {
        let placement = world.placements.iter().find(|p| p.id == id).unwrap();
        let leaf = &world.prefabs[&placement.prefab].root.children[0];
        leaf.components
            .iter()
            .find(|c| c.id == "hinge")
            .unwrap()
            .config["travelSeconds"]
            .as_f64()
            .unwrap()
    };
    assert_eq!(speed("ordinary"), 0.6);
    assert_eq!(speed("other"), 0.25);
    let error = compile(&source.replace("leaf/hinge", "leaf/missing"), 2).unwrap_err();
    assert!(error.message.contains("leaf/missing"));
    assert_eq!(error.source.line, 3);
}

#[test]
fn baked_geometry_collision_explicit_proxies_do_not_load_render_assets() {
    let mut source: serde_json::Value = serde_json::from_str(
        superspec_catalog::text("@standard/concrete/circular-pillar.geometry.json").unwrap(),
    )
    .unwrap();
    source["parts"] =
        serde_json::json!([{"id":"display","generator":{"kind":"glb","asset":"display.glb"}}]);
    source["slots"] = serde_json::json!({});
    let prefab = br#"{"format":"studiospec-prefab","version":1,"root":{"id":"root",
        "components":[{"id":"body","type":"collision.geometry","config":{"src":"./shape.geometry.json"}}]}}"#;
    let aml = r#"<architecture version="1" id="world"><object id="column" src="props/column.prefab.json" position="5 1 0"/></architecture>"#;
    for (policy, half_extent) in [
        (
            serde_json::json!({"kind":"box","center":[0,0,0],"size":[0.6,0.6,0.6]}),
            Some(0.3),
        ),
        (
            serde_json::json!({"kind":"sphere","center":[0,0,0],"radius":0.7}),
            Some(0.7),
        ),
        (serde_json::json!("none"), None),
    ] {
        source["collision"] = policy;
        let scene = compile_with_assets(aml, 0, &|path| match path {
            "props/column.prefab.json" => Ok(prefab.to_vec()),
            "props/shape.geometry.json" => Ok(serde_json::to_vec(&source).unwrap()),
            _ => panic!("Collision should not load {path}"),
        })
        .unwrap();
        if let Some(half) = half_extent {
            let [collider] = scene.manifest.meshes.as_slice() else {
                panic!("Expected one collider");
            };
            assert_eq!(scene.manifest.colliders, [collider.id.clone()]);
            assert!(!collider.visible);
            assert!((collider.bounds[0][0] - (5. - half)).abs() < 1e-5);
            assert!((collider.bounds[1][0] - (5. + half)).abs() < 1e-5);
        } else {
            assert!(scene.manifest.colliders.is_empty());
        }
    }
}
#[test]
fn object_children_cannot_alias_components_and_transforms_must_be_well_formed() {
    for fields in [
        r#""components":[{"id":"leaf","type":"game.hinge"}],"children":[{"id":"leaf"}]"#,
        r#""transform":{"scale":[1,0,1]}"#,
        r#""transform":{"rotation":null}"#,
        r#""transform":null"#,
    ] {
        let prefab = format!(
            r#"{{"format":"studiospec-prefab","version":1,"root":{{"id":"gate",{fields}}}}}"#
        );
        let source = format!(
            r#"<architecture version="1" id="test"><object id="west" prefab='{prefab}'/></architecture>"#
        );
        let error = compile(&source, 0).unwrap_err();
        assert_eq!(error.code, "AML_PREFAB");
    }
}
