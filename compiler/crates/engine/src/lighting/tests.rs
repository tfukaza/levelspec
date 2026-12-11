use superspec_types::lighting::Lighting;
#[test]
fn transparent_panes_do_not_participate_in_opaque_transport() {
    use crate::lighting::scene;
    use superspec_types::material::AlphaMode;

    let mut scene = crate::compile(
        r#"<architecture version="1" id="glazing">
            <material id="pane" opacity="0.22"/>
            <box id="wall" width="2" depth="1" height="1"/>
            <box id="window" position="3 0 0" width="2" depth="0.1" height="1" material="pane"/>
        </architecture>"#,
        1,
    )
    .unwrap();
    let glass = scene
        .manifest
        .materials
        .iter()
        .position(|material| material.id == "pane")
        .unwrap();
    let opaque = &scene.manifest.meshes[0];
    assert_eq!(scene::surfaces(&scene).unwrap().len(), 1);
    assert_eq!(
        scene::surfaces(&scene).unwrap()[0].indices.len(),
        opaque.index_count
    );

    scene.manifest.materials[glass].alpha_mode = Some(AlphaMode::Opaque);
    assert_eq!(scene::surfaces(&scene).unwrap().len(), 2);
    scene.manifest.materials[glass].alpha_mode = Some(AlphaMode::Blend);
    scene.manifest.materials[glass].opacity = None;
    assert_eq!(scene::surfaces(&scene).unwrap().len(), 1);
}

#[test]
fn fixed_prop_instances_occlude_and_bounce_while_movable_instances_stay_live() {
    use superspec_model::{
        batches::{InstanceBatch, Placement},
        instances::LocalMesh,
    };

    let mut model = crate::compile(
        r#"<architecture version="1" id="prop-placement">
        <box id="fixed" width="1" height="1" depth="1" visible="false"/>
        <box id="moving" width="1" height="1" depth="1" visible="false" dynamic="true"/>
    </architecture>"#,
        1,
    )
    .unwrap();
    model
        .add_batch(
            &InstanceBatch {
                id: "repeated-prop".into(),
                object_id: "fixed".into(),
                template: Some("prop-template".into()),
                placements: vec![
                    Placement {
                        translation: [3., 0., 2.],
                        scale: [2., 4., 0.5],
                        ..Default::default()
                    },
                    Placement {
                        translation: [20., 0., 2.],
                        ..Default::default()
                    },
                    Placement {
                        translation: [30., 0., 2.],
                        scale: [1e-7; 3],
                        ..Default::default()
                    },
                ],
                tints: vec![[0.25, 0.5, 1.], [1.; 3], [1.; 3]],
                ..Default::default()
            },
            &LocalMesh {
                positions: vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]],
                normals: vec![[0., 0., 1.]; 3],
                uvs: vec![[0., 0.], [1., 0.], [0., 1.]],
                colors: vec![[0.5; 3]; 3],
                indices: vec![0, 1, 2],
                tangents: vec![],
                vertex_attributes: Default::default(),
            },
        )
        .unwrap();
    model.manifest.batch_placement_owners.insert(
        "fixed".into(),
        vec!["fixed".into(), "moving".into(), "fixed".into()],
    );
    let surfaces = crate::lighting::scene::surfaces_for_bake(&model, true, false).unwrap();
    assert_eq!(surfaces.len(), 1);
    let instances = &surfaces[0].instances;
    assert_eq!(instances.len(), 2);
    assert_eq!(instances[0].transform[3], [3., 0., 2.]);
    assert_eq!(instances[1].transform[3], [30., 0., 2.]);
}

#[test]
fn material_channels_feed_transport_and_its_cache_key() {
    use crate::lighting::{baker, scene};
    use superspec_codec::image::{Image, encode};
    use superspec_types::color::decode;

    let make = |metal_blue| {
        let mut scene = crate::compile(
            r##"<architecture version="1" id="transport-material">
                 <material id="finish" color="#ffffff" metalness="1"/>
                 <box id="receiver" width="1" depth="1" height="1" material="finish"/>
             </architecture>"##,
            0,
        )
        .unwrap();
        let material = scene
            .manifest
            .materials
            .iter_mut()
            .find(|m| m.id == "finish")
            .unwrap();
        material.base_color_factor = Some([0.5, 1., 0.75]);
        material.metallic_roughness_texture = Some("properties".into());
        material.texture = Some("pigment".into());
        material.emissive_texture = Some("pigment".into());
        material.emissive_factor = Some([1., 0.5, 0.25]);
        material.emissive_strength = Some(2.);
        for (id, pixel) in [
            ("properties", [255, 128, metal_blue, 255]),
            ("pigment", [128, 255, 0, 255]),
        ] {
            let bytes = encode(&Image {
                width: 1,
                height: 1,
                rgba: pixel.to_vec(),
                mime: "image/png",
            })
            .unwrap();
            scene.manifest.assets.push(crate::Asset {
                id: id.into(),
                mime: "image/png".into(),
                byte_start: scene.asset_bytes.len(),
                byte_length: bytes.len(),
            });
            scene.asset_bytes.extend_from_slice(&bytes);
        }
        scene::surfaces(&scene).unwrap()
    };
    let dielectric = make(0);
    let metallic = make(255);
    let mid = decode(128. / 255.);
    let diffuse = [mid * 0.5, 1., 0.];
    let emitted = [mid * 2., 1., 0.];
    assert_eq!(dielectric[0].albedo[0], diffuse);
    assert_eq!(dielectric[0].emission[0], emitted);
    assert_eq!(metallic[0].albedo[0], [0.; 3]);
    assert_eq!(metallic[0].emission, dielectric[0].emission);
    let key = |input| {
        baker::content_key(input, &Lighting::default(), &baker::Request::default()).unwrap()
    };
    assert_ne!(key(dielectric.as_slice()), key(metallic.as_slice()));
}

#[test]
fn an_authored_non_foliage_receiver_bakes_its_material_transmission() {
    use crate::lighting::{baker, scene};

    let build = |strength| {
        let source = format!(
            r#"<architecture version="1" id="transmission-material" theme="standard-photographic">
                <material id="finish" recipe="@standard/foliage/courtyard-leaf.material.ts"
                          recipe-mapping="uv" recipe-parameters='{{"strength":{strength}}}'/>
                <box id="panel" width="1" depth="0.04" height="1" material="finish"/>
            </architecture>"#
        );
        let scene = crate::compile(&source, 0).unwrap();
        assert!(scene.tree_transport.is_empty());
        scene::surfaces_for_bake(&scene, true, true).unwrap()
    };
    let active = build(0.8);
    let disabled = build(0.0);
    let with = &active[0];
    let without = &disabled[0];
    assert_eq!(with.positions, without.positions);
    assert_eq!(with.indices, without.indices);
    assert_eq!(with.albedo.len(), with.transmission.len());
    assert!(without.transmission.iter().all(|lane| *lane == [0.; 3]));
    assert!(
        with.transmission
            .iter()
            .any(|rgb| rgb[1] > rgb[0] && rgb[0] > rgb[2] && rgb[2] > 0.)
    );
    for ((reflected, transmitted), original) in with
        .albedo
        .iter()
        .zip(&with.transmission)
        .zip(&without.albedo)
    {
        for channel in 0..3 {
            assert!(reflected[channel] + transmitted[channel] <= original[channel] + 1e-9);
        }
    }
    assert_ne!(
        baker::content_key(&active, &Lighting::default(), &baker::Request::default()).unwrap(),
        baker::content_key(&disabled, &Lighting::default(), &baker::Request::default()).unwrap(),
    );
}

#[test]
fn an_itemspec_slot_supplies_the_same_diffuse_transport_lobes() {
    use crate::authoring::Request;
    use crate::lighting::scene;

    let request = Request {
        kind: "geometry".into(),
        entry: "transmitting-pipe.geometry.json".into(),
        source: r#"{"format":"studiospec-geometry","version":1,"id":"pipe",
            "parts": [{"id":"pipe","generator": {"kind":"pipe","length":0.3,"radius":0.1}}],
            "slots":{"surface":{"entry":"@standard/foliage/courtyard-leaf.material.ts"}},"attachments":[{"name":"start","position":[0,0,0],"direction":[0,0,-1]},{"name":"end","position":[0,0,0.3],"direction":[0,0,1]}]
            }"#
            .into(),
        resolution: 32,
        ..Request::default()
    };
    let output = crate::Session::default()
        .build(
            &request,
            0,
            &|path| Err(format!("Unexpected companion {path}.")),
            &|| false,
        )
        .unwrap();
    let scene = output.model.scene(0).unwrap();
    assert!(scene.tree_transport.is_empty());
    let surfaces = scene::surfaces_for_bake(&scene, true, true).unwrap();
    assert!(
        surfaces
            .iter()
            .flat_map(|surface| &surface.transmission)
            .any(|rgb| rgb[1] > 0.)
    );
}

