use crate::authoring::{
    Profile,
    material::{
        Atlas, BakedReceiver, Group, Groups, Rasters, Session, artifacts::BakeRun, bake,
        tests::request,
    },
    receiver,
};
use crate::materialspec::program::{Image, Inputs};
use serde_json::json;
use superspec_types::material::LiveArgument;

#[test]
#[ignore = "requires a native hardware GPU"]
fn native_gpu_mixed_courtyard_live_arguments_keep_checked_classification() {
    let source = r#"import { add, defineMaterial, diffuseTransmission, mul, noise, seed, surface, vec3 } from "@superspec/material/v1";
const grain=noise(mul(surface,6),seed("grain"));
export default defineMaterial({base:{baseColor:vec3(0.4)},live:[diffuseTransmission({
 strength:add(0.5,mul(grain,0.00000001)),color:vec3(add(0.5,mul(grain,0.0000000001)),0.5,0.5),mask:grain
})]});"#;
    let concrete = "@standard/concrete/painterly.material.ts";
    for (name, source, native) in [
        (
            concrete,
            superspec_catalog::material_module(concrete)
                .unwrap()
                .to_owned(),
            true,
        ),
        ("mixed.material.ts", source.to_owned(), true),
        (
            "ambiguous.material.ts",
            source.replace("mask:grain", "mask:0.5"),
            false,
        ),
    ] {
        let mut r = request(json!({}), 107, 256);
        r.profile = Profile::Production;
        r.entry = name.into();
        r.source = source;
        let p = Session::default().program(&r).unwrap();
        let mut inputs = Inputs {
            seed: r.seed,
            ..Inputs::default()
        };
        for image in p
            .metadata()
            .required_inputs
            .iter()
            .filter_map(|s| s.strip_prefix("image:"))
        {
            let file = superspec_catalog::asset(image).unwrap();
            let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join(file.source);
            let decoded = superspec_codec::image::decode(&std::fs::read(path).unwrap()).unwrap();
            inputs.images.insert(
                image.into(),
                Image {
                    width: decoded.width,
                    height: decoded.height,
                    rgba: decoded.rgba,
                }
                .into(),
            );
        }
        let atlas = Atlas::new(
            receiver::swatch(r.domain),
            r.resolution,
            r.mapping,
            r.domain,
            r.gravity,
            r.profile,
            r.texel_density,
        )
        .unwrap();
        let run = |run: &BakeRun| {
            let groups = Groups::NONE.with(Group::Live);
            let (mut maps, _) = bake::bake_groups(
                &p,
                &inputs,
                &atlas,
                None,
                1,
                false,
                [groups; 2],
                None,
                None,
                &[],
                &mut 0,
                &mut Rasters::new(),
                run,
                &|| false,
            )
            .unwrap();
            let (_, BakedReceiver::Live { images, operations }) = maps.pop().unwrap() else {
                panic!("expected live fields");
            };
            (images, operations)
        };
        let mut gpu = BakeRun::default();
        gpu.select_gpu().unwrap();
        let (images, operations) = run(&gpu);
        let (reference, expected) = run(&BakeRun::default());
        assert!(
            !images.is_empty(),
            "{name} must have at least one genuinely varying lane"
        );
        assert!(images.iter().all(|im| im.gpu_produced == native));
        assert!(reference.iter().all(|im| !im.gpu_produced));
        assert_eq!(images.len(), reference.len());
        let sample = |images: &[super::super::super::BakedImage], id: &str| {
            superspec_codec::image::decode(
                &images.iter().find(|i| i.id == id).unwrap().resource.bytes,
            )
            .unwrap()
        };
        for (a, b) in operations.iter().zip(&expected) {
            assert_eq!(a.id, b.id);
            for (key, actual) in &a.arguments {
                match (actual, &b.arguments[key]) {
                    (LiveArgument::Constant { value }, LiveArgument::Constant { value: check }) => {
                        assert_eq!(value, check, "{name} {key} exact constant")
                    }
                    (
                        LiveArgument::Texture {
                            texture,
                            channel,
                            offset,
                            scale,
                        },
                        LiveArgument::Texture {
                            texture: other,
                            channel: cc,
                            offset: co,
                            scale: cs,
                        },
                    ) => {
                        assert_eq!(channel, cc);
                        if key == "strength" {
                            assert_eq!((offset, scale), (co, cs), "{name} near-threshold range");
                        } else {
                            assert!(
                                (offset - co).abs() < 1e-5 && (scale - cs).abs() < 1e-5,
                                "{name} {key} range"
                            );
                        }
                        let (im, ri) = (sample(&images, texture), sample(&reference, other));
                        assert_eq!((im.width, im.height), (ri.width, ri.height));
                        let max = im
                            .rgba
                            .chunks_exact(4)
                            .zip(ri.rgba.chunks_exact(4))
                            .map(|(a, b)| a[*channel as usize].abs_diff(b[*cc as usize]))
                            .max()
                            .unwrap();
                        assert!(max <= 1, "{name} {key} quantized channel max error {max}");
                    }
                    pair => panic!("{name} {key} changed class: {pair:?}"),
                }
            }
            if name != "@standard/concrete/painterly.material.ts" {
                assert!(matches!(
                    a.arguments["strength"],
                    LiveArgument::Texture { .. }
                ));
                let LiveArgument::Vector { components } = &a.arguments["color"] else {
                    panic!("diffuse transmission records its color as one vector");
                };
                assert!(matches!(components[0],LiveArgument::Constant{value} if value>0.5));
            }
        }
    }
}
