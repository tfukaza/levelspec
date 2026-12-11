use superspec_engine::materialspec::program::{compile,Sources,WgslInput,WgslReceiverInput,WgslChannel,WgslRenderInput};
    #[test]
    fn authored_grass_root_only_reads_checked_scene_fields_and_has_no_derivatives() {
        let name = "painted-grass.material.ts";
        let source = include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tests/studio/test-scene/materials/painted-grass.material.ts"
        ));
        let program = compile(&Sources {
            entry: name.into(),
            modules: [(name.into(), source.into())].into(),
        })
        .unwrap();
        let binding = program.wgsl_root_shader().unwrap();
        let fields: Vec<_> = binding
            .entry
            .inputs
            .iter()
            .filter_map(|input| {
                if let WgslInput::Field { name, .. } = input {
                    Some(name.as_str())
                } else {
                    None
                }
            })
            .collect();
        assert_eq!(fields, ["ground.color", "ground.normal"]);
        assert!(binding.entry.inputs.iter().any(|input| matches!(
            input,
            WgslInput::Receiver {
                name: WgslReceiverInput::PlacedWorld,
                ..
            }
        )));
        assert_eq!(
            binding
                .entry
                .outputs
                .iter()
                .map(|output| output.name)
                .collect::<Vec<_>>(),
            [WgslChannel::Paint, WgslChannel::ShadeBand]
        );
        assert!(binding.entry.source.contains("ms_lowest_band = min("));
        assert!(binding.entry.inputs.iter().any(|input| matches!(
            input,
            WgslInput::Render {
                name: WgslRenderInput::ShadeBandOffset,
                ..
            }
        )));
        assert!(binding.entry.source.contains(" + ms_shade_band_offset)"));
        assert!(
            !binding
                .entry
                .libraries
                .iter()
                .any(|lib| lib.source.contains("fwidth"))
        );
        assert!(
            program.wgsl_shader()
                .unwrap_err()
                .message
                .contains("SampleField")
        );
        let albedo = program.wgsl_root_base_color_shader().unwrap();
        assert_eq!(albedo.entry.outputs[0].name, WgslChannel::BaseColor);
        assert_eq!(albedo.entry.outputs.len(), 1);
        assert_eq!(albedo.entry.inputs.len(), 1);
        assert!(albedo.entry.libraries.is_empty());
        let base = program.wgsl_base_color_shader().unwrap();
        assert_eq!(base.entry.outputs[0].name, WgslChannel::BaseColor);
        assert_eq!(base.entry.inputs.len(), 1);
        assert!(base.entry.libraries.is_empty());

        let extra_band = source.replace(
            "roughness: 0.8",
            "roughness: shadeBand(groundNormal, sunDirection, 0.9, 0, 0.2)",
        );
        let program = compile(&Sources {
            entry: name.into(),
            modules: [(name.into(), extra_band)].into(),
        })
        .unwrap();
        let shader = program.wgsl_root_shader().unwrap();
        assert_eq!(
            shader.entry.source.matches("ms_lowest_band = min(").count(),
            2
        );
    }
