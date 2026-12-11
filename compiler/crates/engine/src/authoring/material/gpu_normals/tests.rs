use super::super::{Session, tests::request};
use crate::authoring::{Profile, Receiver};

#[test]
fn gpu_relief_matches_rotated_skewed_charts_and_rejects_backward_normal() {
    if let Err(error) = superspec_material_compute::device() {
        if std::env::var_os("SUPERSPEC_TEST_MATERIAL_GPU").is_some() {
            panic!("{error}");
        }
        return;
    }
    let mut fixture = request(serde_json::json!({}), 17, 256);
    fixture.profile = Profile::Production;
    fixture.source=r#"import {defineMaterial, noise, mul, surface, seed, vec3, uv, sampleColor} from "@superspec/material/v1";
const grain=mul(noise(mul(surface,8),seed("relief")),sampleColor("relief.png",uv).x);
export default defineMaterial({base:{baseColor:vec3(0.5),height:mul(grain,0.05),receiverNormal:vec3(0.18,0.03,0.98),normalOffset:vec3(-0.07,0.01,0.04)}});"#.into();
    // A skewed quad and an unpaired triangle with a tipped shading normal.
    fixture.receivers = vec![Receiver {
        id: "test".into(),
        object_id: "test".into(),
        positions: vec![
            0., 0., 0., 2., 1., 0., 2.25, 2.5, 0., 0.25, 1.5, 0., 3., 0., 0., 3.5, 2., 0., 4., 0.5,
            0.,
        ],
        normals: [0.08, 0., 0.9967948636].repeat(7),
        uvs: vec![0., 0., 1., 0., 1., 1., 0., 1., 0., 0., 0., 1., 1., 0.],
        indices: vec![0, 1, 2, 0, 2, 3, 4, 6, 5],
        object_to_world: None,
        contacts: Vec::new(),
        vertex_attributes: Default::default(),
    }];
    let mut gpu = Session::default();
    let image: std::sync::Arc<[u8]> = superspec_codec::image::encode_small_cancellable(
        &superspec_codec::image::Image {
            width: 2,
            height: 2,
            rgba: vec![
                23, 60, 180, 255, 222, 25, 43, 255, 112, 85, 125, 255, 190, 82, 78, 255,
            ],
            mime: "image/png",
        },
        &|| false,
    )
    .unwrap()
    .into();
    let assets = |_: &str| Ok(image.clone());
    gpu.measure_material_bake(None);
    let started = std::time::Instant::now();
    let baked = gpu.build(&fixture, 1, &assets, &|| false).unwrap();
    let gpu_wall = started.elapsed();
    let stats = gpu.material_bake_stats();
    assert!(
        stats
            .gpu_maps_by_group
            .get("normal")
            .is_some_and(|counts| counts.groups == 1),
        "{stats:?}"
    );
    assert!(stats.gpu_dispatches >= 2);
    let started = std::time::Instant::now();
    let mut cpu = Session::default();
    cpu.set_material_bake_cpu_only(true);
    let reference = cpu.build(&fixture, 1, &assets, &|| false).unwrap();
    eprintln!(
        "Skewed relief CPU {:?}, GPU {:?}, {:.3}s normal preparation, {} GPU dispatches, {} GPU surface texels",
        started.elapsed(),
        gpu_wall,
        stats.gpu_normal_preparation_seconds,
        stats.gpu_dispatches,
        stats.gpu_map_texels
    );
    let bytes = |model: &superspec_model::instances::Model| {
        let texture = model
            .materials
            .values()
            .find_map(|m| m.normal_texture.as_ref())
            .unwrap();
        superspec_codec::image::decode(&model.images[texture].bytes)
            .unwrap()
            .rgba
    };
    let compare = |got: &superspec_model::instances::Model,
                   expected: &superspec_model::instances::Model| {
        let (got, expected) = (bytes(got), bytes(expected));
        assert_eq!(got.len(), expected.len());
        let mut max_difference = 0;
        for (i, (a, b)) in got.iter().zip(&expected).enumerate() {
            if i % 4 == 3 {
                assert_eq!(a, b, "chart coverage at texel {}", i / 4);
            } else {
                max_difference = max_difference.max(a.abs_diff(*b));
            }
        }
        assert!(max_difference <= 2, "relief channel error {max_difference}");
    };
    compare(&baked.model, &reference.model);
    fixture.source = fixture.source.replace("{base:{", "{normalMapScale:0.125,base:{");
    let precise = gpu.build(&fixture, 2, &assets, &|| false).unwrap();
    let precise_reference = cpu.build(&fixture, 2, &assets, &|| false).unwrap();
    assert!(precise.model.materials.values().any(|m| m.normal_scale == Some(0.125)));
    compare(&precise.model, &precise_reference.model);
    fixture.source = fixture.source.replace("0.18,0.03,0.98", "0,0,-1");
    let errors = gpu
        .build(&fixture, 3, &assets, &|| false)
        .err()
        .expect("backward receiver normal");
    assert!(
        errors
            .iter()
            .any(|e| e.message.contains("same side") && e.source_name == fixture.entry),
        "{errors:?}"
    );
}
