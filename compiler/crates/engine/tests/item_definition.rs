use serde_json::{Value, json};
use std::{cell::Cell, collections::BTreeMap, sync::Arc};
use superspec_codec::image;
use superspec_engine::geometry_recipes::definition::{
    self as item, Collision, CollisionIntent, CollisionShape, Values,
};
use superspec_geometry::math::{length, sub, unit};

fn absent(name: &str) -> Result<Arc<[u8]>, String> {
    Err(format!("Missing {name}"))
}
fn pipe() -> Value {
    json!({"format":"studiospec-geometry","version":1,"id":"pipe","parameters":{
    "length":{"type":"number","role":"geometry","default":2.,"min":0.01,"max":100.},
    "roughness":{"type":"number","role":"finish","default":0.4,"min":0.,"max":1.}
},"parts": [{"id":"pipe","generator": {"kind":"pipe","length":{"parameter":"length"},"radius":0.5,"wallThickness":0.1,"segments":16,"capped":true}}],
"slots":{"surface":{"entry":"materials/metal.material.ts","parameters":{"roughness":{"parameter":"roughness"}},"seed":7}},
"attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,{"parameter":"length"}],"direction":[0,0,1]},{"name":"bracket","position":[1.,0.,{"parameter":"length"}],"direction":[1.,0.,0.]}],"collision":"mesh"})
}
fn definition(value: &Value) -> item::GeometryDefinition {
    item::parse("test.geometry.json", &value.to_string()).unwrap()
}
fn approximate(a: [f64; 3], b: [f64; 3]) {
    for axis in 0..3 {
        assert!((a[axis] - b[axis]).abs() < 1e-6, "{a:?} != {b:?}");
    }
}

#[test]
fn surface_seams_select_repeated_faces_and_refresh_without_rebuilding_geometry() {
    let source = json!({
        "format":"studiospec-geometry", "version":1, "id":"treads", "collision":"mesh",
        "parameters":{"joint":{"type":"number","role":"finish","default":0.006}},
        "parts":[{"id":"slab","generator":{"kind":"box","size":[2,1,0.25]},
            "repeat":[{"name":"copy","count":2}],"placement":{"position":["2*copy",0,0]},
            "slots":{"top":"stone","bottom":"stone","side":"stone"}}],
        "surfaceSeams":[
            {"id":"joints","target":{"part":"slab","face":"top"},"u":[1,0,0],"v":[0,1,0],"width":"joint",
             "pattern":{"kind":"stripes","pitch":0.5,"phase":-0.75}},
            {"id":"line","target":{"part":"slab","face":"side","surface":{"point":[2.4,0,0.15],"normal":[0,-1,0]}},
             "u":[1,0,0],"v":[0,0,1],"width":0.012,
             "pattern":{"kind":"polyline","points":[[2.2,0.1],[2.4,0.15],[2.6,0.1]]}}
        ]
    });
    let definition = definition(&source);
    let initial = item::generate(&definition, &Values::new(), &absent, &|| false).unwrap();
    let joints = |copy| format!("part/slab-{copy}/slab-{copy}/top");
    let side = "part/slab-1/slab-1/side";
    assert_eq!(initial.surface_seams.len(), 3);
    for copy in [0, 1] {
        let seam = &initial.surface_seams[&joints(copy)][0];
        assert_eq!(seam.width, 0.006);
        assert_eq!(
            seam.pattern,
            item::SeamPattern::Stripes {
                pitch: 0.5,
                phase: 0.25
            }
        );
        assert!(seam.triangles.is_none());
    }
    let triangles = initial.surface_seams[side][0].triangles.as_ref().unwrap();
    assert_eq!(triangles.len(), 2);
    let mesh = initial
        .geometry
        .meshes
        .iter()
        .find(|mesh| mesh.id == "slab-1/side")
        .unwrap();
    assert!(triangles.iter().all(|&ordinal| {
        mesh.indices.as_chunks::<3>().0[ordinal as usize]
            .iter()
            .all(|&index| mesh.positions[index as usize][1] == 0.)
    }));

    let next = item::prepare(
        &definition,
        &Values::from([("joint".into(), json!(0.009))]),
        &absent,
        &|| false,
    )
    .unwrap();
    let (changed, rebuilt) = next.rebuild(&initial, &|| false).unwrap();
    assert!(rebuilt.is_empty());
    assert!(Arc::ptr_eq(&initial.geometry, &changed.geometry));
    assert!(matches!(
        initial.collision,
        Collision::Intent(CollisionIntent::Mesh)
    ));
    assert!(matches!(
        changed.collision,
        Collision::Intent(CollisionIntent::Mesh)
    ));
    assert_eq!(changed.surface_seams[&joints(0)][0].width, 0.009);
    assert_eq!(initial.surface_seams[side], changed.surface_seams[side]);
}

#[test]
fn nested_surface_seams_follow_the_child_transform_but_world_frames_stay_fixed() {
    let child = json!({
        "format":"studiospec-geometry","version":1,"id":"child",
        "parts":[{"id":"slab","generator":{"kind":"box","size":[1,1,0.25]}}],
        "surfaceSeams":[
            {"id":"local","target":{"part":"slab","face":"top"},"u":[1,0,0],"v":[0,1,0],"width":0.006,
             "origin":[1,0,0],"pattern":{"kind":"stripes","pitch":0.5}},
            {"id":"world","target":{"part":"slab","face":"top"},"u":[1,0,0],"v":[0,1,0],"width":0.006,
             "origin":[-9,4,0],"space":"world","pattern":{"kind":"grid","pitch":[0.5,0.6]}}
        ]
    });
    let parent = definition(
        &json!({"format":"studiospec-geometry","version":1,"id":"parent",
        "parts":[{"id":"course","generator":{"kind":"geometry","entry":"child.geometry.json"},
                  "placement":{"position":[3,5,1],"rotation":[0,0,90]}}]}),
    );
    let bytes: Arc<[u8]> = child.to_string().into_bytes().into();
    let read = |name: &str| {
        if name == "child.geometry.json" {
            Ok(bytes.clone())
        } else {
            absent(name)
        }
    };
    let prepared = item::prepare(&parent, &Values::new(), &read, &|| false).unwrap();
    assert!(prepared.has_world_surface_seams());
    let generated = prepared.build(&|| false).unwrap();
    let seams = &generated.surface_seams["part/course/course/part/slab/slab/top"];
    assert_eq!(seams.len(), 2);
    approximate(seams[0].origin, [3., 6., 1.]);
    approximate(seams[0].u, [0., 1., 0.]);
    assert_eq!(seams[1].origin, [-9., 4., 0.]);
    assert_eq!(seams[1].u, [1., 0., 0.]);
}

#[test]
fn office_detail_levels_fit_glazing_and_preserve_the_frame_outline() {
    for (name, width) in [
        ("glazed-entry-frame", 1.86),
        ("glazed-entry-frame", 2.48),
        ("pressure-cap", 0.026),
        ("pressure-cap", 0.064),
        ("column-shoe", 0.48),
    ] {
        let entry = format!("@standard/industrial/{name}.geometry.json");
        let definition = item::parse(&entry, superspec_catalog::text(&entry).unwrap()).unwrap();
        let controls = Values::from([("width".into(), json!(width))]);
        let near = item::generate(&definition, &controls, &absent, &|| false).unwrap();
        let (coarse, parameters) = definition.render_alternative(&definition.lods[0], &controls);
        let far = item::generate(&coarse, &parameters, &absent, &|| false).unwrap();
        let indices = |item: &item::GeneratedItem| {
            item.geometry
                .meshes
                .iter()
                .map(|m| m.indices.len())
                .sum::<usize>()
        };
        assert!(indices(&far) * 2 < indices(&near), "{name} far LOD");
        assert!((near.geometry.bounds[1][2] - far.geometry.bounds[1][2]).abs() < 1e-6);
        let placed = near.flattened().unwrap();
        let points = |id: &str| {
            placed
                .iter()
                .filter(|m| m.id.contains(id))
                .flat_map(|m| m.positions.iter().copied())
                .collect::<Vec<_>>()
        };
        match name {
            "glazed-entry-frame" => {
                let pulls = points("pull-");
                for x in [width / 2. - 0.036, width / 2. + 0.036] {
                    for z in [0.79, 1.49] {
                        for mount_y in [-0.039, 0.040] {
                            assert!(
                                pulls.iter().any(|p| {
                                    (p[0] - x).abs() < 0.016
                                        && (p[2] - z).abs() < 0.016
                                        && (p[1] - mount_y).abs() < 0.001
                                }),
                                "missing pull mounting end at {x}, {mount_y}, {z}"
                            );
                        }
                    }
                }
                assert!(pulls.iter().any(|p| p[1] < -0.11));
                assert!(pulls.iter().any(|p| p[1] > 0.11));
            }
            "pressure-cap" => {
                let seal = points("compression-seal");
                assert!(seal.iter().any(|p| p[0] > width / 2. + 0.005 && p[1] >= 0.));
                assert!(
                    near.geometry
                        .meshes
                        .iter()
                        .flat_map(|m| &m.normals)
                        .any(|n| n[0].abs() > 0.2 && n[1] < -0.2)
                );
            }
            _ => {
                let reveal = points("reveal");
                assert!(reveal.iter().any(|p| (p[2] - 0.171).abs() < 1e-6));
                assert!(
                    reveal
                        .iter()
                        .all(|p| p[0] >= -0.00201 && p[0] <= width + 0.00201)
                );
            }
        }
    }
}

#[test]
fn standard_curved_wall_keeps_meter_scaled_uvs_on_every_face() {
    let key = "@standard/concrete/curved-wall.geometry.json";
    let definition = item::parse(key, superspec_catalog::text(key).unwrap()).unwrap();
    for (radius, height, thickness, sweep, segments) in [
        (1.3_f64, 3.3, 0.2, 90_f64, 32),
        (2.7, 4.5, 0.32, 142., 48),
        (0.55, 1.2, 0.12, 37., 16),
    ] {
        let controls = Values::from([
            ("radius".into(), json!(radius)),
            ("height".into(), json!(height)),
            ("thickness".into(), json!(thickness)),
            ("sweep".into(), json!(sweep)),
            ("segments".into(), json!(segments)),
        ]);
        let generated = item::generate(&definition, &controls, &absent, &|| false).unwrap();
        for mesh in &generated.geometry.meshes {
            assert_metric_uvs(mesh);
        }
        let bend = generated
            .geometry
            .meshes
            .iter()
            .find(|mesh| mesh.material_slot == "curved-concrete")
            .unwrap();
        let mut coordinates = Vec::new();
        let mut outer_radius = 0_f64;
        for (([x, y, _], normal), uv) in bend.positions.iter().zip(&bend.normals).zip(&bend.uvs) {
            let distance = x.hypot(y - radius);
            outer_radius = outer_radius.max(distance);
            if (distance - radius).abs() < 1e-6 && normal[2].abs() < 1e-6 {
                approximate(*normal, [-x / radius, (radius - y) / radius, 0.]);
                coordinates.push(*uv);
            }
        }
        assert_eq!(coordinates.len(), 2 * (segments + 1));
        assert!((outer_radius - radius - thickness).abs() < 1e-6);
        let chord_length = 2. * radius * (sweep.to_radians() / (2. * segments as f64)).sin();
        let (u, v) = uv_spans(&coordinates);
        assert!((u - chord_length * segments as f64).abs() < 1e-6);
        assert!((v - height).abs() < 1e-6);
    }
}

#[test]
fn sculpted_white_curve_measures_its_room_face_in_meters_down_to_its_tightest_radius() {
    let wall_key = "@standard/tokyo-y2k/sculpted-white/curved-wall.geometry.json";
    let cove_key = "@standard/tokyo-y2k/sculpted-white/curved-cove.geometry.json";
    let wall = item::parse(wall_key, superspec_catalog::text(wall_key).unwrap()).unwrap();
    let cove = item::parse(cove_key, superspec_catalog::text(cove_key).unwrap()).unwrap();
    for (radius, height, thickness, turn, segments) in [
        (0.6_f64, 2.4_f64, 0.12_f64, -90_f64, 24),
        (0.861, 3.18, 0.15, -90., 64),
        (2.6, 3.18, 0.2, -120., 48),
    ] {
        let controls = Values::from([
            ("radius".into(), json!(radius)),
            ("height".into(), json!(height)),
            ("thickness".into(), json!(thickness)),
            ("turn".into(), json!(turn)),
            ("segments".into(), json!(segments)),
        ]);
        let generated = item::generate(&wall, &controls, &absent, &|| false).unwrap();
        let mut face = Vec::new();
        let mut outer_radius = 0_f64;
        for mesh in &generated.geometry.meshes {
            assert_metric_uvs(mesh);
            for (([x, y, z], normal), uv) in mesh.positions.iter().zip(&mesh.normals).zip(&mesh.uvs)
            {
                // The arc turns about an upright axis one radius to its left.
                let distance = x.hypot(y - radius);
                outer_radius = outer_radius.max(distance);
                let inward = [-x / radius, (radius - y) / radius, 0.];
                // The end caps share the face's edge and look along the arc.
                let radial = normal[0] * inward[0] + normal[1] * inward[1];
                if (distance - radius).abs() < 1e-6 && normal[2].abs() < 1e-6 && radial > 0.5 {
                    approximate(*normal, inward);
                    face.push((*z, *uv));
                }
            }
        }
        assert!((outer_radius - radius - thickness).abs() < 1e-6);
        // The room face stands on the molded base and reaches the ceiling.
        let (foot, head) = face
            .iter()
            .fold((f64::INFINITY, 0_f64), |(low, high), (z, _)| (low.min(*z), high.max(*z)));
        assert!(foot > 0. && foot < 0.2 && (head - height).abs() < 1e-6);
        let coordinates: Vec<_> = face.iter().map(|(_, uv)| *uv).collect();
        let (u, v) = uv_spans(&coordinates);
        let chord = 2. * radius * (turn.abs().to_radians() / (2. * segments as f64)).sin();
        assert!((u - chord * segments as f64).abs() < 1e-6);
        assert!((v - (head - foot)).abs() < 1e-6);

        let controls = Values::from([
            ("radius".into(), json!(radius)),
            ("height".into(), json!(height)),
            ("projection".into(), json!(0.34)),
            ("turn".into(), json!(turn)),
            ("segments".into(), json!(segments)),
        ]);
        let generated = item::generate(&cove, &controls, &absent, &|| false).unwrap();
        let reach = generated
            .geometry
            .meshes
            .iter()
            .flat_map(|mesh| &mesh.positions)
            .map(|[x, y, _]| x.hypot(y - radius))
            .fold(f64::INFINITY, f64::min);
        assert!((reach - (radius - 0.34)).abs() < 1e-6, "cove nose at {reach} m");
    }
}

#[test]
fn standard_circular_pillar_wraps_its_changed_circumference_and_height() {
    let key = "@standard/concrete/circular-pillar.geometry.json";
    let definition = item::parse(key, superspec_catalog::text(key).unwrap()).unwrap();
    for (radius, height, segments) in [(0.42_f64, 3.3, 48), (0.8, 5.2, 32), (0.24, 1.6, 64)] {
        let controls = Values::from([
            ("radius".into(), json!(radius)),
            ("height".into(), json!(height)),
            ("segments".into(), json!(segments)),
        ]);
        let generated = item::generate(&definition, &controls, &absent, &|| false).unwrap();
        for mesh in &generated.geometry.meshes {
            assert_metric_uvs(mesh);
        }
        let shaft = generated
            .geometry
            .meshes
            .iter()
            .find(|mesh| mesh.material_slot == "curved-concrete")
            .unwrap();
        for ([x, y, _], normal) in shaft.positions.iter().zip(&shaft.normals) {
            assert!((x.hypot(*y) - radius).abs() < 1e-6);
            approximate(*normal, [x / radius, y / radius, 0.]);
        }
        let (u, v) = uv_spans(&shaft.uvs);
        let perimeter =
            2. * radius * (std::f64::consts::PI / segments as f64).sin() * segments as f64;
        assert!((u - perimeter).abs() < 1e-6);
        assert!((v - height).abs() < 1e-6);
    }
}

#[test]
fn surface_meter_arc_develops_a_sloped_strip_and_keeps_legacy_pattern_mode() {
    let mut source = json!({
        "format": "studiospec-geometry", "version": 1, "id": "sloped",
        "parts": [{
            "id": "slope",
            "generator": {
                "kind": "arc", "radius": 1.2, "section": [[0.66, 0], [0.18, 2.5]],
                "closed": false, "turn": 135, "segments": 7, "step": 0.3,
                "patternAnchor": [1.1, 2.4], "uvMapping": "surface-meters"
            }
        }]
    });
    let generated =
        item::generate(&definition(&source), &Values::new(), &absent, &|| false).unwrap();
    assert_metric_uvs(&generated.geometry.meshes[0]);
    let generator = source["parts"][0]["generator"].as_object_mut().unwrap();
    generator.insert("uvMapping".into(), json!("pattern"));
    let explicit_pattern =
        item::generate(&definition(&source), &Values::new(), &absent, &|| false).unwrap();
    source["parts"][0]["generator"]
        .as_object_mut()
        .unwrap()
        .remove("uvMapping");
    let default_pattern =
        item::generate(&definition(&source), &Values::new(), &absent, &|| false).unwrap();
    assert_eq!(explicit_pattern.geometry_key, default_pattern.geometry_key);
    assert_ne!(generated.geometry_key, default_pattern.geometry_key);
    assert_eq!(generated.geometry.bounds, default_pattern.geometry.bounds);
    assert_eq!(
        generated.geometry.meshes[0].indices.len(),
        default_pattern.geometry.meshes[0].indices.len()
    );
}

#[test]
fn surface_meter_route_reports_a_bend_that_cannot_be_developed() {
    let source = json!({
        "format": "studiospec-geometry", "version": 1, "id": "elbow",
        "parts": [{
            "id": "pipe",
            "generator": {
                "kind": "route", "section": {"kind": "round", "radius": 0.2},
                "points": [[0,0,0], [2,0,0], [2,2,0]], "bendRadius": 0.5,
                "uvMapping": "surface-meters"
            }
        }]
    });
    let error =
        item::generate(&definition(&source), &Values::new(), &absent, &|| false).unwrap_err();
    assert_eq!(error.code, "ITEM_ROUTE");
    assert_eq!(error.pointer, "/parts/0/generator/uvMapping");
}

fn assert_metric_uvs(mesh: &item::ItemMesh) {
    for face in mesh.indices.chunks_exact(3) {
        for edge in 0..3 {
            let [a, b] = [face[edge] as usize, face[(edge + 1) % 3] as usize];
            let meters = length(sub(mesh.positions[a], mesh.positions[b]));
            let [u, v] = mesh.uvs[a];
            let [s, t] = mesh.uvs[b];
            let uv_meters = (s - u).hypot(t - v);
            assert!(
                (meters - uv_meters).abs() < 1e-6,
                "{} edge {a} to {b}: {meters} m geometry vs {uv_meters} m UV",
                mesh.id
            );
        }
    }
}

fn uv_spans(uvs: &[[f64; 2]]) -> (f64, f64) {
    let span = |axis: usize| {
        let values = uvs.iter().map(|uv| uv[axis]);
        values.clone().fold(f64::NEG_INFINITY, f64::max) - values.fold(f64::INFINITY, f64::min)
    };
    (span(0), span(1))
}

#[test]
fn procedural_controls_separate_finish_identity_and_refresh_metadata() {
    let mut value = pipe();
    value["transform"] = json!([[1., 0., 0.], [0., 1., 0.], [0., 0., 1.], [3., 4., 5.]]);
    let definition = definition(&value);
    let cold = item::generate(&definition, &Values::new(), &absent, &|| false).unwrap();
    assert_eq!(cold.geometry.bounds, [[2.5, 3.5, 5.], [3.5, 4.5, 7.]]);
    assert!(matches!(
        cold.collision,
        Collision::Intent(CollisionIntent::Mesh)
    ));
    assert_eq!(
        cold.attachments
            .iter()
            .find(|a| a.name == "end")
            .unwrap()
            .position,
        [3., 4., 7.]
    );
    assert_eq!(
        cold.attachments
            .iter()
            .find(|a| a.name == "bracket")
            .unwrap()
            .position,
        [4., 4., 7.]
    );
    let mesh = &cold.geometry.meshes[0];
    assert!(mesh.uvs.iter().any(|uv| uv[0] > 3.));
    assert!(mesh.normals.iter().any(|n| n[0] > 0.3 && n[1] > 0.3));
    let parameters = BTreeMap::from([("roughness".into(), json!(0.9))]);
    let prepared = item::prepare(&definition, &parameters, &absent, &|| false).unwrap();
    assert_eq!(prepared.geometry_key, cold.geometry_key);
    let warm = prepared.reuse(&cold).unwrap();
    assert!(Arc::ptr_eq(&cold.geometry, &warm.geometry));
    assert_eq!(warm.materials["surface"].parameters["roughness"], 0.9);
    assert_eq!(warm.provenance.parameters["roughness"], 0.9);
    let fresh = prepared.build(&|| false).unwrap();
    assert_eq!(
        serde_json::to_value(warm).unwrap(),
        serde_json::to_value(fresh).unwrap()
    );
    let longer = item::prepare(
        &definition,
        &BTreeMap::from([("length".into(), json!(3.))]),
        &absent,
        &|| false,
    )
    .unwrap();
    assert_ne!(longer.geometry_key, cold.geometry_key);
    assert_eq!(longer.reuse(&cold).unwrap_err().code, "ITEM_IDENTITY");
    let mut assignment = cold.materials.clone();
    assignment.get_mut("surface").unwrap().seed = 42;
    let rebound = cold.with_material_overrides(&assignment).unwrap();
    assert!(Arc::ptr_eq(&rebound.geometry, &cold.geometry));
    assignment.insert("missing".into(), assignment["surface"].clone());
    assert_eq!(
        cold.with_material_overrides(&assignment).unwrap_err().code,
        "ITEM_MATERIAL"
    );
}

#[test]
fn a_choice_binds_a_complete_material_request_and_reuses_item_geometry() {
    let mut source = pipe();
    source["parameters"]["finish"] =
        json!({"type":"choice", "role":"finish", "default":"bare", "choices":["bare", "painted"]});
    source["slots"]["surface"] = json!({"parameter":"finish", "cases":{
        "bare":{"entry":"@standard/metal/brushed.material.ts"},
        "painted":{"entry":"@standard/metal/painted.material.ts", "seed":43, "parameters":{"roughness":{"parameter":"roughness"}}}
    }});
    let definition = definition(&source);
    let bare = item::generate(&definition, &Values::new(), &absent, &|| false).unwrap();
    assert_eq!(
        bare.materials["surface"].entry,
        "@standard/metal/brushed.material.ts"
    );
    let painted = item::prepare(
        &definition,
        &Values::from([("finish".into(), json!("painted"))]),
        &absent,
        &|| false,
    )
    .unwrap();
    let warm = painted.reuse(&bare).unwrap();
    assert!(Arc::ptr_eq(&warm.geometry, &bare.geometry));
    assert_eq!(
        warm.materials["surface"].entry,
        "@standard/metal/painted.material.ts"
    );
    assert_eq!(warm.materials["surface"].parameters["roughness"], 0.4);
    assert_eq!(warm.materials["surface"].seed, 43);
    assert_eq!(
        serde_json::to_value(&warm).unwrap(),
        serde_json::to_value(painted.build(&|| false).unwrap()).unwrap()
    );
    source["slots"]["surface"]["cases"]
        .as_object_mut()
        .unwrap()
        .remove("painted");
    let wrong = self::definition(&source);
    let error = item::generate(&wrong, &Values::new(), &absent, &|| false).unwrap_err();
    assert_eq!(
        (error.code.as_str(), error.pointer.as_str()),
        ("ITEM_MATERIAL", "/slots/surface")
    );
}

#[test]
fn duct_collision_controls_validation_and_cancel_recovery() {
    let mut value = pipe();
    value["parts"][0]["generator"] = json!({"kind":"duct","length":2.,"width":4.,"height":1.,"wallThickness":0.1,"capped":false});
    value["collision"] = json!({"kind":"box","center":[0.,0.,1.],"size":[4.,1.,2.]});
    let definition = definition(&value);
    let generated = item::generate(&definition, &Values::new(), &absent, &|| false).unwrap();
    assert_eq!(generated.geometry.bounds, [[-2., -0.5, 0.], [2., 0.5, 2.]]);
    assert_eq!(generated.geometry.meshes[0].indices.len() / 3, 16);
    assert!(matches!(
        generated.collision,
        Collision::Shape(CollisionShape::Box {
            size: [4., 1., 2.],
            ..
        })
    ));
    assert_eq!(
        item::generate(&definition, &Values::new(), &absent, &|| true)
            .unwrap_err()
            .code,
        "ITEM_CANCELLED"
    );
    let prepared = item::prepare(&definition, &Values::new(), &absent, &|| false).unwrap();
    assert_eq!(prepared.build(&|| true).unwrap_err().code, "ITEM_CANCELLED");
    assert_eq!(
        prepared.build(&|| false).unwrap().geometry.bounds,
        generated.geometry.bounds
    );
    value["parts"][0]["generator"]["length"] = json!({"parameter":"roughness"});
    assert_eq!(
        item::generate(&self::definition(&value), &Values::new(), &absent, &|| {
            false
        })
        .unwrap_err()
        .code,
        "ITEM_PARAMETER"
    );
    value["parts"][0]["generator"]["length"] = json!(-1.);
    assert_eq!(
        item::generate(&self::definition(&value), &Values::new(), &absent, &|| {
            false
        })
        .unwrap_err()
        .code,
        "ITEM_GEOMETRY"
    );
    value["parts"][0]["generator"]["length"] = json!(2.);
    value["parts"][0]["generator"]["wallThickness"] = json!(0.5);
    assert!(
        item::generate(&self::definition(&value), &Values::new(), &absent, &|| {
            false
        })
        .is_err()
    );
}

#[test]
fn a_hollow_pipe_wraps_each_barrel_at_its_own_circumference() {
    let mut source = pipe();
    source["parts"][0]["generator"]["wallThickness"] = json!(0.375);
    let generated =
        item::generate(&definition(&source), &Values::new(), &absent, &|| false).unwrap();
    let mesh = &generated.geometry.meshes[0];
    for (radius, inward) in [(0.5, false), (0.125, true)] {
        let perimeter = std::f64::consts::TAU * radius;
        for p in 0..16 {
            let turn = p as f64 / 16.;
            let theta = std::f64::consts::TAU * turn;
            let corner = [radius * theta.cos(), radius * theta.sin()];
            let mut found = 0;
            let mut seam = [false; 2];
            // Legacy meshes quantize positions to a 10 micrometer grid.
            for ((position, normal), [u, v]) in
                mesh.positions.iter().zip(&mesh.normals).zip(&mesh.uvs)
            {
                if normal[2] != 0.
                    || (normal[0] * position[0] + normal[1] * position[1] < 0.) != inward
                    || (position[0] - corner[0]).abs() > 6e-6
                    || (position[1] - corner[1]).abs() > 6e-6
                {
                    continue;
                }
                found += 1;
                assert_eq!(*v, position[2]);
                if p == 0 {
                    let first = u.abs() < 1e-10;
                    let last = (u - perimeter).abs() < 1e-10;
                    assert!(first || last, "unexpected pipe seam coordinate {u}");
                    seam[0] |= first;
                    seam[1] |= last;
                } else {
                    assert!((u - turn * perimeter).abs() < 1e-10, "{u} at {corner:?}");
                }
            }
            assert!(found > 0, "missing pipe corner {corner:?}");
            if p == 0 {
                assert_eq!(seam, [true, true]);
            }
        }
    }
}

#[test]
fn a_hollow_duct_wraps_its_metric_chart_across_rectangular_corners() {
    let mut source = pipe();
    source["parts"][0]["generator"] = json!({"kind":"duct","length":2.,"width":4.,"height":1.,
                                  "wallThickness":0.1,"capped":true});
    let generated =
        item::generate(&definition(&source), &Values::new(), &absent, &|| false).unwrap();
    let mesh = &generated.geometry.meshes[0];
    for (half, coordinates) in [
        ([2., 0.5], [0., 4., 5., 9., 10.]),
        ([1.9, 0.4], [0., 3.8, 4.6, 8.4, 9.2]),
    ] {
        let [x, y] = half;
        for (corner, expected) in [[-x, -y], [x, -y], [x, y], [-x, y]]
            .into_iter()
            .zip(coordinates)
        {
            let mut seen = Vec::new();
            for ((position, normal), [u, v]) in
                mesh.positions.iter().zip(&mesh.normals).zip(&mesh.uvs)
            {
                if position[..2] == corner && normal[2] == 0. {
                    assert_eq!(*v, position[2]);
                    seen.push(*u);
                }
            }
            assert!(!seen.is_empty(), "missing duct corner {corner:?}");
            if expected == 0. {
                assert!(seen.contains(&0.));
                let perimeter = coordinates[4];
                assert!(seen.iter().any(|u| (u - perimeter).abs() < 1e-10));
                assert!(
                    seen.iter()
                        .all(|u| *u == 0. || (u - perimeter).abs() < 1e-10)
                );
            } else {
                assert!(seen.iter().all(|u| (u - expected).abs() < 1e-10));
            }
        }
    }
}

fn view(document: &mut Value, bytes: &mut Vec<u8>, data: &[u8]) -> usize {
    while !bytes.len().is_multiple_of(4) {
        bytes.push(0);
    }
    let start = bytes.len();
    bytes.extend(data);
    let views = document["bufferViews"].as_array_mut().unwrap();
    let index = views.len();
    views.push(json!({"buffer":0,"byteOffset":start,"byteLength":data.len()}));
    index
}
fn floats(values: &[f32]) -> Vec<u8> {
    values.iter().flat_map(|v| v.to_le_bytes()).collect()
}
fn fixture() -> (Value, Vec<u8>, Vec<u8>) {
    let mut document = json!({"asset":{"version":"2.0"},"bufferViews":[],"buffers":[{"byteLength":0}],
        "accessors":[
            {"bufferView":0,"byteOffset":0,"componentType":5126,"count":3,"type":"VEC3"},
            {"bufferView":0,"byteOffset":12,"componentType":5126,"count":3,"type":"VEC3"},
            {"bufferView":0,"byteOffset":24,"componentType":5123,"normalized":true,"count":3,"type":"VEC2"},
            {"bufferView":1,"componentType":5126,"count":3,"type":"VEC4"},
            {"bufferView":2,"componentType":5121,"normalized":true,"count":3,"type":"VEC4"},
            {"bufferView":3,"componentType":5123,"count":3,"type":"SCALAR"}
        ],"meshes":[{"primitives":[{"attributes":{"POSITION":0,"NORMAL":1,"TEXCOORD_0":2,"TEXCOORD_1":2,"TANGENT":3,"COLOR_0":4},"indices":5,"material":0}]}],
        "nodes":[{"name":"parent","translation":[3.,4.,5.],"scale":[2.,3.,4.],"children":[1],"extras":{"attachment":"wall"}}, {"mesh":0,"translation":[1.,0.,0.],"scale":[-1.,1.,1.]},{"mesh":0}],"scenes":[{"nodes":[0,2]}],"scene":0,
        "images":[{"bufferView":4,"mimeType":"image/png"}],"textures":[{"source":0}],
        "materials":[{"name":"finish","pbrMetallicRoughness":{"baseColorFactor":[0.12345,0.23456,0.34567,0.4],"metallicFactor":0.6,"roughnessFactor":0.7,"baseColorTexture":{"index":0},"metallicRoughnessTexture":{"index":0}},"normalTexture":{"index":0,"scale":0.8},"occlusionTexture":{"index":0,"strength":0.2},"emissiveTexture":{"index":0},"emissiveFactor":[0.,0.,0.],"alphaMode":"MASK","alphaCutoff":0.35,"doubleSided":true}]
    });
    let mut interleaved = Vec::new();
    for (position, uv) in [
        ([0., 0., 0.], [0u16, 0]),
        ([1., 0., 0.], [65535, 0]),
        ([0., 1., 0.], [0, 65535]),
    ] {
        interleaved.extend(floats(&position));
        interleaved.extend(floats(&[1., 1., 1.]));
        for v in uv {
            interleaved.extend(v.to_le_bytes());
        }
        interleaved.extend([0; 4]);
    }
    let mut bytes = Vec::new();
    view(&mut document, &mut bytes, &interleaved);
    document["bufferViews"][0]["byteStride"] = json!(32);
    view(
        &mut document,
        &mut bytes,
        &floats(&[1., 0., 0., 1., 1., 0., 0., 1., 1., 0., 0., 1.]),
    );
    view(
        &mut document,
        &mut bytes,
        &[255, 128, 0, 255, 0, 255, 128, 255, 128, 0, 255, 255],
    );
    view(&mut document, &mut bytes, &[0, 0, 1, 0, 2, 0]);
    let png = image::encode(&image::Image {
        width: 1,
        height: 1,
        rgba: vec![10, 20, 30, 40],
        mime: "image/png",
    })
    .unwrap();
    view(&mut document, &mut bytes, &png);
    (document, bytes, png)
}
fn glb(mut document: Value, mut bytes: Vec<u8>) -> Arc<[u8]> {
    document["buffers"][0]["byteLength"] = json!(bytes.len());
    while !bytes.len().is_multiple_of(4) {
        bytes.push(0);
    }
    let mut json = serde_json::to_vec(&document).unwrap();
    while !json.len().is_multiple_of(4) {
        json.push(b' ');
    }
    let mut result = Vec::new();
    result.extend(b"glTF");
    result.extend(2u32.to_le_bytes());
    result.extend(((28 + json.len() + bytes.len()) as u32).to_le_bytes());
    result.extend((json.len() as u32).to_le_bytes());
    result.extend(b"JSON");
    result.extend(json);
    result.extend((bytes.len() as u32).to_le_bytes());
    result.extend(b"BIN\0");
    result.extend(bytes);
    result.into()
}
fn imported(bytes: Arc<[u8]>) -> Result<item::GeneratedItem, item::ItemDiagnostic> {
    item::generate(
        &definition(
            &json!({"format":"studiospec-geometry","version":1,"id":"fixture","parts": [{"id":"model","generator": {"kind":"glb","asset":"models/input.glb"}}],"collision":"bounds"}),
        ),
        &Values::new(),
        &|name| {
            if name == "models/input.glb" {
                Ok(bytes.clone())
            } else {
                absent(name)
            }
        },
        &|| false,
    )
}

#[test]
fn surface_seams_distinguish_instances_of_one_imported_primitive() {
    let (document, bytes, _) = fixture();
    let bytes = glb(document, bytes);
    let source = json!({
        "format":"studiospec-geometry","version":1,"id":"import",
        "parts":[{"id":"model","generator":{"kind":"glb","asset":"models/input.glb"}}],
        "surfaceSeams":[{"id":"drawn","target":{"part":"model","primitive":{"mesh":0,"index":0},
            "surface":{"point":[0.2,0,0.25],"normal":[0,-1,0]}},
            "u":[1,0,0],"v":[0,0,1],"width":0.01,"pattern":{"kind":"polyline","points":[[0.1,0.1],[0.5,0.2]]}}]
    });
    let read = |name: &str| {
        if name == "models/input.glb" {
            Ok(bytes.clone())
        } else {
            absent(name)
        }
    };
    let generated = item::generate(&definition(&source), &Values::new(), &read, &|| false).unwrap();
    assert_eq!(generated.geometry.meshes.len(), 1);
    assert_eq!(generated.geometry.nodes.len(), 3);
    assert_eq!(generated.surface_seams.len(), 1);
    assert_eq!(
        generated.surface_seams["node/2/mesh/0/primitive/0"][0].triangles,
        Some(vec![0])
    );

    let mut missing = source;
    missing["surfaceSeams"][0]["target"]["surface"]["point"] = json!([0.2, 0.1, 0.25]);
    let error =
        item::generate(&definition(&missing), &Values::new(), &read, &|| false).unwrap_err();
    assert_eq!(error.code, "ITEM_SEAM");
    assert_eq!(error.pointer, "/surfaceSeams/0/target/surface");
}

#[test]
fn nested_glb_converts_uv_origin_once_when_adopted() {
    let (document, bytes, _) = fixture();
    let glb = glb(document, bytes);
    let paint = json!({"format":"studiospec-geometry","version":1,"id":"paint","parts": [{"id":"model","generator": {"kind":"glb","asset":"paint.glb"}}]});
    let assembly = |entry| {
        json!({"format":"studiospec-geometry","version":1,"id":"assembly","parts":[
            {"id":"inner","generator":{"kind":"geometry","entry":entry}}
        ]})
    };
    let generated = item::generate(
        &definition(&assembly("nested.geometry.json")),
        &Values::new(),
        &|name| match name {
            "nested.geometry.json" => Ok(Arc::from(
                assembly("paint.geometry.json").to_string().into_bytes(),
            )),
            "paint.geometry.json" => Ok(Arc::from(paint.to_string().into_bytes())),
            "paint.glb" => Ok(glb.clone()),
            _ => absent(name),
        },
        &|| false,
    )
    .unwrap();
    for mesh in &generated.geometry.meshes {
        assert_eq!(mesh.uvs, [[0., 1.], [1., 1.], [0., 0.]]);
        assert_eq!(mesh.additional_uvs[&1], mesh.uvs);
    }
}

#[test]
fn glb_parts_retain_texture_and_placement_when_a_neighbour_rebuilds() {
    let (document, bytes, png) = fixture();
    let bytes = glb(document, bytes);
    let read = |name: &str| {
        if name == "paint.glb" {
            Ok(bytes.clone())
        } else {
            absent(name)
        }
    };
    let source = |height| {
        definition(
            &json!({"format":"studiospec-geometry","version":1,"id":"assembly","parts":[
                {"id":"paint","generator":{"kind":"glb","asset":"paint.glb"},
                    "slots":{"material/0":"painted"},"placement":{"position":[2,0,0]}},
                {"id":"box","generator":{"kind":"box","size":[1,1,height]}}
            ]}),
        )
    };
    let before = item::generate(&source(1), &Values::new(), &read, &|| false).unwrap();
    let changed = item::prepare(&source(2), &Values::new(), &read, &|| false).unwrap();
    let (after, rebuilt) = changed.rebuild(&before, &|| false).unwrap();
    assert_eq!(rebuilt, ["box"]);
    assert_eq!(&*after.geometry.images[0].bytes, png);
    assert!(after.geometry.imported_materials.contains_key("painted"));
    let geometry = after.flattened().unwrap();
    let model = geometry
        .iter()
        .find(|mesh| mesh.material_slot == "painted")
        .unwrap();
    assert_eq!(model.uvs, [[0., 1.], [1., 1.], [0., 0.]]);
    assert_eq!(model.positions[0], [7., -5., 4.]);
    let cold = changed.build(&|| false).unwrap();
    assert_eq!(
        serde_json::to_value(&*after.geometry).unwrap(),
        serde_json::to_value(&*cold.geometry).unwrap()
    );
}

#[test]
fn glb_retains_shared_local_meshes_hierarchy_channels_and_affine_normals() {
    let (document, bytes, png) = fixture();
    let generated = imported(glb(document, bytes)).unwrap();
    assert_eq!(generated.geometry.meshes.len(), 1);
    assert_eq!(generated.geometry.nodes.len(), 3);
    assert_eq!(generated.geometry.nodes[1].parent, Some(0));
    assert_eq!(generated.geometry.nodes[2].parent, None);
    assert_eq!(
        generated.geometry.nodes[0].extras,
        Some(json!({"attachment":"wall"}))
    );
    let local = &generated.geometry.meshes[0];
    assert_eq!(local.positions[2], [0., 0., 1.]);
    assert_eq!(local.uvs, vec![[0., 0.], [1., 0.], [0., 1.]]);
    assert_eq!(local.additional_uvs[&1], local.uvs);
    assert_eq!(local.colors[0], [1., 128. / 255., 0., 1.]);
    assert_eq!(local.material_slot, "material/0");
    assert_eq!(&*generated.geometry.images[0].bytes, png);
    let material = &generated.geometry.imported_materials["material/0"];
    assert_eq!(material.textures.len(), 5);
    material.ensure_scene_compatible().unwrap();
    let metadata = material.material();
    metadata.validate().unwrap();
    assert_eq!(
        metadata.base_color_factor,
        Some([0.12345, 0.23456, 0.34567])
    );
    assert_eq!(metadata.emissive_factor, Some([0.; 3]));
    assert_eq!(metadata.opacity, Some(0.4));
    assert_eq!(metadata.occlusion_strength, Some(0.2));
    assert_eq!(metadata.normal_scale, Some(0.8));
    let flattened = generated.flattened().unwrap();
    assert_eq!(flattened.len(), 2);
    approximate(flattened[0].positions[0], [5., -5., 4.]);
    approximate(flattened[0].positions[1], [3., -5., 4.]);
    approximate(
        flattened[0].normals[0],
        unit([-0.5, -0.25, 1. / 3.]).unwrap(),
    );
    assert_eq!(flattened[0].indices, [0, 2, 1]);
    assert_eq!(flattened[0].tangents[0], [-1., 0., 0., -1.]);
    assert_eq!(flattened[1].indices, [0, 1, 2]);
    assert_eq!(generated.geometry.bounds, [[0., -5., 0.], [5., 0., 7.]]);
}

#[test]
fn glb_custom_inputs_follow_flat_corners_and_normalized_accessor_values() {
    let (mut document, mut bytes, _) = fixture();
    let indices = view(
        &mut document,
        &mut bytes,
        &[2, 0, 0, 0, 1, 0, 1, 0, 0, 0, 2, 0],
    );
    let accessor = &mut document["accessors"][5];
    accessor["bufferView"] = json!(indices);
    accessor["count"] = json!(6);
    let attributes = document["meshes"][0]["primitives"][0]["attributes"]
        .as_object_mut()
        .unwrap();
    attributes.remove("NORMAL");
    attributes.insert("_PanelPair".into(), json!(2));
    attributes.insert("_PanelWord".into(), json!(3));
    let item = imported(glb(document.clone(), bytes.clone())).unwrap();
    let mesh = &item.geometry.meshes[0];
    let pair = &mesh.vertex_attributes["_PanelPair"];
    assert_eq!(pair.components, 2);
    assert_eq!(
        pair.values.as_ref(),
        &[0., 1., 0., 0., 1., 0., 1., 0., 0., 0., 0., 1.]
    );
    assert_eq!(mesh.vertex_attributes["_PanelWord"].components, 4);
    assert_eq!(mesh.vertex_attributes["_PanelWord"].values.len(), 24);
    document["meshes"][0]["primitives"][0]["attributes"]["_panelpair"] = json!(2);
    let error = imported(glb(document, bytes)).unwrap_err();
    assert!(
        error.message.contains("Invalid or ambiguous mesh input"),
        "{error:?}"
    );
}

#[test]
fn glb_sparse_positions_and_external_bytes_are_identity_inputs() {
    let (mut document, mut bytes, png) = fixture();
    let indices = view(&mut document, &mut bytes, &[1, 2]);
    let values = view(
        &mut document,
        &mut bytes,
        &floats(&[1., 0., 0., 0., 1., 0.]),
    );
    document["accessors"][0] = json!({"componentType":5126,"count":3,"type":"VEC3","sparse":{"count":2,"indices":{"bufferView":indices,"componentType":5121},"values":{"bufferView":values}}});
    document["images"][0] = json!({"uri":"../textures/finish.png"});
    let bytes = glb(document, bytes);
    let definition = definition(
        &json!({"format":"studiospec-geometry","version":1,"id":"external","parts": [{"id":"model","generator": {"kind":"glb","asset":"models/input.glb"}}]}),
    );
    let png: Arc<[u8]> = png.into();
    let reads = Cell::new(0);
    let reader = |name: &str| match name {
        "models/input.glb" => Ok(bytes.clone()),
        "textures/finish.png" => {
            reads.set(reads.get() + 1);
            Ok(png.clone())
        }
        _ => absent(name),
    };
    let generated = item::generate(&definition, &Values::new(), &reader, &|| false).unwrap();
    assert_eq!(reads.get(), 1);
    assert_eq!(
        generated.geometry.meshes[0].positions,
        vec![[0., 0., 0.], [1., 0., 0.], [0., 0., 1.]]
    );
    assert!(
        generated
            .provenance
            .assets
            .contains_key("textures/finish.png")
    );
    let changed: Arc<[u8]> = image::encode(&image::Image {
        width: 1,
        height: 1,
        rgba: vec![9, 8, 7, 6],
        mime: "image/png",
    })
    .unwrap()
    .into();
    let prepared = item::prepare(
        &definition,
        &Values::new(),
        &|name| {
            if name == "models/input.glb" {
                Ok(bytes.clone())
            } else {
                Ok(changed.clone())
            }
        },
        &|| false,
    )
    .unwrap();
    assert_ne!(prepared.geometry_key, generated.geometry_key);
    assert!(
        item::prepare(
            &definition,
            &Values::new(),
            &|name| if name == "models/input.glb" {
                Ok(bytes.clone())
            } else {
                absent(name)
            },
            &|| false
        )
        .is_err()
    );
    assert_eq!(
        item::generate(&definition, &Values::new(), &reader, &|| false)
            .unwrap()
            .geometry_key,
        generated.geometry_key
    );
}

#[test]
fn malformed_or_unsupported_glb_fails_without_poisoning_next_import() {
    let (document, bytes, _) = fixture();
    let changes: Vec<(&str, Value)> = vec![
        ("/accessors/0/count", json!(500001)),
        ("/accessors/0/byteOffset", json!(999999)),
        ("/accessors/5/componentType", json!(5126)),
        ("/nodes/1/children", json!([0])),
        ("/nodes/1/scale", json!([0., 1., 1.])),
        ("/meshes/0/primitives/0/material", json!(999)),
        ("/materials/0/normalTexture/texCoord", json!(7)),
        ("/skins", json!([{}])),
        ("/extensionsRequired", json!(["KHR_draco_mesh_compression"])),
        ("/meshes/0/primitives/0/attributes/COLOR_1", json!(4)),
        ("/images/0/uri", json!("../../escape.png")),
    ];
    for (pointer, value) in changes {
        let mut malformed = document.clone();
        let (parent, key) = pointer.rsplit_once('/').unwrap();
        malformed
            .pointer_mut(parent)
            .unwrap()
            .as_object_mut()
            .unwrap()
            .insert(key.into(), value);
        let error = imported(glb(malformed, bytes.clone())).unwrap_err();
        assert!(error.code.starts_with("ITEM_GLB"), "{pointer}: {error}");
        assert_eq!(error.source, "models/input.glb");
    }
    let mut truncated = glb(document.clone(), bytes.clone()).to_vec();
    truncated.pop();
    assert!(imported(truncated.into()).is_err());
    assert_eq!(
        imported(glb(document, bytes))
            .unwrap()
            .geometry
            .meshes
            .len(),
        1
    );
}

#[test]
fn imported_sampler_and_uv_state_is_retained_until_delivery_admission() {
    let (mut document, bytes, _) = fixture();
    document["materials"][0]["normalTexture"]["texCoord"] = json!(1);
    document["materials"][0]["normalTexture"]["extensions"] =
        json!({"KHR_texture_transform":{"offset":[0.25,0.5],"scale":[2.,3.],"rotation":0.1}});
    document["samplers"] = json!([{"wrapS":33071,"minFilter":9728}]);
    document["textures"][0]["sampler"] = json!(0);
    let generated = imported(glb(document, bytes)).unwrap();
    let material = &generated.geometry.imported_materials["material/0"];
    assert_eq!(material.textures["normal"].tex_coord, 1);
    assert_eq!(
        material.textures["normal"].transform.as_ref().unwrap()["offset"],
        json!([0.25, 0.5])
    );
    assert_eq!(material.textures["normal"].sampler["wrapS"], 33071);
    assert!(material.ensure_scene_compatible().is_err());
}

#[test]
fn semantic_diagnostics_locate_escaped_keys_and_utf16_ranges() {
    let text = "{\n  \"format\":\"studiospec-geometry\",\"version\":1,\"id\":\"pipe\",\n  \"parameters\":{\"finish/tint\":{\"type\":\"choice\",\"role\":\"finish\",\"default\":\"港🧱\",\"choices\":[\"港🧱\"]}},\n  \"parts\": [{\"id\":\"pipe\",\"generator\": {\"kind\":\"pipe\",\"length\":-2,\"radius\":0.1}}],\"attachments\":[{\"name\":\"start\",\"position\":[0,0,0],\"direction\":[0,0,-1]},{\"name\":\"end\",\"position\":[0,0,-2],\"direction\":[0,0,1]}]\n  }";
    let definition = item::parse("unicode.geometry.json", text).unwrap();
    let mut error = item::generate(&definition, &Values::new(), &absent, &|| false).unwrap_err();
    item::locate_diagnostic(text, &mut error);
    let start = text.find("-2").unwrap();
    assert_eq!(error.offset, Some(text[..start].encode_utf16().count()));
    assert_eq!(error.end, Some(text[..start + 2].encode_utf16().count()));
    assert_eq!(error.line, Some(4));
    let mut error = definition
        .resolve_parameters(&BTreeMap::from([("finish/tint".into(), json!("bad"))]))
        .unwrap_err();
    assert_eq!(error.pointer, "/parameters/finish~1tint");
    item::locate_diagnostic(text, &mut error);
    let start = text.find("{\"type\"").unwrap();
    assert_eq!(error.offset, Some(text[..start].encode_utf16().count()));
    let broken = text.replace("\"radius\":0.1", "\"radius\":wat");
    let syntax = item::parse("bad.geometry.json", &broken).unwrap_err();
    assert_eq!(syntax.code, "ITEM_JSON");
    assert!(syntax.offset.is_some());
    assert!(syntax.end > syntax.offset);
}

#[test]
fn instanced_unused_vertices_cannot_bypass_placed_geometry_allowance() {
    let mut positions = vec![0f32; 10_000 * 3];
    positions[3] = 1.;
    positions[7] = 1.;
    let mut bytes = floats(&positions);
    bytes.extend([0, 0, 1, 0, 2, 0]);
    bytes.extend([0, 0]);
    bytes.extend(floats(&[0., 0., 1.].repeat(10_000)));
    // One placement of the 10,000-vertex source past the placed allowance, of which only
    // three vertices each are referenced.
    let placements = superspec_types::limits::MAX_MODEL_VERTICES / 10_000 + 1;
    assert_eq!(superspec_types::limits::MAX_MODEL_VERTICES % 10_000, 0);
    let document = json!({"asset":{"version":"2.0"},"buffers":[{"byteLength":bytes.len()}],
        "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":120_000},{"buffer":0,"byteOffset":120_000,"byteLength":6},{"buffer":0,"byteOffset":120_008,"byteLength":120_000}],
        "accessors":[{"bufferView":0,"componentType":5126,"count":10_000,"type":"VEC3"},{"bufferView":1,"componentType":5123,"count":3,"type":"SCALAR"},{"bufferView":2,"componentType":5126,"count":10_000,"type":"VEC3"}],
        "meshes":[{"primitives":[{"attributes":{"POSITION":0,"NORMAL":2},"indices":1}]}],
        "nodes":(0..placements).map(|_|json!({"mesh":0})).collect::<Vec<_>>(),
        "scenes":[{"nodes":(0..placements).collect::<Vec<_>>()}]});
    let error = imported(glb(document, bytes)).unwrap_err();
    assert!(
        error.message.contains("Placed item vertex allowance"),
        "{error}"
    );
    let (document, bytes, _) = fixture();
    assert!(imported(glb(document, bytes)).is_ok());
}

#[test]
fn normal_map_delivery_keeps_original_uv_basis_and_authored_handedness() {
    let (mut document, mut bytes, _) = fixture();
    document["nodes"] = json!([{"mesh":0}]);
    document["scenes"] = json!([{"nodes":[0]}]);
    document["meshes"][0]["primitives"][0]["attributes"]
        .as_object_mut()
        .unwrap()
        .remove("TANGENT");
    for vertex in 0..3 {
        bytes[vertex * 32 + 12..vertex * 32 + 24].copy_from_slice(&floats(&[0., 0., 1.]));
    }
    let normal = image::encode(&image::Image {
        width: 1,
        height: 1,
        rgba: vec![128, 255, 128, 255],
        mime: "image/png",
    })
    .unwrap();
    let image_view = view(&mut document, &mut bytes, &normal);
    document["images"][0]["bufferView"] = json!(image_view);
    let generated = imported(glb(document, bytes)).unwrap();
    let mesh = &generated.geometry.meshes[0];
    assert_eq!(&*generated.geometry.images[0].bytes, normal);
    let original = item::delivery_tangents(mesh).unwrap();
    assert_eq!(original, vec![[1., 0., 0., 1.]; 3]);
    let mut flipped = mesh.clone();
    for uv in &mut flipped.uvs {
        uv[1] = 1. - uv[1];
    }
    let recomputed = item::delivery_tangents(&flipped).unwrap();
    assert_eq!(recomputed, vec![[1., 0., 0., -1.]; 3]);
    flipped.tangents = original.clone();
    assert_eq!(item::delivery_tangents(&flipped).unwrap(), original);
    // A normal-map +Y sample must remain +Z in this converted X/Z face.
    let tangent = original[0];
    let normal = mesh.normals[0];
    assert_eq!(
        superspec_geometry::math::scale(
            superspec_geometry::math::cross(normal, [tangent[0], tangent[1], tangent[2]]),
            tangent[3]
        ),
        [0., 0., 1.]
    );
    flipped.tangents.clear();
    flipped.uvs.fill([0.; 2]);
    let fallback = item::delivery_tangents(&flipped).unwrap();
    for tangent in fallback {
        assert!(tangent.iter().all(|v| v.is_finite()));
        assert_eq!(tangent[1], 0.);
    }
}

#[test]
fn exposed_hex_color_resolves_to_a_valid_linear_material_parameter() {
    use superspec_engine::materialspec::program;
    let mut value = pipe();
    value["parameters"]["paint"] = json!({"type":"color","role":"finish","default":"#8040ff"});
    value["slots"]["surface"]["parameters"]["tint"] = json!({"parameter":"paint"});
    let definition = definition(&value);
    let generated = item::generate(&definition, &Values::new(), &absent, &|| false).unwrap();
    let request = &generated.materials["surface"];
    let source = r#"import { defineMaterial, param, vec3 } from "@superspec/material/v1";
const tint = param.vec3({ default: vec3(1, 1, 1) });
const roughness = param.scalar({ default: 0.4 });
export default defineMaterial({ base: { baseColor: tint, roughness } });
"#;
    let program = program::compile(&program::Sources {
        entry: request.entry.clone(),
        modules: BTreeMap::from([(request.entry.clone(), source.into())]),
    })
    .unwrap();
    let output = program
        .evaluate(
            &program::Inputs {
                parameters: request.parameters.clone(),
                ..Default::default()
            },
            &program::Sample::default(),
        )
        .unwrap();
    assert_eq!(output.base_color, superspec_types::color::srgb("#8040ff"));
    let prepared = item::prepare(
        &definition,
        &BTreeMap::from([("paint".into(), json!([0.1, 0.2, 0.3]))]),
        &absent,
        &|| false,
    )
    .unwrap();
    assert_eq!(prepared.geometry_key, generated.geometry_key);
    assert_eq!(
        prepared.materials["surface"].parameters["tint"],
        json!([0.1, 0.2, 0.3])
    );
}

#[test]
fn missing_normals_produce_flat_faces_and_ignore_authored_tangents() {
    let mut bytes = floats(&[0., 0., 0., 1., 0., 0., 0., 1., 0., 0., 0., 1.]);
    bytes.extend(floats(&[1., 0., 0., 1.].repeat(4)));
    bytes.extend([0, 0, 1, 0, 2, 0, 0, 0, 3, 0, 1, 0]);
    let document = json!({"asset":{"version":"2.0"},"buffers":[{"byteLength":bytes.len()}],
        "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":48},{"buffer":0,"byteOffset":48,"byteLength":64},{"buffer":0,"byteOffset":112,"byteLength":12}],
        "accessors":[{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3"},{"bufferView":1,"componentType":5126,"count":4,"type":"VEC4"},{"bufferView":2,"componentType":5123,"count":6,"type":"SCALAR"}],
        "meshes":[{"primitives":[{"attributes":{"POSITION":0,"TANGENT":1},"indices":2}]}],"nodes":[{"mesh":0}],"scenes":[{"nodes":[0]}]});
    let generated = imported(glb(document, bytes)).unwrap();
    let mesh = &generated.geometry.meshes[0];
    assert_eq!(mesh.positions.len(), 6);
    assert_eq!(mesh.indices, [0, 1, 2, 3, 4, 5]);
    assert_eq!(&mesh.normals[..3], &[[0., -1., 0.]; 3]);
    assert_eq!(&mesh.normals[3..], &[[0., 0., 1.]; 3]);
    assert!(mesh.tangents.is_empty());
    assert_eq!(mesh.positions[0], mesh.positions[3]);
}

#[test]
fn flat_glb_normals_omit_strip_joins_and_report_zero_area_faces() {
    let positions = floats(&[0., 0., 0., 1e-9, 0., 0., 0., 1e-9, 0., 1e-9, 1e-9, 0.]);
    let scene = |mode, indices: &[u16]| {
        let vertices = positions.len();
        let indices_bytes = indices.len() * 2;
        let mut bytes = positions.clone();
        bytes.extend(indices.iter().flat_map(|i| i.to_le_bytes()));
        glb(
            json!({"asset":{"version":"2.0"},"buffers":[{}],
            "bufferViews":[{"buffer":0,"byteLength":vertices},{"buffer":0,"byteOffset":vertices,"byteLength":indices_bytes}],
            "accessors":[{"bufferView":0,"componentType":5126,"count":4,"type":"VEC3"},
                {"bufferView":1,"componentType":5123,"count":indices.len(),"type":"SCALAR"}],
            "meshes":[{"primitives":[{"mode":mode,"attributes":{"POSITION":0},"indices":1}]}],
            "nodes":[{"mesh":0}],"scenes":[{"nodes":[0]}]}),
            bytes,
        )
    };
    let item = imported(scene(5, &[0, 1, 2, 2, 2, 1, 3])).unwrap();
    let mesh = &item.geometry.meshes[0];
    assert_eq!(mesh.indices, [0, 1, 2, 3, 4, 5]);
    assert_eq!(mesh.normals, [[0., -1., 0.]; 6]);
    let error = imported(scene(4, &[0, 1, 2, 2, 2, 3])).unwrap_err();
    assert_eq!(error.source, "models/input.glb");
    assert_eq!(error.pointer, "/meshes/0/primitives/0");
    assert!(error.message.contains("Triangle 1 has no flat normal"));
}

#[test]
fn retained_item_charge_covers_extra_attributes_and_enforces_the_store_limit() {
    use superspec_engine::runtime::dependencies::{Node, Plan, Runtime};
    let mut rich =
        item::generate(&definition(&pipe()), &Values::new(), &absent, &|| false).unwrap();
    let before = rich.retained_bytes();
    let geometry = Arc::make_mut(&mut rich.geometry);
    let mesh = &mut geometry.meshes[0];
    let count = mesh.positions.len();
    mesh.colors = vec![[1.; 4]; count];
    mesh.tangents = vec![[1., 0., 0., 1.]; count];
    for set in 1..=7 {
        mesh.additional_uvs.insert(set, vec![[0.25, 0.75]; count]);
    }
    let attributes = count * (2 * 4 + 7 * 2) * std::mem::size_of::<f64>();
    let after = rich.retained_bytes();
    assert!(after >= before + attributes);
    let colors = &mut Arc::make_mut(&mut rich.geometry).meshes[0].colors;
    colors.clear();
    assert_eq!(
        rich.retained_bytes(),
        after,
        "Clearing elements does not release their retained allocation."
    );
    let plan = Plan::new(
        vec![Node {
            id: "item".into(),
            implementation: "retention-test".into(),
            inputs: vec![1],
            dependencies: vec![],
            source: None,
        }],
        vec!["item".into()],
    )
    .unwrap();
    for (limit, expected_builds) in [(before + attributes / 2, 2), (after, 1)] {
        let runtime = Runtime::new(limit);
        let builds = Cell::new(0);
        for revision in 1..=2 {
            runtime
                .run(revision, &plan, &|| false, |_, _, _| {
                    builds.set(builds.get() + 1);
                    let value = rich.clone();
                    let bytes = value.retained_bytes();
                    Ok((value, bytes))
                })
                .unwrap();
        }
        assert_eq!(
            builds.get(),
            expected_builds,
            "Attribute-heavy artifacts must be delivered but not retained past the configured limit."
        );
    }
    let before = rich.retained_bytes();
    let payload = "retained metadata ".repeat(1024);
    let geometry = Arc::make_mut(&mut rich.geometry);
    geometry.nodes[0].extras = Some(json!({"nested":[payload.clone()]}));
    geometry
        .imported_materials
        .get_mut("surface")
        .unwrap()
        .extensions
        .insert("TEST_metadata".into(), json!({"payload":payload.clone()}));
    let encoded = image::encode(&image::Image {
        width: 32,
        height: 32,
        rgba: (0..4096).map(|i| (i * 37) as u8).collect(),
        mime: "image/png",
    })
    .unwrap();
    let encoded_bytes = encoded.len();
    geometry.images.push(item::ItemImage {
        id: "retained-image".into(),
        mime: "image/png".into(),
        bytes: encoded.into(),
    });
    rich.provenance
        .parameters
        .insert("record".into(), json!({"payload":payload.clone()}));
    assert!(rich.retained_bytes() >= before + payload.len() * 3 + encoded_bytes);
    assert!(rich.retained_bytes() > rich.geometry.retained_bytes());
}

#[test]
fn native_vertex_sharing_preserves_all_corner_attributes_and_unreferenced_bounds() {
    let mut mesh = item::ItemMesh {
        crease_owner: None,
        vertex_attributes: Default::default(),
        id: "seams".into(),
        material_slot: "metal".into(),
        positions: vec![[0., 0., 0.]; 8],
        normals: vec![[0., 0., 1.]; 8],
        uvs: vec![[0., 0.]; 8],
        colors: vec![[1.; 4]; 8],
        tangents: vec![[1., 0., 0., 1.]; 8],
        additional_uvs: BTreeMap::from([(2, vec![[0., 1.]; 8])]),
        indices: vec![0, 2, 3, 1, 4, 5, 1, 5, 6],
        roles: vec![],
    };
    mesh.normals[2] = [0., 1., 0.];
    let neighboring_uv = 1.0 + f64::EPSILON;
    mesh.uvs[3][0] = neighboring_uv;
    mesh.colors[4][2] = 0.5;
    mesh.tangents[5][3] = -1.;
    mesh.additional_uvs.get_mut(&2).unwrap()[6][1] = 0.;
    mesh.positions[7] = [9.; 3];
    mesh.share_vertices();
    assert_eq!(mesh.positions.len(), 7);
    assert_eq!(mesh.indices, [0, 1, 2, 0, 3, 4, 0, 4, 5]);
    assert_eq!(mesh.positions[6], [9.; 3]);
    assert_eq!(mesh.normals[1], [0., 1., 0.]);
    assert_eq!(mesh.uvs[2], [neighboring_uv, 0.]);
    assert_eq!(mesh.colors[3][2], 0.5);
    assert_eq!(mesh.tangents[4][3], -1.);
    assert_eq!(mesh.additional_uvs[&2][5], [0., 0.]);
    mesh.tangents.clear();
    mesh.additional_uvs.clear();
    mesh.share_vertices();
    assert_eq!(mesh.positions.len(), 5);
    assert_eq!(mesh.indices, [0, 1, 2, 0, 3, 0, 0, 0, 0]);
}

/// AML `<visual-mesh>` (and `migrate`) and the item reader agree on glTF's axes: both read the
/// file as Y-up and produce the shared right-handed Z-up space.
#[test]
fn visual_mesh_imports_and_items_read_glb_axes_alike() {
    let (mut document, bytes, _) = fixture();
    document["nodes"] = json!([{"mesh": 0}]);
    document["scenes"] = json!([{"nodes": [0]}]);
    let bytes = glb(document, bytes);
    let item = imported(bytes.clone()).unwrap();
    let imported = superspec_engine::geometry_recipes::imports::glb(&bytes, &|| false).unwrap();
    let from_item: Vec<[f64; 3]> = item.geometry.meshes[0]
        .positions
        .iter()
        .map(|p| [p[0] as f64, p[1] as f64, p[2] as f64])
        .collect();
    assert_eq!(from_item, vec![[0., 0., 0.], [1., 0., 0.], [0., 0., 1.]]);
    for point in &from_item {
        assert!(
            imported
                .points
                .iter()
                .any(|p| (0..3).all(|i| (p[i] - point[i]).abs() < 1e-9)),
            "{point:?} is missing from the visual-mesh import {:?}",
            imported.points
        );
    }
}

#[test]
fn composed_items_use_their_finish_choice_without_a_project_slot_override() {
    use superspec_engine::{Session, authoring::Project};
    let entry = "@standard/concrete/wall-panel.geometry.json";
    let definition = superspec_catalog::text(entry).unwrap();
    let make = |finish| {
        serde_json::from_value::<Project>(json!({
            "schemaVersion": 1, "kind": "geometry", "entry": entry, "resolution": 32,
            "modules": { (entry): definition },
            "models": [{ "id": "panel", "kind": "geometry", "entry": entry,
                "parameters": { "finish": finish } }],
        }))
        .unwrap()
    };
    let mut session = Session::default();
    let read_image = |name: &str| {
        let asset =
            superspec_catalog::asset(name).ok_or_else(|| format!("Unexpected companion {name}"))?;
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        std::fs::read(root.join(asset.source))
            .map(Into::into)
            .map_err(|error| format!("{name}: {error}"))
    };
    let photographic = session
        .build_project(&make("Photographic"), 1, &read_image, &|| false)
        .unwrap()
        .scene(1)
        .unwrap();
    let painterly = session
        .build_project(&make("Painterly"), 2, &read_image, &|| false)
        .unwrap()
        .scene(2)
        .unwrap();
    assert!(
        photographic
            .manifest
            .materials
            .iter()
            .any(|material| material.texture.is_some())
    );
    assert!(
        painterly
            .manifest
            .materials
            .iter()
            .any(|material| material.texture.is_some())
    );
    assert_eq!(
        photographic.manifest.colliders,
        painterly.manifest.colliders
    );
    assert_eq!(photographic.positions, painterly.positions);
    assert_ne!(photographic.asset_bytes, painterly.asset_bytes);
}
