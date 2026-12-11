use superspec_engine::{Scene, compile};

fn scene(body: &str) -> Scene {
    compile(
        &format!(r#"<architecture version="1" id="test">{body}</architecture>"#),
        1,
    )
    .unwrap()
}
fn measure(scene: &Scene) -> (f64, f64) {
    let mut volume = 0.;
    let mut area = 0.;
    for mesh in &scene.manifest.meshes {
        if !scene.manifest.colliders.contains(&mesh.id) {
            continue;
        }
        for t in scene.indices[mesh.index_start..mesh.index_start + mesh.index_count]
            .as_chunks::<3>()
            .0
        {
            let p = t.map(|i| {
                let start = (mesh.vertex_start + i as usize) * 3;
                [
                    scene.positions[start] as f64,
                    scene.positions[start + 1] as f64,
                    scene.positions[start + 2] as f64,
                ]
            });
            use superspec_geometry::math::{cross, dot, length, sub};
            volume += dot(p[0], cross(p[1], p[2])) / 6.;
            area += length(cross(sub(p[1], p[0]), sub(p[2], p[0]))) / 2.;
        }
    }
    (volume, area)
}
fn near(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-5, "{actual} != {expected}");
}

fn collision_meshes(scene: &Scene) -> impl Iterator<Item = (&[f32], &[u32])> {
    scene
        .manifest
        .meshes
        .iter()
        .filter(|mesh| scene.manifest.colliders.contains(&mesh.id))
        .map(|mesh| {
            (
                &scene.positions
                    [mesh.vertex_start * 3..(mesh.vertex_start + mesh.vertex_count) * 3],
                &scene.indices[mesh.index_start..mesh.index_start + mesh.index_count],
            )
        })
}

fn visible_material_area(scene: &Scene, material: &str) -> f64 {
    use superspec_geometry::math::{cross, length, sub};

    let mut area = 0.;
    for mesh in scene
        .manifest
        .meshes
        .iter()
        .filter(|mesh| mesh.visible && mesh.material.as_deref() == Some(material))
    {
        for triangle in scene.indices[mesh.index_start..mesh.index_start + mesh.index_count]
            .as_chunks::<3>()
            .0
        {
            let [a, b, c] = triangle.map(|index| {
                let start = (mesh.vertex_start + index as usize) * 3;
                std::array::from_fn(|axis| f64::from(scene.positions[start + axis]))
            });
            area += length(cross(sub(b, a), sub(c, a))) / 2.;
        }
    }
    area
}
fn ray(scene: &Scene, origin: [f64; 3], direction: [f64; 3]) -> f64 {
    use superspec_geometry::math::*;
    let mut distance = f64::INFINITY;
    for mesh in &scene.manifest.meshes {
        if !scene.manifest.colliders.contains(&mesh.id) {
            continue;
        }
        for t in scene.indices[mesh.index_start..mesh.index_start + mesh.index_count]
            .as_chunks::<3>()
            .0
        {
            let p = t.map(|i| {
                let offset = (mesh.vertex_start + i as usize) * 3;
                [
                    scene.positions[offset] as f64,
                    scene.positions[offset + 1] as f64,
                    scene.positions[offset + 2] as f64,
                ]
            });
            let e1 = sub(p[1], p[0]);
            let e2 = sub(p[2], p[0]);
            let h = cross(direction, e2);
            let den = dot(e1, h);
            if den.abs() < 1e-10 {
                continue;
            }
            let s = sub(origin, p[0]);
            let u = dot(s, h) / den;
            let q = cross(s, e1);
            let v = dot(direction, q) / den;
            let d = dot(e2, q) / den;
            if u >= -1e-7 && v >= -1e-7 && u + v <= 1. + 1e-7 && d > 1e-7 {
                distance = distance.min(d);
            }
        }
    }
    distance
}

#[test]
fn physical_composition_removes_buried_faces() {
    for (kind, volume, area) in [
        ("union", 12., 32.),
        ("assembly", 12., 32.),
        ("intersect", 4., 16.),
        ("subtract", 4., 16.),
    ] {
        let output = scene(&format!(
            r#"<{kind} id="parts"><box id="a" width="2" depth="2" height="2"/><box id="b" width="2" depth="2" height="2" position="1 0 0"/></{kind}>"#
        ));
        let (v, a) = measure(&output);
        near(v, volume);
        near(a, area);
    }
}
#[test]
fn holed_extrusion_and_reflected_nonuniform_instance() {
    let output = scene(
        r#"<profile id="p" points="0 0;4 0;4 4;0 4"><hole points="1 1;1 3;3 3;3 1"/></profile><extrusion id="e" profile="p" distance="3"/>"#,
    );
    let (v, a) = measure(&output);
    near(v, 36.);
    near(a, 96.);
    let output = scene(
        r#"<definition id="part"><box id="a"/></definition><instance id="one" ref="part" scale="-2 3 4" position="2 0 0"/>"#,
    );
    near(measure(&output).0, 24.);
    let mesh = output
        .manifest
        .meshes
        .iter()
        .find(|m| m.id == "one/a")
        .unwrap();
    assert_eq!(mesh.bounds, [[0., 0., 0.], [2., 3., 4.]]);
}
#[test]
fn wall_opening_is_a_physical_cut() {
    let output = scene(
        r#"<path id="p" points="0 0 0;4 0 0"/><wall id="w" path="p" height="3" thickness="0.2"/><opening id="door" host="w" center="2 1" width="1" height="2"/>"#,
    );
    near(measure(&output).0, 2.);
    for (x, z) in [(2., 1.), (1.51, 0.01), (2.49, 1.99)] {
        assert!(ray(&output, [x, -1., z], [0., 1., 0.]).is_infinite());
    }
    for (x, z) in [(1.49, 1.), (2.51, 1.), (2., 2.01)] {
        near(ray(&output, [x, -1., z], [0., 1., 0.]), 0.9);
    }
}

#[test]
fn wall_finish_follows_the_directed_path_through_a_cut_and_reflection() {
    let forward = "0 0 0; 4 0 0; 4 3 0";
    let reversed = "4 3 0; 4 0 0; 0 0 0";
    let finishes = r#"
        <face-material id="streetside" host="w" face="front" material="outer"/>
        <face-material id="roomside" host="w" face="back" material="inner"/>
    "#;

    for (path, opening, transform, expected) in [
        (forward, 2., "", [20.6, 19.4, 0.8]),
        (reversed, 5., "", [19.4, 20.6, 0.8]),
        (
            forward,
            2.,
            r#"scale="-2 3 1" rotation="0 0 27" position="4 6 2""#,
            [50.5, 47.5, 3.6],
        ),
    ] {
        let render = |assignments| {
            scene(&format!(
                r##"
                <material id="outer" color="#aa2911"/>
                <material id="inner" color="#326aa2"/>
                <material id="reveal" color="#112233"/>
                <path id="axis" points="{path}"/>
                <definition id="segment">
                  <wall id="w" path="axis" height="3" thickness="0.2"/>
                  <opening id="cut" host="w" center="{opening} 1.5" width="1" height="1"
                           reveal-material="reveal"/>
                  {assignments}
                </definition>
                <instance id="placed" ref="segment" {transform}/>
                "##,
            ))
        };
        let original = render("");
        let painted = render(finishes);
        // The outside miter adds 0.1 m to each leg and the inside removes it. The
        // opening subtracts a square meter from each broad face before placement.
        for (material, expected) in ["outer", "inner", "reveal"].into_iter().zip(expected) {
            near(visible_material_area(&painted, material), expected);
        }
        assert!(collision_meshes(&original).eq(collision_meshes(&painted)));
    }
}

#[test]
fn wall_finish_covers_every_sampled_facet_of_an_arc() {
    let output = scene(
        r##"
        <material id="outer" color="#aa2911"/>
        <material id="inner" color="#326aa2"/>
        <path id="axis"><arc center="0 0 0" radii="4 4" sweep="90"/></path>
        <wall id="w" path="axis" height="2" thickness="0.2"/>
        <face-material id="streetside" host="w" face="front" material="outer"/>
        <face-material id="roomside" host="w" face="back" material="inner"/>
        "##,
    );
    let outer = visible_material_area(&output, "outer");
    let inner = visible_material_area(&output, "inner");
    assert!((outer - 4.1 * std::f64::consts::PI).abs() < 0.08, "{outer}");
    assert!((inner - 3.9 * std::f64::consts::PI).abs() < 0.08, "{inner}");
    // With the two broad faces assigned, the original material covers only the
    // thin top, bottom, and two end caps of this quarter-circle wall.
    let default_area = visible_material_area(&output, "default");
    assert!((default_area - (0.8 * std::f64::consts::PI + 0.8)).abs() < 0.02);
}

#[test]
fn closed_wall_miters_both_sides_at_its_closing_station() {
    let output = scene(
        r##"
        <material id="outer" color="#aa2911"/>
        <material id="inner" color="#326aa2"/>
        <path id="axis" points="0 0 0; 4 0 0; 4 3 0; 0 3 0" closed="true"/>
        <wall id="w" path="axis" height="2" thickness="0.2"/>
        <face-material id="streetside" host="w" face="front" material="outer"/>
        <face-material id="roomside" host="w" face="back" material="inner"/>
        "##,
    );
    // A 0.2 m wall centered on a 4 x 3 m loop encloses a 3.8 x 2.8 m courtyard.
    near(measure(&output).0, 2. * (4.2 * 3.2 - 3.8 * 2.8));
    near(visible_material_area(&output, "outer"), 4. * (4.2 + 3.2));
    near(visible_material_area(&output, "inner"), 4. * (3.8 + 2.8));
    near(
        visible_material_area(&output, "default"),
        2. * (4.2 * 3.2 - 3.8 * 2.8),
    );
}

#[test]
fn stair_undersides_retain_distinct_physical_volumes() {
    for (underside, thickness, volume) in [
        ("filled", 0.3, 2.7),
        ("sloped", 0.3, 1.2),
        ("stepped", 0.3, 0.9),
        ("separate", 0.1, 0.3),
        ("custom", 0.3, 1.65),
    ] {
        let custom = if underside == "custom" {
            r#" underside-profile="soffit""#
        } else {
            ""
        };
        let output = scene(&format!(
            r#"<path id="p" points="0 0 0;3 0 1"/><path id="soffit" points="0 -0.2 0;3 0.3 0"/><stairs id="s" path="p" width="1" count="5" thickness="{thickness}" underside="{underside}"{custom}/>"#
        ));
        near(measure(&output).0, volume);
        for i in 0..5 {
            for fraction in [0.2, 0.8] {
                near(
                    ray(
                        &output,
                        [(i as f64 + fraction) * 0.6, 0., 2.],
                        [0., 0., -1.],
                    ),
                    2. - (i + 1) as f64 * 0.2,
                );
            }
        }
        if underside == "separate" {
            assert!(ray(&output, [-1., 0., 0.05], [1., 0., 0.]).is_infinite());
        }
    }
    let descending = scene(
        r#"<path id="p" points="0 0 1;3 0 0"/><stairs id="s" path="p" width="1" count="5"/>"#,
    );
    for i in 0..5 {
        for fraction in [0.2, 0.8] {
            near(
                ray(
                    &descending,
                    [(i as f64 + fraction) * 0.6, 0., 2.],
                    [0., 0., -1.],
                ),
                2. - (5 - i) as f64 * 0.2,
            );
        }
    }
}

#[test]
fn maintained_circulation_fixture() {
    let output = compile(
        include_str!("../../../tests/fixtures/aml/circulation.aml"),
        1,
    )
    .unwrap();
    assert!(output.manifest.meshes.iter().any(|m| m.id == "sloped-rail"));
}

#[test]
fn terrain_grading_preserves_road_crossfall_transitions_and_host_frame() {
    let heights = vec!["0"; 81].join(" ");
    for placement in ["", r#"position="10 20 3" rotation="0 0 90" scale="2 1 2""#] {
        let output = scene(&format!(
            r#"<terrain id="ground" columns="9" rows="9" heights="{heights}" {placement}/><path id="road" points="1 4 1;7 4 4"/><grade id="g" host="ground" path="road" width="2" cross-slope="0.25" transition="2"/>"#
        ));
        if placement.is_empty() {
            for (y, z) in [
                (3., 2.25),
                (4., 2.5),
                (5., 2.75),
                (1., 0.),
                (7., 0.),
                (2., 1.125),
                (6., 1.375),
            ] {
                near(ray(&output, [4., y, 10.], [0., 0., -1.]), 10. - z);
            }
        } else {
            near(ray(&output, [5., 28., 10.], [0., 0., -1.]), 1.5);
        }
    }
}

#[test]
fn terrain_png_and_closure_preserve_local_heights() {
    let output = scene(
        r#"<terrain id="ground" columns="2" rows="2" heights="1 1 1 1" cell-size="2 2" base="0" position="0 0 10" scale="1 1 2"/>"#,
    );
    near(measure(&output).0, 8.);
    let raster = superspec_codec::heightmap::decode(include_bytes!(
        "../../../tests/fixtures/aml/terrain-course/hill.png"
    ))
    .unwrap();
    assert_eq!((raster.width, raster.height), (5, 5));
    assert_eq!(raster.samples.iter().map(|v| *v as u32).sum::<u32>(), 2395);
    let png = include_bytes!("../../../tests/fixtures/aml/asymmetric-heightmap.png");
    for flip in [false, true] {
        let source = format!(
            r#"<architecture version="1" id="map"><terrain id="ground" heightmap="height.png" min-height="1" max-height="4" cell-size="2 3" flip-y="{flip}" position="10 20 5" scale="1 1 2"/></architecture>"#
        );
        let compiled = superspec_engine::compile_with_assets(&source, 0, &|path| {
            assert_eq!(path, "height.png");
            Ok(png.to_vec())
        })
        .unwrap();
        for (x, y, z) in [
            (0., 0., if flip { 3. } else { 1. }),
            (2., 0., if flip { 4. } else { 2. }),
            (0., 3., if flip { 1. } else { 3. }),
            (2., 3., if flip { 2. } else { 4. }),
        ] {
            near(
                ray(&compiled, [10. + x, 20. + y, 20.], [0., 0., -1.]),
                20. - (5. + 2. * z),
            );
        }
        for broken in [
            png[..png.len() - 1].to_vec(),
            [png.as_slice(), &[0]].concat(),
        ] {
            let failure =
                superspec_engine::compile_with_assets(&source, 1, &|_| Ok(broken.clone()))
                    .unwrap_err();
            assert!(failure.objects.contains(&"ground".into()));
            assert!(failure.source.offset > 0);
        }
    }
}

#[test]
fn maintained_cad_and_terrain_keep_architectural_metadata() {
    let cad = compile(
        include_str!("../../../tests/fixtures/aml/architecture-cad.aml"),
        1,
    )
    .unwrap();
    assert!(
        cad.manifest
            .meshes
            .iter()
            .any(|m| m.visible && m.material.as_deref() == Some("accent"))
    );
    let terrain = superspec_engine::compile_with_assets(
        include_str!("../../../tests/fixtures/aml/terrain-course.aml"),
        1,
        &|path| {
            assert_eq!(path, "terrain-course/hill.png");
            Ok(include_bytes!("../../../tests/fixtures/aml/terrain-course/hill.png").to_vec())
        },
    )
    .unwrap();
    let context = terrain.manifest.architecture.as_ref().unwrap();
    assert_eq!(context.volumes.len(), 5);
    assert_eq!(
        context
            .metadata
            .iter()
            .filter(|n| n.kind == "route")
            .count(),
        3
    );
    assert_eq!(terrain.manifest.navigation_validation, "not-run");
}

#[test]
fn opening_and_detail_use_host_coordinates_and_notches_reach_silhouettes() {
    for host in [
        r#"<wall id="host" path="axis" thickness="0.2" height="3"/>"#,
        r#"<assembly id="host"><box id="body" width="4" depth="0.2" height="3" position="0 -0.1 0"/></assembly>"#,
    ] {
        let source = format!(
            r#"<path id="axis" points="0 0 0;4 0 0"/><coordinate-frame id="shift" position="1 0 0"/>{host}<opening id="cut" host="host" center="1 1.5" width="0.5" height="1" frame="shift"/>"#
        );
        let output = scene(&source);
        assert!(ray(&output, [2., -1., 1.5], [0., 1., 0.]).is_infinite());
        near(ray(&output, [1., -1., 1.5], [0., 1., 0.]), 0.9);
        let detail = scene(
            &(source
                + r#"<panel id="panel" opening="cut" depth="0.05" offset="-0.1" position="0 0.5 0"/>"#),
        );
        near(ray(&detail, [2., -1., 1.5], [0., 1., 0.]), 1.4);
    }
    let invalid = r#"<architecture version="1" id="x"><path id="axis" points="0 0 2;4 0 2"/><wall id="host" path="axis" height="3"/><opening id="notch" host="host" center="2 1.5" width="0.5" height="0.8" mode="notch"/></architecture>"#;
    let error = compile(invalid, 1).unwrap_err();
    assert_eq!(error.code, "AML_OPENING");
    assert!(error.objects.contains(&"notch".into()));
    scene(
        r#"<path id="axis" points="0 0 0;4 0 0"/><path id="top" points="0 3 0;4 1 0"/><wall id="host" path="axis" top="top"/><opening id="notch" host="host" center="3.5 1.2" width="0.5" height="0.8" mode="notch"/>"#,
    );
    let corner = scene(
        r#"<path id="axis" points="0 0 0;2 0 0;2 2 0"/><wall id="host" path="axis" thickness="0.2" height="3"/><opening id="hole" host="host" center="2 1.5" width="1" height="1"/>"#,
    );
    near(ray(&corner, [2.05, -1., 1.5], [0., 1., 0.]), 1.5);
}

#[test]
fn visual_only_hosts_can_carry_glazing_and_frames_without_collision() {
    for host in [
        r#"<wall id="host" path="axis" thickness="0.2" height="3" collidable="false"/>"#,
        r#"<box id="host" width="4" depth="0.2" height="3" position="0 -0.1 0" collidable="false"/>"#,
    ] {
        let output = scene(&format!(
            r#"<path id="axis" points="0 0 0;4 0 0"/>
            {host}
            <opening id="cut" host="host" center="2 1.5" width="1" height="1"/>
            <glazing id="glass" opening="cut" depth="0.012" collidable="false"/>
            <frame id="trim" opening="cut" depth="0.05" border="0.04" collidable="false"/>"#,
        ));
        assert!(output.manifest.colliders.is_empty());
        for id in ["host", "glass", "trim"] {
            assert!(
                output
                    .manifest
                    .meshes
                    .iter()
                    .any(|mesh| mesh.object_id == id && mesh.visible && mesh.index_count > 0),
                "missing visual geometry for {id}",
            );
        }
    }
}

#[test]
fn authored_item_companion_uses_its_parameters_without_changing_collision() {
    let floor = r#"<box id="floor" width="4" depth="4" height="0.25"/>"#;
    let prop = r#"<visual-item id="rail" src="items/rail.geometry.json" position="0 0 1"
        parameters='{"length":2.5}'/>"#;
    let source =
        format!(r#"<architecture version="1" id="companion">{floor}{prop}</architecture>"#);
    let bare = source.replace(prop, "");
    let asset = br#"{
        "format":"studiospec-geometry","version":1,"id":"local-rail",
        "parameters":{"length":{"type":"number","default":1.5,"min":1,"max":3}},
        "parts":[{"id":"rail","generator":{"kind":"box","size":["length",0.2,0.1]}}],
        "collision":"none"
    }"#;
    let scene = superspec_engine::compile_with_assets(&source, 1, &|path| {
        if path == "items/rail.geometry.json" {
            Ok(asset.to_vec())
        } else {
            Err(format!("Unexpected asset {path}"))
        }
    })
    .unwrap();
    let assembled = scene
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.object_id == "rail" && mesh.visible)
        .unwrap();
    assert_eq!(assembled.bounds[1][0] - assembled.bounds[0][0], 2.5);
    let original = compile(&bare, 1).unwrap();
    assert_eq!(scene.manifest.colliders, original.manifest.colliders);
    assert_eq!(measure(&scene), measure(&original));
}

#[test]
fn draft_item_slots_do_not_conflict_with_world_materials() {
    let source = r##"<architecture version="1" id="draft-materials">
      <material id="concrete" color="#486274"/>
      <material id="studio/item/fallback/concrete" color="#b94d36"/>
      <box id="floor" width="4" depth="4" height="0.25" material="concrete"/>
      <box id="trim" width="0.2" depth="0.2" height="0.25" material="studio/item/fallback/concrete"/>
      <visual-item id="rail" src="rail.geometry.json" position="0 0 1"/>
    </architecture>"##;
    let rail = br#"{
        "format":"studiospec-geometry","version":1,"id":"local-rail",
        "parts":[{"id":"rail","generator":{"kind":"box","size":[2,0.2,0.1]},
                  "slots":{"side":"concrete","top":"concrete","bottom":"concrete"}}],
        "slots":{"concrete":{"entry":"@standard/concrete/painterly.material.ts"}},
        "collision":"none"
    }"#;
    let supply = |path: &str| match path {
        "rail.geometry.json" => Ok(rail.to_vec()),
        _ => Err(format!("Unexpected asset {path}")),
    };
    let mut preview = superspec_engine::studiospec::preview::Preview::default();
    preview.draft_materials = true;
    preview
        .update(
            &superspec_engine::Session::default(),
            source,
            1,
            None,
            &supply,
            &|| false,
        )
        .unwrap();
    assert_eq!(preview.revision(), Some(1));
}

/// A warm Draft session reuses what it built for unchanged items, and still answers an
/// edited item asset exactly as a session that never saw the old one.
#[test]
fn warm_draft_reuses_unchanged_items_and_follows_edited_assets() {
    let world = |trim: f64| {
        format!(
            r##"<architecture version="1" id="warm-draft">
      <material id="concrete" color="#486274"/>
      <box id="floor" width="4" depth="4" height="0.25" material="concrete"/>
      <box id="trim" width="0.2" depth="0.2" height="0.25" position="{trim} 0 1" material="concrete"/>
      <visual-item id="rail" src="rail.geometry.json" position="0 0 1"/>
      <visual-item id="rail-2" src="rail.geometry.json" position="0 1 1"/>
    </architecture>"##
        )
    };
    let rail = |length: f64| {
        format!(
            r#"{{"format":"studiospec-geometry","version":1,"id":"local-rail",
        "parts":[{{"id":"rail","generator":{{"kind":"box","size":[{length},0.2,0.1]}},
                  "slots":{{"side":"concrete","top":"concrete","bottom":"concrete"}}}}],
        "slots":{{"concrete":{{"entry":"@standard/concrete/painterly.material.ts"}}}},
        "collision":"none"}}"#
        )
        .into_bytes()
    };
    let length = std::cell::Cell::new(2.);
    let supply = |path: &str| match path {
        "rail.geometry.json" => Ok(rail(length.get())),
        _ => Err(format!("Unexpected asset {path}")),
    };
    let draft = || {
        let mut preview = superspec_engine::studiospec::preview::Preview::default();
        preview.draft_materials = true;
        preview.compact = true;
        preview
    };
    let session = superspec_engine::Session::default();
    let mut preview = draft();
    let update = |session: &superspec_engine::Session,
                  preview: &mut superspec_engine::studiospec::preview::Preview,
                  trim: f64,
                  revision: u32| {
        let base = preview.revision();
        preview
            .update(session, &world(trim), revision, base, &supply, &|| false)
            .unwrap()
    };
    update(&session, &mut preview, 1., 1);
    update(&session, &mut preview, 1.5, 2);
    let built = session.artifact_usage().map(|(_, _, produced)| produced);
    assert!(
        built[1] > 0,
        "the items were not built by the catalog session"
    );
    update(&session, &mut preview, 1., 3);
    assert_eq!(
        session.artifact_usage().map(|(_, _, produced)| produced)[1],
        built[1],
        "moving another object rebuilt the unchanged items"
    );

    length.set(3.);
    let warm = update(&session, &mut draft(), 1., 4);
    let cold = update(&superspec_engine::Session::default(), &mut draft(), 1., 4);
    assert!(
        warm == cold,
        "an edited item asset did not reach the warm session"
    );
    length.set(2.);
    let restored = update(&session, &mut draft(), 1., 4);
    assert!(restored != warm, "the item ignored its restored asset");
    // Reused items follow the text around them: a longer attribute moves their source ranges.
    let shifted = update(&session, &mut draft(), 1.125, 9);
    let fresh = update(
        &superspec_engine::Session::default(),
        &mut draft(),
        1.125,
        9,
    );
    assert!(
        shifted == fresh,
        "reused items kept stale revisions or source ranges"
    );
}

#[test]
fn face_material_partitions_do_not_change_canonical_collision() {
    let body = r##"<material id="accent" color="#ff0000"/><box id="body" width="4" depth="2" height="1"/><profile id="paint" points="1 0.5;3 0.5;3 1.5;1 1.5"/>"##;
    let original = scene(body);
    let painted = scene(&format!(
        r#"{body}<face-material id="finish" host="body" face="top" profile="paint" projection="xy" material="accent"/>"#
    ));
    near(measure(&painted).0, 8.);
    near(measure(&painted).1, 28.);
    assert!(collision_meshes(&original).eq(collision_meshes(&painted)));
    near(visible_material_area(&painted, "accent"), 2.);
    let separate = scene(
        r#"<assembly id="a"><box id="hidden" visible="false"/><box id="decoration" collidable="false" position="3 0 0"/><box id="moving" dynamic="true" position="0.5 0 0"/></assembly>"#,
    );
    near(measure(&separate).0, 2.);
    near(ray(&separate, [0.25, -1., 0.5], [0., 1., 0.]), 1.);
    assert!(ray(&separate, [3.5, -1., 0.5], [0., 1., 0.]).is_infinite());
    assert!(
        !separate
            .manifest
            .meshes
            .iter()
            .any(|m| m.visible && m.id == "hidden")
    );
    assert!(
        separate
            .manifest
            .meshes
            .iter()
            .any(|m| m.visible && m.id == "decoration")
    );
}

#[test]
fn invalid_architecture_returns_source_errors_and_allows_recovery() {
    for body in [
        r#"<box id="bad" mystery="1"/>"#,
        r#"<wall id="bad" path="missing"/>"#,
        r#"<profile id="p" points="0 0;1 0;1 1;0 1"/><wall id="bad" path="p"/>"#,
        r#"<coordinate-frame id="a" frame="b"/><coordinate-frame id="b" frame="a"/><box id="bad" frame="a"/>"#,
        r#"<datum id="a" datum="b"/><datum id="b" datum="a"/>"#,
        r#"<definition id="a"><instance id="again" ref="a"/></definition><instance id="bad" ref="a"/>"#,
        r#"<box id="bad" scale="1 0 1"/>"#,
        r#"<path id="p" points="0 0 0;3 0 1"/><stairs id="bad" path="p" count="5" maximum-riser="0.2"/>"#,
        r#"<union id="bad"><box id="a"/><box id="b" dynamic="true"/></union>"#,
    ] {
        let source = format!(r#"<architecture version="1" id="test">{body}</architecture>"#);
        let error = compile(&source, 1).expect_err(body);
        assert_eq!(error.severity, "error", "{body}");
        assert!(!error.objects.is_empty(), "{error:?}");
        assert!(
            error
                .source
                .end
                .is_some_and(|end| end > error.source.offset),
            "{error:?}"
        );
        assert!(scene(r#"<box id="good"/>"#).manifest.success);
    }
}

#[test]
fn public_architectural_fixture_keeps_holes_and_nested_frame_placement() {
    let output = compile(
        include_str!("../../../tests/fixtures/aml/rust-architecture.aml"),
        0,
    )
    .unwrap();
    assert!(ray(&output, [2., 2., 4.], [0., 0., -1.]).is_infinite());
    near(ray(&output, [0.5, 2., 4.], [0., 0., -1.]), 2.);
    assert_eq!(
        output
            .manifest
            .meshes
            .iter()
            .find(|m| m.id == "placed/body")
            .unwrap()
            .bounds,
        [[7., 1., 0.], [8., 3., 3.]]
    );
    let context = serde_json::to_value(output.manifest.architecture).unwrap();
    let object = context["objects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == "placed/body")
        .unwrap();
    assert_eq!(object["sourceId"], "body");
    assert_eq!(object["instances"], serde_json::json!(["placed"]));
}

#[test]
fn excessive_generation_and_dependency_depth_fail_before_large_allocations() {
    let declarations = (0..100)
        .map(|i| format!(r#"<coordinate-frame id="a{i:03}" frame="a{:03}"/>"#, i + 1))
        .collect::<String>();
    for body in [
        r#"<sphere id="big" segments="16384"/>"#.to_owned(),
        declarations,
        r#"<path id="p"><arc center="0 0 0" radii="1 1" sweep="90"/></path>"#.into(),
    ] {
        let source = format!(
            r#"<architecture version="1" id="limits" curve-tolerance="1e-100">{body}</architecture>"#
        );
        let error = compile(&source, 0).unwrap_err();
        assert!(
            error.message.contains("budget") || error.message.contains("depth"),
            "{error:?}"
        );
    }
    scene(r#"<sphere id="normal" segments="16"/>"#);
    let groups = (0..45)
        .map(|i| format!(r#"<group id="g{i}" scale="10000000 10000000 10000000">"#))
        .collect::<String>();
    let source = format!(
        r#"<architecture version="1" id="overflow">{groups}{}</architecture>"#,
        "</group>".repeat(45)
    );
    assert_eq!(compile(&source, 0).unwrap_err().code, "AML_TRANSFORM");
}

#[test]
fn tilted_procedural_detail_keeps_material_coordinates_on_every_side() {
    let scene = compile(
        r#"<architecture version="1" id="bracket">
             <material id="tiny" repeat="0.000000001"/>
             <box id="brace" position="0.8 0.025 0.19" rotation="38 0 0"
                  width="0.045" depth="0.30" height="0.034"/>
             <box id="tiny-repeat" position="1.8 0.025 0.19" width="0.045"
                  depth="0.30" height="0.034" material="tiny"/>
           </architecture>"#,
        0,
    )
    .unwrap();
    for mesh in scene.manifest.meshes.iter().filter(|mesh| mesh.visible) {
        let (first, last) = (mesh.index_start, mesh.index_start + mesh.index_count);
        assert_eq!(mesh.index_count / 3, 12);
        for triangle in scene.indices[first..last].as_chunks::<3>().0 {
            let uv = triangle.map(|index| {
                let start = 2 * (mesh.vertex_start + index as usize);
                [f64::from(scene.uvs[start]), f64::from(scene.uvs[start + 1])]
            });
            assert!(superspec_geometry::mesh::mapped_triangle(uv), "{uv:?}");
        }
    }
}

#[test]
fn material_channels_uvs_and_asset_bytes_survive_native_compilation() {
    let png = include_bytes!("../../../tests/fixtures/aml/asymmetric-heightmap.png");
    let source = include_str!("../../../tests/fixtures/aml/rust-materials.aml");
    let output = superspec_engine::compile_with_assets(source, 0, &|path| {
        assert_eq!(path, "asymmetric-heightmap.png");
        Ok(png.to_vec())
    })
    .unwrap();
    let material = output
        .manifest
        .materials
        .iter()
        .find(|m| m.id == "paint")
        .unwrap();
    assert_eq!(material.emissive.as_deref(), Some("#112233"));
    assert_eq!(material.emissive_strength, Some(0.3));
    assert_eq!(material.opacity, Some(0.8));
    assert_eq!(output.asset_bytes, png);
    assert_eq!(output.manifest.assets.len(), 1);
    assert_eq!(output.manifest.asset_byte_count, png.len());
    assert_eq!(
        superspec_engine::compile_with_assets(source, 0, &|_| Ok(png[..8].to_vec()))
            .unwrap_err()
            .code,
        "AML_ASSET"
    );
    let mesh = output
        .manifest
        .meshes
        .iter()
        .find(|m| m.id == "surface")
        .unwrap();
    for i in mesh.vertex_start..mesh.vertex_start + mesh.vertex_count {
        if output.normals[i * 3 + 2] > 0.9 {
            near(
                output.uvs[i * 2] as f64,
                output.positions[i * 3] as f64 * 2.,
            );
            near(
                output.uvs[i * 2 + 1] as f64,
                output.positions[i * 3 + 1] as f64 * 2.,
            );
        }
    }
    for attributes in [
        r#"opacity="0.8" alpha-cutoff="0.5""#,
        r#"emissive-strength="1""#,
        r#"normal-scale="1""#,
        r#"repeat="0""#,
    ] {
        let source = format!(
            r#"<architecture version="1" id="x"><material id="bad" {attributes}/><box id="box" material="bad"/></architecture>"#
        );
        assert_eq!(compile(&source, 0).unwrap_err().code, "AML_MATERIAL");
    }
}

#[test]
fn connections_require_the_named_playable_physical_floor() {
    let source = r#"<architecture version="1" id="x"><profile id="p" points="0 0;2 0;2 2;0 2"/><roof id="a" profile="p"/><slab id="b" profile="p" position="3 0 0" playable="false"/><connection id="c" from="a" to="b"/></architecture>"#;
    assert_eq!(
        compile(source, 0).unwrap_err().code,
        "AML_CONNECTION_SUPPORT"
    );
    assert!(
        compile(
            &source.replace(r#"<roof id="a""#, r#"<roof playable="true" id="a""#),
            0
        )
        .is_ok()
    );
}

#[test]
fn intersected_clearance_reports_failure_and_recovers() {
    let source = r#"<architecture version="1" id="x"><profile id="p" points="0 0;2 0;2 2;0 2"/><box id="obstacle" position="0.5 0.5 0.5"/><clearance id="space" profile="p" height="2"/></architecture>"#;
    let failure = compile(source, 1).unwrap_err();
    assert_eq!(failure.code, "AML_CLEARANCE");
    assert!(failure.spatial.is_some());
    let source = source.replace(r#"<box id="obstacle" position="0.5 0.5 0.5"/>"#, "");
    assert!(compile(&source, 2).is_ok());
}
