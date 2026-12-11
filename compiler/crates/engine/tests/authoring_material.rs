use std::{collections::BTreeMap, sync::Arc};
use superspec_codec::image;
use superspec_engine::{
    Session,
    authoring::{Mapping, Receiver, Request},
};
use superspec_model::instances::IDENTITY;

#[test]
fn a_composed_catalog_item_discovers_shader_companions_when_baking_finishes() {
    let entry = "@standard/window/courtyard-window.geometry.json";
    let mut session = Session::default();
    let request = Request {
        kind: "geometry-draft".into(),
        entry: entry.into(),
        source: superspec_catalog::text(entry).unwrap().into(),
        ..Default::default()
    };
    let geometry_assets = session.library_assets(&request);
    // Geometry reads the composed parts but none of the shader images.
    assert!(
        !geometry_assets.iter().any(|key| key.ends_with(".png")),
        "{geometry_assets:?}"
    );
    let images = session.library_assets(&Request {
        kind: "geometry".into(),
        ..request.clone()
    });
    assert!(
        images.contains(&"@standard/textures/industrial-brushed-metal-fields.png".to_owned()),
        "{images:?}"
    );
    let geometry = session
        .build(
            &request,
            1,
            &|name| Err(format!("Unexpected input {name}")),
            &|| false,
        )
        .unwrap();
    assert!(
        !geometry.model.instances.is_empty(),
        "the composed window places its parts"
    );
}

#[test]
fn a_relocated_material_loads_its_declared_helper_and_image_imports() {
    use superspec_engine::materialspec::program::{Sources, compile};

    let material = r#"
import { defineMaterial, sampleColor, uv } from '@superspec/material/v1';
import { fractal } from
    '@standard/modules/noise.material.ts';
export default defineMaterial({ base: { baseColor: sampleColor('./leaf.png', uv), height: fractal(uv, 2) } });
"#;
    let entry = "relocated/finishes/leaf.material.ts";
    let program = compile(&Sources {
        entry: entry.into(),
        modules: BTreeMap::from([(entry.into(), material.into())]),
    })
    .unwrap();
    assert_eq!(
        program.metadata().dependencies,
        ["@standard/modules/noise.material.ts"]
    );
    assert!(
        program
            .metadata()
            .required_inputs
            .contains(&"image:relocated/finishes/leaf.png".into())
    );
}

#[test]
fn the_courtyard_power_items_discover_their_pack_local_models() {
    let mut session = Session::default();
    for (item, model) in [
        ("courtyard-plug-body.geometry.json", "plug-body.glb"),
        ("courtyard-socket.geometry.json", "socket.glb"),
    ] {
        let entry = format!("@standard/power/{item}");
        let request = Request {
            kind: "geometry-draft".into(),
            source: superspec_catalog::text(&entry).unwrap().into(),
            entry,
            ..Default::default()
        };
        let companion = format!("@standard/power/{model}");
        assert_eq!(session.library_assets(&request), [companion.clone()]);
        assert!(superspec_catalog::asset(&companion).is_some());
    }
}

#[test]
fn a_standalone_item_applies_its_relative_weathering_layer() {
    let entry = "relocated/pipe.geometry.json";
    let layer = "relocated/layers/dust.material.ts";
    let mut request = Request {
        kind: "geometry".into(),
        entry: entry.into(),
        source: r#"{
            "format":"studiospec-geometry","version":1,"id":"pipe",
            "parts": [{"id":"pipe","generator": {"kind":"pipe","length":1,"radius":0.1}}],
            "slots":{"surface":{"entry":"./paint.material.ts"}},
            "layers":{"surface":[{"entry":"./layers/dust.material.ts"}]},"attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,1],"direction":[0,0,1]}]
            }"#
        .into(),
        modules: BTreeMap::from([
            (
                "relocated/paint.material.ts".into(),
                r#"
                import { defineMaterial, vec3 } from "@superspec/material/v1";
                export default defineMaterial({ base: { baseColor: vec3(0, 0, 1) } });
            "#
                .into(),
            ),
            (
                layer.into(),
                r#"
                import { defineLayer, vec3 } from "@superspec/material/v1";
                export default defineLayer({ coverage: 1, baseColor: vec3(1, 0, 0) });
            "#
                .into(),
            ),
        ]),
        resolution: 32,
        ..Default::default()
    };
    let read = |name: &str| Err(format!("Unexpected companion {name}"));
    let mut session = Session::default();
    let output = session.build(&request, 1, &read, &|| false).unwrap();
    let material = &output.model.materials[output.model.instances[0].material.as_ref().unwrap()];
    let texture = &output.model.images[material.texture.as_ref().unwrap()];
    let colors = image::decode(&texture.bytes).unwrap().rgba;
    assert!(
        colors
            .chunks_exact(4)
            .any(|pixel| pixel[0] > 220 && pixel[2] < 20)
    );
    request.modules.remove(layer);
    let errors = session
        .build(&request, 2, &read, &|| false)
        .err()
        .expect("missing layer fails the build");
    assert!(errors.iter().any(|error| error.message.contains(layer)));
}

#[test]
fn an_item_slot_can_sample_its_authored_surface_coordinates() {
    use superspec_engine::{authoring::Mapping, materialspec::program::MaterialRequest};

    let entry = "relocated/finishes/stripe.material.ts";
    let material = r#"import { clamp, defineMaterial, mul, surface, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(clamp(mul(surface.x, 0.25), 0, 1), clamp(mul(surface.y, 0.25), 0, 1), 0.2) } });"#;
    let mut request = Request {
        kind: "geometry".into(),
        entry: "relocated/pipe.geometry.json".into(),
        source: r#"{"format":"studiospec-geometry","version":1,"id":"pipe","parts": [{"id":"pipe","generator": {"kind":"pipe","length":2,"radius":0.3}}],"slots":{"surface":{"entry":"./finishes/stripe.material.ts"}},"attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,2],"direction":[0,0,1]}]}"#.into(),
        modules: BTreeMap::from([(entry.into(), material.into())]),
        resolution: 32,
        ..Default::default()
    };
    let read = |name: &str| Err(format!("Unexpected input {name}"));
    let mut session = Session::default();
    let box_projection = session.build(&request, 1, &read, &|| false).unwrap();
    request.slot_overrides.insert(
        "surface".into(),
        MaterialRequest {
            entry: entry.into(),
            mapping: Some(Mapping::Uv),
            ..Default::default()
        },
    );
    let source_charts = session.build(&request, 2, &read, &|| false).unwrap();
    assert_ne!(
        material_images(&box_projection),
        material_images(&source_charts)
    );
    assert_eq!(
        box_projection.model.instances.len(),
        source_charts.model.instances.len()
    );
}

#[test]
fn catalog_preflight_follows_effective_item_slot_overrides() {
    use superspec_engine::materialspec::program::MaterialRequest;
    let sampled = |image: &str| {
        format!(
            "import {{ defineMaterial, sampleColor, uv }} from \"@superspec/material/v1\";\nexport default defineMaterial({{ base: {{ baseColor: sampleColor(\"{image}\", uv) }} }});\n"
        )
    };
    let mut request=Request {
        kind:"geometry".into(), entry:"pipe.geometry.json".into(),
        source:r#"{"format":"studiospec-geometry","version":1,"id":"pipe","parts": [{"id":"pipe","generator": {"kind":"pipe","length":1,"radius":0.1}}],"slots":{"surface":{"entry":"saved.material.ts"}},"attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,1],"direction":[0,0,1]}]}"#.into(),
        modules:BTreeMap::from([
            ("saved.material.ts".into(),sampled("superspec-material:metal.png")),
            ("replacement.material.ts".into(),sampled("superspec-material:timber.png")),
            ("unused.material.ts".into(),sampled("superspec-material:rust.png")),
        ]), ..Default::default()
    };
    let mut session = Session::default();
    assert_eq!(
        session.library_assets(&request),
        ["superspec-material:metal.png"]
    );
    request.slot_overrides.insert(
        "surface".into(),
        MaterialRequest {
            entry: "replacement.material.ts".into(),
            ..Default::default()
        },
    );
    assert_eq!(
        session.library_assets(&request),
        ["superspec-material:timber.png"]
    );
    request.slot_overrides.clear();
    assert_eq!(
        session.library_assets(&request),
        ["superspec-material:metal.png"]
    );
}

fn panel(id: &str, matrix: [f64; 16]) -> Receiver {
    let points = [[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
    let normal = [matrix[8], matrix[9], matrix[10]];
    Receiver {
        vertex_attributes: Default::default(),
        id: id.into(),
        object_id: id.into(),
        positions: points
            .into_iter()
            .flat_map(|p| {
                std::array::from_fn::<_, 3, _>(|i| {
                    matrix[i] * p[0] + matrix[i + 4] * p[1] + matrix[i + 8] * p[2] + matrix[i + 12]
                })
            })
            .collect(),
        normals: std::iter::repeat_n(normal, 4).flatten().collect(),
        uvs: vec![0., 0., 1., 0., 1., 1., 0., 1.],
        indices: vec![0, 1, 2, 0, 2, 3],
        object_to_world: Some(matrix),
        contacts: Vec::new(),
    }
}
fn request(source: &str, receiver: Receiver) -> Request {
    Request {
        source: source.into(),
        receivers: vec![receiver],
        resolution: 32,
        ..Request::default()
    }
}
fn image_bytes(value: u8) -> Arc<[u8]> {
    image::encode(&image::Image {
        width: 1,
        height: 1,
        rgba: vec![value, value, value, 255],
        mime: "image/png",
    })
    .unwrap()
    .into()
}
fn material_images(output: &superspec_engine::authoring::Output) -> BTreeMap<String, Vec<u8>> {
    output
        .model
        .images
        .iter()
        .map(|(id, image)| (id.clone(), image.bytes.to_vec()))
        .collect()
}

#[test]
fn object_projection_is_rigid_transform_invariant_and_world_projection_is_not() {
    let source = r#"import { clamp, defineMaterial, surface, vec3 } from "@superspec/material/v1";
export default defineMaterial({
  base: {
    baseColor: vec3(clamp(surface.x, 0, 1), clamp(surface.y, 0, 1), 0.25),
    roughness: 0.7,
  },
});
"#;
    let rotated = [
        0., 1., 0., 0., 0., 0., 1., 0., 1., 0., 0., 0., 0.2, 0.3, 0.4, 1.,
    ];
    let original = panel("panel", IDENTITY);
    let placed = panel("panel", rotated);
    let mut session = Session::default();
    let a = session
        .build(
            &request(source, original.clone()),
            1,
            &|_| panic!("no source images"),
            &|| false,
        )
        .unwrap();
    let b = session
        .build(
            &request(source, placed.clone()),
            2,
            &|_| panic!("no source images"),
            &|| false,
        )
        .unwrap();
    assert_eq!(material_images(&a), material_images(&b));
    assert_eq!(
        b.model
            .meshes
            .values()
            .next()
            .unwrap()
            .positions
            .iter()
            .flatten()
            .copied()
            .collect::<Vec<_>>(),
        // The atlas lists each triangle from its chart corner (the one nearest a right angle), so
        // the placed mesh is the original's mesh carried by the rigid transform, vertex for vertex.
        a.model
            .meshes
            .values()
            .next()
            .unwrap()
            .positions
            .iter()
            .flat_map(|p| std::array::from_fn::<_, 3, _>(|i| {
                rotated[i] * p[0] + rotated[i + 4] * p[1] + rotated[i + 8] * p[2] + rotated[i + 12]
            }))
            .collect::<Vec<_>>()
    );
    // Independently of each other, both meshes are their receiver's own triangles, each listed
    // from its right-angle corner with the winding kept: (0, 1, 2) from vertex 1 and (0, 2, 3)
    // from vertex 3 of the unit panel.
    for (output, receiver) in [(&a, &original), (&b, &placed)] {
        assert_eq!(
            output
                .model
                .meshes
                .values()
                .next()
                .unwrap()
                .positions
                .iter()
                .flatten()
                .copied()
                .collect::<Vec<_>>(),
            [1usize, 2, 0, 3, 0, 2]
                .iter()
                .flat_map(|i| receiver.positions[i * 3..i * 3 + 3].iter().copied())
                .collect::<Vec<_>>()
        );
    }
    let world = Request {
        mapping: Mapping::World,
        ..request(source, placed)
    };
    let c = session
        .build(&world, 3, &|_| panic!("no source images"), &|| false)
        .unwrap();
    assert_ne!(material_images(&b), material_images(&c));
    assert_eq!(b.model.instances[0].object_id, "panel");
}

#[test]
fn image_dependency_updates_preserve_receiver_geometry_and_failed_edits_recover() {
    let source = r#"import { defineMaterial, mul, param, sampleColor, uv } from "@superspec/material/v1";
const tint = param.scalar({ default: 1, range: [0, 1] });
export default defineMaterial({
  base: {
    baseColor: mul(sampleColor("grime", uv), tint),
    roughness: 0.8,
  },
});
"#;
    let request = request(source, panel("receiver", IDENTITY));
    let dark = image_bytes(70);
    let light = image_bytes(190);
    let mut session = Session::default();
    let first = session
        .build(
            &request,
            1,
            &|name| {
                assert_eq!(name, "grime");
                Ok(dark.clone())
            },
            &|| false,
        )
        .unwrap();
    let again = session
        .build(&request, 2, &|_| Ok(dark.clone()), &|| false)
        .unwrap();
    for (id, image) in &first.model.images {
        assert!(Arc::ptr_eq(&image.bytes, &again.model.images[id].bytes));
    }
    let mesh = first.model.meshes.values().next().unwrap();
    assert!(Arc::ptr_eq(
        mesh,
        again.model.meshes.values().next().unwrap()
    ));
    let changed = session
        .build(&request, 3, &|_| Ok(light.clone()), &|| false)
        .unwrap();
    assert_ne!(material_images(&first), material_images(&changed));
    assert!(
        Arc::ptr_eq(mesh, changed.model.meshes.values().next().unwrap()),
        "a source image edit leaves prepared receiver geometry reusable"
    );
    let invalid = Request {
        source: "import { defineMaterial } from \"@superspec/material/v1\";\nexport default defineMaterial({ base: { baseColor: unknownColor } });\n".into(),
        ..request.clone()
    };
    let error = session
        .build(&invalid, 4, &|_| Ok(dark.clone()), &|| false)
        .err()
        .unwrap();
    assert_eq!(error[0].code, "MS_NAME");
    assert_eq!(error[0].source_name, "main.material.ts");
    assert!(
        session
            .build(&request, 5, &|_| Err("missing image".into()), &|| false)
            .is_err()
    );
    assert!(
        session
            .build(&request, 6, &|_| Ok(dark.clone()), &|| true)
            .is_err()
    );
    let recovered = session
        .build(&request, 7, &|_| Ok(dark.clone()), &|| false)
        .unwrap();
    assert_eq!(material_images(&first), material_images(&recovered));
    assert_eq!(
        mesh.positions,
        recovered.model.meshes.values().next().unwrap().positions
    );
    assert!(first.scene(1).unwrap().manifest.success);
}

#[test]
fn twenty_slopes_share_one_grime_input_and_clip_runoff_to_finite_edges() {
    let source = r#"import { defineMaterial, mul, runoff, sampleColor, vec2, world } from "@superspec/material/v1";
const streak = runoff(0.08, 2);
export default defineMaterial({
  base: {
    baseColor: mul(sampleColor("grime", vec2(world.x, world.z)), streak),
    roughness: 0.8,
  },
});
"#;
    let mut request = Request {
        source: source.into(),
        resolution: 32,
        ..Default::default()
    };
    request.mapping = Mapping::World;
    for index in 0..20 {
        let angle = index as f64 * std::f64::consts::FRAC_PI_2 / 19.;
        let (sin, cos) = angle.sin_cos();
        let x = 2. * index as f64;
        request.receivers.push(panel(
            &format!("slope-{index}"),
            [
                1., 0., 0., 0., 0., cos, sin, 0., 0., -sin, cos, 0., x, 0., 0., 1.,
            ],
        ));
        request
            .edges
            .push(superspec_engine::materialspec::program::Edge {
                start: [x, cos, sin],
                end: [x + 1., cos, sin],
            });
    }
    let grime = image_bytes(190);
    let before = grime.to_vec();
    let mut session = Session::default();
    let loads = std::cell::Cell::new(0);
    let output = session
        .build(
            &request,
            1,
            &|name| {
                assert_eq!(name, "grime");
                loads.set(loads.get() + 1);
                Ok(grime.clone())
            },
            &|| false,
        )
        .unwrap();
    assert_eq!(
        loads.get(),
        1,
        "all receivers resolve the same supplied image once"
    );
    assert_eq!(output.model.instances.len(), 20);
    for instance in &output.model.instances {
        let material = &output.model.materials[instance.material.as_ref().unwrap()];
        let image = &output.model.images[material.texture.as_ref().unwrap()];
        let decoded = image::decode(&image.bytes).unwrap();
        let covered = decoded.rgba.chunks_exact(4).any(|pixel| pixel[0] > 0);
        assert_eq!(
            covered,
            instance.id != "slope-0",
            "horizontal receivers have no gravity-driven runoff; other slopes do"
        );
    }
    request.edges.iter_mut().for_each(|edge| {
        edge.start[0] += 100.;
        edge.end[0] += 100.;
    });
    let outside = session
        .build(&request, 2, &|_| Ok(grime.clone()), &|| false)
        .unwrap();
    for instance in &outside.model.instances {
        let material = &outside.model.materials[instance.material.as_ref().unwrap()];
        let image = &outside.model.images[material.texture.as_ref().unwrap()];
        assert!(
            image::decode(&image.bytes)
                .unwrap()
                .rgba
                .chunks_exact(4)
                .all(|pixel| pixel[0] == 0)
        );
    }
    assert_eq!(grime.as_ref(), before);
}
