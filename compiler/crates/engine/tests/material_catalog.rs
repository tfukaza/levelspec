use std::cell::RefCell;
use superspec_aml::material_catalog::{image_name, material};
use superspec_engine::compile_with_assets;

const PNG: &[u8] = include_bytes!("../../../tests/fixtures/aml/asymmetric-heightmap.png");

#[test]
fn calm_water_delivers_blended_surfaces_with_shared_metric_normals() {
    use superspec_types::material::{AlphaMode, LiveArgument};

    let source = include_str!("../../../tests/studio/test-scene/water.aml");
    let build = |source| {
        superspec_engine::Session::default().compile(source, 1, &|name| {
            Err(format!("Unexpected companion {name}."))
        })
    };
    let scene = build(source).unwrap();
    let material = |name| {
        let mesh = scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.id == name)
            .unwrap();
        scene
            .manifest
            .materials
            .iter()
            .find(|material| Some(material.id.as_str()) == mesh.material.as_deref())
            .unwrap()
    };
    let fountain = material("fountain");
    let river = material("river");
    assert_eq!(fountain.effective_alpha_mode(), AlphaMode::Blend);
    assert!(fountain.texture.is_some());
    assert_eq!(fountain.texture, river.texture);
    assert!(fountain.normal_texture.is_some());
    assert_eq!(fountain.normal_texture, river.normal_texture);
    let motion = fountain
        .live
        .iter()
        .find(|operation| operation.id == "waterRipples")
        .unwrap();
    assert!(matches!(motion.arguments["speed"], LiveArgument::Constant { value } if value == 0.06));
    assert!(matches!(motion.arguments["flow"], LiveArgument::Constant { value } if value == 0.));
    let LiveArgument::Vector { components: tint } = &motion.arguments["tint"] else {
        panic!("water ripples record their tint as one vector");
    };
    for (channel, linear) in tint.iter().zip([0.05951, 0.22323, 0.26225]) {
        assert!(
            matches!(channel, LiveArgument::Constant { value } if (value - linear).abs() < 1e-5)
        );
    }
    let optics = fountain
        .live
        .iter()
        .find(|operation| operation.id == "waterOptics")
        .unwrap();
    let LiveArgument::Vector { components: deep } = &optics.arguments["deepColor"] else {
        panic!("water optics records its deep color as one vector");
    };
    for (argument, expected) in [
        (&optics.arguments["clarity"], 0.72),
        (&optics.arguments["reflectionStrength"], 1.0),
        (&deep[0], 0.017642),
        (&deep[1], 0.109462),
        (&deep[2], 0.130136),
    ] {
        assert!(
            matches!(argument, LiveArgument::Constant { value } if (value - expected).abs() < 1e-6)
        );
    }
    assert!(
        !fountain
            .live
            .iter()
            .any(|op| matches!(op.id.as_str(), "reflectionProbe" | "virtualSky"))
    );
    let crossed = source.replace("0 0; 3 0; 3 2; 0 2", "0 0; 3 2; 0 2; 3 0");
    assert!(build(&crossed).is_err());
}

#[test]
fn calm_water_relief_varies_between_neighboring_ripples() {
    use superspec_engine::materialspec::program::{self, Inputs, Sample, Sources};

    let entry = "@standard/water/calm.material.ts";
    let source = superspec_catalog::material_module(entry).unwrap();
    let program = program::compile(&Sources {
        entry: entry.into(),
        modules: [(entry.into(), source.into())].into(),
    })
    .unwrap();
    let mut inputs = Inputs::default();
    let spacing = 0.32;
    inputs
        .parameters
        .insert("rippleScale".into(), spacing.into());
    let mut evaluator = program.evaluator(&inputs).unwrap();
    let mut height = |x, y| {
        evaluator
            .evaluate_height(&Sample {
                surface: [x, y],
                ..Default::default()
            })
            .unwrap()
    };
    // The old swatches repeated at one and eight ripple spacings. Both
    // made conspicuous rows of matching crests across the test river.
    for (dx, dy) in [
        (spacing, 0.),
        (0., spacing),
        (8. * spacing, 0.),
        (0., 8. * spacing),
    ] {
        let mut relief = 0.;
        let mut difference = 0.;
        for row in 0..20 {
            for column in 0..20 {
                let x = (column as f64 - 9.5) * 0.073;
                let y = (row as f64 - 9.5) * 0.079;
                let here = height(x, y);
                relief += here * here;
                difference += (here - height(x + dx, y + dy)).powi(2);
            }
        }
        assert!(
            difference > 0.03 * relief,
            "Water relief repeats at offset ({dx}, {dy})"
        );
    }
}

#[test]
fn ordinary_production_concrete_uses_the_available_page_without_an_authored_switch() {
    use std::sync::Arc;
    use superspec_engine::{
        Session,
        authoring::{Profile, Request},
    };
    let ordinary = "@standard/concrete/painterly.material.ts";
    let legacy = "@standard/concrete/gallery-painterly.material.ts";
    let page = "@standard/textures/concrete-painterly-pigment.png";
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let request = Request {
        entry: ordinary.into(),
        source: superspec_catalog::material_module(ordinary).unwrap().into(),
        profile: Profile::Production,
        domain: [0.5, 0.5],
        resolution: 48,
        ..Default::default()
    };
    let discovers_page = |request: &Request| {
        Session::default()
            .library_assets(request)
            .iter()
            .any(|key| key == page)
    };
    assert!(discovers_page(&request));
    let dependencies = Session::default()
        .library_dependencies_with(&request, &|key| Err(format!("No supplied asset {key}.")));
    assert!(dependencies.optional.contains(page));
    assert!(!dependencies.required.contains(page));
    let mut preview = request.clone();
    preview.profile = Profile::Preview;
    assert!(!discovers_page(&preview));
    let bake = |req: &Request, available: bool| {
        let reads = std::cell::RefCell::new(std::collections::BTreeSet::new());
        Session::default()
            .build(
                req,
                1,
                &|key| {
                    assert!(
                        reads.borrow_mut().insert(key.to_owned()),
                        "each companion is read once per request: {key}"
                    );
                    if !available && key == page {
                        return Err(key.into());
                    }
                    let file = superspec_catalog::asset(key).ok_or_else(|| key.to_owned())?;
                    std::fs::read(root.join(file.source))
                        .map(Arc::from)
                        .map_err(|e| e.to_string())
                },
                &|| false,
            )
            .unwrap()
    };
    let automatic = bake(&request, true);
    let mut explicit = request.clone();
    explicit.entry = legacy.into();
    explicit.source = superspec_catalog::material_module(legacy).unwrap().into();
    explicit
        .parameters
        .insert("sharedPigment".into(), true.into());
    let images = |out: &superspec_engine::authoring::Output| {
        out.model.images.keys().cloned().collect::<Vec<_>>()
    };
    assert_eq!(images(&automatic), images(&bake(&explicit, true)));
    assert!(!automatic.metadata.to_string().contains("sharedPigment"));
    let mut edited = request.clone();
    edited.source.push_str("\n// authored local version\n");
    assert!(!discovers_page(&edited));
    assert_eq!(images(&bake(&request, false)), images(&bake(&edited, true)));
}

#[test]
fn shared_gallery_pigment_keeps_metric_coordinates_and_respects_recipe_edits() {
    use superspec_engine::materialspec::program::{
        self, FieldValue, Inputs, OutputSet, Sample, Sources,
    };
    let ordinary = "@standard/concrete/painterly.material.ts";
    let original = program::compile(&Sources {
        entry: ordinary.into(),
        modules: [(
            ordinary.into(),
            superspec_catalog::material_module(ordinary).unwrap().into(),
        )]
        .into(),
    })
    .unwrap();
    assert!(
        !original
            .metadata()
            .required_inputs
            .iter()
            .any(|name| name.contains("concrete-painterly-pigment"))
    );
    let entry = "@standard/concrete/gallery-painterly.material.ts";
    let source = superspec_catalog::material_module(entry).unwrap();
    let program = program::compile(&Sources {
        entry: entry.into(),
        modules: [(entry.into(), source.into())].into(),
    })
    .unwrap();
    let mut inputs = Inputs::default();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    for name in program
        .metadata()
        .required_inputs
        .iter()
        .filter_map(|v| v.strip_prefix("image:"))
    {
        let file = superspec_catalog::asset(name).unwrap();
        let decoded =
            superspec_codec::image::decode(&std::fs::read(root.join(file.source)).unwrap())
                .unwrap();
        inputs.images.insert(
            name.into(),
            std::sync::Arc::new(program::Image {
                width: decoded.width,
                height: decoded.height,
                rgba: decoded.rgba,
            }),
        );
    }
    inputs
        .parameters
        .insert("sharedPigment".into(), true.into());
    let fields = program
        .select_fields(&[
            "@standard/modules/painterly-concrete-fields.material.ts::originalHue",
            "faceHue",
            "sharedHue",
        ])
        .unwrap();
    let sample = |inputs: &Inputs, x: f64, y: f64| {
        let mut values = vec![FieldValue::Bool(false); fields.len()];
        let at = Sample {
            surface: [x, y],
            footprint: 1. / 256.,
            ..Default::default()
        };
        program
            .evaluator(inputs)
            .unwrap()
            .evaluate_outputs(&at, OutputSet::NONE, &fields, &mut values)
            .unwrap();
        values
    };
    for (i, j) in [(18, 29), (403, 621), (871, 558)] {
        let x = (i as f64 + 0.5) / 32. - 14.;
        let y = (j as f64 + 0.5) / 32. - 14.;
        let values = sample(&inputs, x, y);
        let (FieldValue::Scalar(reference), FieldValue::Scalar(cached)) = (&values[0], &values[1])
        else {
            panic!("missing scalar pigment");
        };
        assert!((reference - cached).abs() <= 0.5 / 255. + 1e-10);
    }
    for (x, y) in [(-14., 0.), (2., 17.), (1_000., -42.)] {
        let outside = sample(&inputs, x, y);
        assert_eq!(
            outside[0], outside[1],
            "the nonperiodic field must continue beyond the page"
        );
    }
    inputs.parameters.insert("hueBlur".into(), 0.3.into());
    let edited = sample(&inputs, 0.7, 1.2);
    assert_eq!(edited[2], FieldValue::Bool(false));
    assert_eq!(edited[0], edited[1]);
    inputs.parameters.remove("hueBlur");
    for seed in [42, 1_083_091_253] {
        inputs.seed = seed;
        let seeded = sample(&inputs, 0.7, 1.2);
        assert_eq!(seeded[2], FieldValue::Bool(false));
        assert_eq!(seeded[0], seeded[1]);
    }
}

#[test]
fn gallery_lookup_follows_the_projects_images_and_editable_helpers() {
    use std::sync::Arc;
    use superspec_engine::{Session, authoring::Request};
    let entry = "@standard/concrete/gallery-painterly.material.ts";
    let mut request = Request {
        entry: entry.into(),
        source: superspec_catalog::material_module(entry).unwrap().into(),
        parameters: [
            ("sharedPigment".into(), true.into()),
            ("detailSize".into(), 0.6.into()),
        ]
        .into(),
        resolution: 16,
        ..Default::default()
    };
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let run = |request: &Request, replace: bool| {
        let sampler = |key: &str| -> Result<Arc<[u8]>, String> {
            if replace && key.ends_with("/concrete-hue-blur-noise.png") {
                return Ok(Arc::from(PNG));
            }
            let path = root.join(superspec_catalog::asset(key).unwrap().source);
            std::fs::read(path)
                .map(Arc::from)
                .map_err(|e| e.to_string())
        };
        let bake = Session::default()
            .bake_fields(request, 1, &["usePage".into()], &sampler, &|| false)
            .unwrap();
        bake.fields[0].chunks_exact(4).any(|pixel| pixel[0] == 1.)
    };
    assert!(run(&request, false));
    assert!(!run(&request, true));
    let helper = "@standard/modules/concrete-hue.material.ts";
    request.modules.insert(
        helper.into(),
        format!(
            "{}\n// Project edit\n",
            superspec_catalog::material_module(helper).unwrap()
        ),
    );
    assert!(!run(&request, false));
}

#[test]
fn live_gallery_preview_uses_the_same_source_guard_as_the_bake() {
    use std::sync::Arc;
    use superspec_engine::{
        Session,
        authoring::{MaterialAssignment, ModelSource, Project},
    };
    let entry = "@standard/concrete/gallery-painterly.material.ts";
    let project = Project {
        schema_version: 1,
        entry: entry.into(),
        modules: [(entry.into(), superspec_catalog::material_module(entry).unwrap().into())].into(),
        models: vec![ModelSource {
            id: "gallery".into(),
            kind: "aml".into(),
            source: Some(r##"<architecture version="1" id="gallery"><material id="plain" color="#cccccc"/><box id="slab" width="2" depth="1" height="0.2" material="plain"/></architecture>"##.into()),
            ..Default::default()
        }],
        materials: vec![MaterialAssignment {
            id: "finish".into(),
            entry: entry.into(),
            meshes: vec!["gallery/slab".into()],
            parameters: [("sharedPigment".into(), true.into())].into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let shader = |replace| {
        let read = |key: &str| -> Result<Arc<[u8]>, String> {
            if replace && key.ends_with("/concrete-hue-blur-noise.png") {
                return Ok(Arc::from(PNG));
            }
            let asset = superspec_catalog::asset(key).ok_or_else(|| key.to_owned())?;
            std::fs::read(root.join(asset.source))
                .map(Arc::from)
                .map_err(|e| e.to_string())
        };
        let description = Session::default()
            .shade_project(&project, 1, &read, &|| false)
            .unwrap();
        description.metadata["materials"]["finish"]["shader"]["source"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    assert_ne!(
        shader(false),
        shader(true),
        "live uniforms must not reactivate a stale page"
    );
}

#[test]
fn a_material_partition_can_request_fixed_metric_texel_density() {
    let aml = r##"<architecture version="1" id="density-test" theme="standard-painterly">
        <material id="dense" role="wall-concrete" recipe-mapping="metric"
            recipe-preview-resolution="16" recipe-texel-density="96"/>
        <material id="body" color="#cccccc"/>
        <box id="slab" width="2" depth="1" height="0.25" material="body"/>
        <face-material id="dense-top" host="slab" face="top" material="dense"/>
    </architecture>"##;
    let read_image = |name: &str| {
        let asset = superspec_catalog::asset(name).ok_or_else(|| format!("Missing {name}"))?;
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        std::fs::read(root.join(asset.source)).map_err(|error| format!("{name}: {error}"))
    };
    let scene = superspec_engine::Session::default()
        .compile(aml, 1, &read_image)
        .unwrap();
    let face = scene
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.id == "slab/$material/dense")
        .unwrap();
    let material = scene
        .manifest
        .materials
        .iter()
        .find(|material| Some(material.id.as_str()) == face.material.as_deref())
        .unwrap();
    let asset = scene
        .manifest
        .assets
        .iter()
        .find(|asset| Some(asset.id.as_str()) == material.texture.as_deref())
        .unwrap();
    let image = superspec_codec::image::decode(
        &scene.asset_bytes[asset.byte_start..asset.byte_start + asset.byte_length],
    )
    .unwrap();
    let triangle = scene.indices[face.index_start..face.index_start + 3]
        .iter()
        .map(|index| face.vertex_start + *index as usize)
        .collect::<Vec<_>>();
    for (start, end) in triangle.iter().zip(triangle.iter().cycle().skip(1)) {
        let delta = |values: &[f32], components, axis| {
            f64::from(values[components * end + axis] - values[components * start + axis])
        };
        let meters = delta(&scene.positions, 3, 0).hypot(delta(&scene.positions, 3, 1));
        let texels = (delta(&scene.uvs, 2, 0) * image.width as f64)
            .hypot(delta(&scene.uvs, 2, 1) * image.height as f64);
        assert!((texels / meters - 96.).abs() < 0.05);
    }
}

#[test]
fn painterly_concrete_glint_is_suppressed_at_wall_ceiling_contacts() {
    use superspec_types::material::LiveArgument;

    let build = |ceiling, chip_coverage| {
        let aml = format!(
            r#"<architecture version="1" id="edge-contact" theme="standard-painterly">
                <material id="concrete" role="wall-concrete" recipe-mapping="metric"
                    recipe-texel-density="192" recipe-parameters='{{"chipCoverage":{chip_coverage},"chipSize":0.014,"edgeWidthVariation":0.18}}'/>
                <box id="wall" width="2" depth="0.25" height="1" material="concrete"/>
                {ceiling}
            </architecture>"#
        );
        let read_image = |name: &str| {
            let asset = superspec_catalog::asset(name).ok_or_else(|| format!("Missing {name}"))?;
            let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
            std::fs::read(root.join(asset.source)).map_err(|error| format!("{name}: {error}"))
        };
        let scene = superspec_engine::Session::default()
            .compile(&aml, 1, &read_image)
            .unwrap();
        let wall = scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.id == "wall")
            .unwrap();
        let material = scene
            .manifest
            .materials
            .iter()
            .find(|material| Some(material.id.as_str()) == wall.material.as_deref())
            .unwrap();
        let glint = material
            .live
            .iter()
            .find(|op| op.id == "edgeGlint")
            .unwrap();
        let grain = material
            .live
            .iter()
            .find(|op| op.id == "surfaceDetail")
            .unwrap();
        assert!(
            matches!(grain.arguments["cellSize"], LiveArgument::Constant { value } if value == 0.012)
        );
        assert!(
            matches!(grain.arguments["relief"], LiveArgument::Constant { value } if value == 0.)
        );
        let constant = |name| {
            let LiveArgument::Constant { value } = glint.arguments[name] else {
                panic!("Expected a material-wide {name}.");
            };
            value
        };
        assert_eq!(constant("diffuse"), 0.);
        assert!((0. ..=0.5).contains(&constant("bounce")));
        assert!(constant("directDiffuse") > 0. && constant("directDiffuse") <= 0.05);
        assert!(constant("specular") >= 8. * constant("directDiffuse"));
        assert!(constant("pull") <= 0.20);
        let asset_bytes = |id: &str| {
            let asset = scene
                .manifest
                .assets
                .iter()
                .find(|asset| asset.id == id)
                .unwrap();
            &scene.asset_bytes[asset.byte_start..asset.byte_start + asset.byte_length]
        };
        let packed = |name| {
            let LiveArgument::Texture {
                texture,
                channel,
                scale,
                offset,
            } = &glint.arguments[name]
            else {
                panic!("Expected a spatial {name}.");
            };
            let image = superspec_codec::image::decode(asset_bytes(texture)).unwrap();
            let amount: f64 = image
                .rgba
                .chunks_exact(4)
                .map(|pixel| f64::from(pixel[*channel as usize]) / 255. * scale + offset)
                .sum();
            ((image.width, image.height), amount)
        };
        let (dimensions, amount) = packed("mask");
        let (distance_dimensions, _) = packed("distance");
        let (coverage_dimensions, coverage) = packed("coverage");
        assert_eq!(dimensions, distance_dimensions);
        assert_eq!(dimensions, coverage_dimensions);
        // A uniform screen width arrives as a constant; a varied one shares the packed layout.
        match glint.arguments["screenWidth"] {
            LiveArgument::Constant { value } => assert!(value > 0.),
            _ => {
                let (width_dimensions, screen_width) = packed("screenWidth");
                assert_eq!(dimensions, width_dimensions);
                assert!(screen_width > 0.);
            }
        }
        let properties = superspec_codec::image::decode(asset_bytes(
            material.metallic_roughness_texture.as_deref().unwrap(),
        ))
        .unwrap();
        let total_roughness: u64 = properties
            .rgba
            .chunks_exact(4)
            .map(|pixel| u64::from(pixel[1]))
            .sum();
        (
            (wall.vertex_count, wall.index_count, dimensions),
            amount,
            coverage,
            asset_bytes(material.texture.as_deref().unwrap()).to_vec(),
            total_roughness,
            asset_bytes(material.normal_texture.as_deref().unwrap()).to_vec(),
        )
    };
    let (layout, exposed, coverage, base_color, roughness, normal) = build("", 0.);
    let (joined_layout, joined, joined_coverage, joined_base_color, joined_roughness, _) = build(
        r#"<box id="ceiling" position="-0.5 -0.5 1" width="3" depth="1.25" height="0.25" collidable="false"/>"#,
        0.,
    );
    assert_eq!(layout, joined_layout);
    assert!(
        base_color == joined_base_color,
        "Contact must not recolor the concrete."
    );
    assert!(
        roughness < joined_roughness,
        "The exposed edge should be smoother than the joined edge."
    );
    assert!(
        joined > 0. && joined < exposed * 0.9,
        "joined={joined}, exposed={exposed}"
    );
    assert!(
        joined_coverage < coverage,
        "The screen-width coverage must keep the contact exclusion."
    );
    let (chipped_layout, chipped_mask, chipped_coverage, chipped_color, _, chipped_normal) =
        build("", 0.30);
    assert_eq!(layout, chipped_layout);
    assert!(
        chipped_normal != normal,
        "Resolved chips must change the relief normal."
    );
    let base_pixels = superspec_codec::image::decode(&base_color).unwrap().rgba;
    let chipped_pixels = superspec_codec::image::decode(&chipped_color).unwrap().rgba;
    assert!(
        base_pixels
            .iter()
            .zip(&chipped_pixels)
            .all(|(base, chip)| base.abs_diff(*chip) <= 5),
        "Chips in the normal map should only shade the base pigment slightly."
    );
    assert_eq!(
        chipped_coverage, coverage,
        "Chips must not break the edge strip."
    );
    assert_eq!(
        chipped_mask, exposed,
        "Chips must not broaden the beveled highlight."
    );
}

#[test]
fn surface_operations_accept_uniform_controls_and_spatial_pigment_fields() {
    use superspec_engine::materialspec::program::{Sources, compile};
    let entry = "detail.material.ts";
    let compile_detail = |live| {
        let source = format!(
            r#"
import {{ creaseDistance, defineMaterial, param, pigmentLod, surface, surfaceDetail, vec3 }} from "@superspec/material/v1";
const size = param.scalar({{ default: 0.01, range: [0.001, 0.25] }});
export default defineMaterial({{ base: {{ baseColor: vec3(0.5) }}, live: [{live}] }});
"#
        );
        compile(&Sources {
            entry: entry.into(),
            modules: [(entry.into(), source)].into(),
        })
    };
    assert!(compile_detail("surfaceDetail({ cellSize: size, relief: 0.1 })").is_ok());
    assert!(
        compile_detail(
            "pigmentLod({ transition: size, color: vec3(surface.x, 0.22, 0.22), edgeDistance: creaseDistance(\"convex\", 35, 2) })"
        )
        .is_ok()
    );
    for (source, message) in [
        (
            "surfaceDetail({ cellSize: surface.x })",
            "material parameters",
        ),
        ("surfaceDetail({}), surfaceDetail({ relief: 0.1 })", "once"),
        ("pigmentLod({ farSize: surface.x })", "material parameters"),
        ("pigmentLod({}), pigmentLod({ edgeStrength: 0.1 })", "once"),
    ] {
        let errors = compile_detail(source).err().unwrap();
        assert!(
            errors
                .iter()
                .any(|error| { error.source.module == entry && error.message.contains(message) }),
            "{errors:?}"
        );
    }
}

#[test]
fn industrial_material_pairs_share_library_inputs_and_resolve_through_aml() {
    use superspec_engine::materialspec::program::{Sources, compile};
    for family in ["concrete", "metal", "tile", "wood"] {
        for finish in ["photographic", "painterly"] {
            let entry = format!("@standard/{family}/{finish}.material.ts");
            let text = superspec_catalog::text(&entry).unwrap();
            let modules =
                superspec_catalog::with_library_imports([(entry.clone(), text.into())].into());
            let program = compile(&Sources { entry, modules }).unwrap();
            let metadata = program.metadata();
            assert!(metadata.outputs.iter().any(|output| output == "base_color"));
            if finish == "painterly" && family != "tile" {
                assert!(
                    metadata
                        .required_inputs
                        .iter()
                        .any(|input| input == "features")
                );
                if let Some(normal) = match family {
                    "concrete" => Some("normal_offset"),
                    "wood" => Some("receiver_normal"),
                    _ => None,
                } {
                    assert!(metadata.outputs.iter().any(|output| output == normal));
                }
                assert_eq!(
                    metadata
                        .live
                        .iter()
                        .any(|operation| operation.id == "edgeGlint"),
                    family != "wood"
                );
            }
            if family == "concrete" {
                let chip_texture = if finish == "painterly" {
                    "concrete-painterly-chips.jpg"
                } else {
                    "weathering-flecks.jpg"
                };
                for image in [
                    format!("concrete-{finish}-4m.png"),
                    chip_texture.into(),
                    "concrete-hue-blur-noise.png".into(),
                ] {
                    let input = format!("image:@standard/textures/{image}");
                    assert!(metadata.required_inputs.contains(&input));
                }
                assert_eq!(
                    metadata.required_inputs.iter().any(|input| {
                        input == "image:@standard/textures/concrete-painterly-cracks.jpg"
                    }),
                    finish == "painterly"
                );
            } else {
                assert!(
                    metadata
                        .dependencies
                        .iter()
                        .any(|dependency| dependency.contains("industrial-surface"))
                );
            }
        }
    }
    let aml = |theme| {
        format!(
            r#"<architecture version="1" id="test" theme="{theme}">
                <material id="panel" role="wall-concrete" recipe-mapping="world" recipe-parameters='{{"tint":[0.77,0.78,0.80],"mottleScale":0.8}}'/>
                <material id="trim" role="service-metal"/>
                <material id="seat" role="bench-wood"/>
                <box id="host" width="1" depth="0.2" height="1" material="panel"/>
                <box id="fixture" position="2 0 0" width="0.2" depth="0.2" height="0.1" material="trim"/>
                <box id="plank" position="3 0 0" width="1" depth="0.4" height="0.06" material="seat"/>
            </architecture>"#
        )
    };
    let session = superspec_engine::Session::default();
    let read_image = |name: &str| {
        let asset =
            superspec_catalog::asset(name).ok_or_else(|| format!("Unexpected companion {name}"))?;
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        std::fs::read(root.join(asset.source)).map_err(|error| format!("{name}: {error}"))
    };
    let photo = session
        .compile(&aml("standard-photographic"), 1, &read_image)
        .unwrap();
    let paint = session
        .compile(&aml("standard-painterly"), 2, &read_image)
        .unwrap();
    assert_eq!(photo.manifest.colliders, paint.manifest.colliders);
    assert_eq!(photo.manifest.lighting, paint.manifest.lighting);
    assert_ne!(photo.manifest.style, paint.manifest.style);
    assert_ne!(photo.asset_bytes, paint.asset_bytes);
    assert!(!photo.asset_bytes.is_empty());
    let glint_receivers = |output: &superspec_engine::Scene| {
        output
            .manifest
            .materials
            .iter()
            .filter(|material| {
                material
                    .live
                    .iter()
                    .any(|operation| operation.id == "edgeGlint")
            })
            .count()
    };
    assert_eq!(glint_receivers(&photo), 0);
    assert_eq!(glint_receivers(&paint), 2);
    let invalid = aml("standard-photographic").replace("mapping=\"world\"", "mapping=\"unknown\"");
    let diagnostic = session
        .compile(&invalid, 3, &|asset| {
            Err(format!("Unexpected asset {asset}"))
        })
        .err()
        .expect("an invalid mapping must be rejected");
    assert_eq!(diagnostic.code, "AML_MATERIAL");
    assert!(diagnostic.message.contains("Invalid recipe mapping"));
}
#[test]
fn standard_glass_is_clear_and_reflective_in_both_themes() {
    use superspec_engine::materialspec::program::{Inputs, Sample, Sources, compile};
    use superspec_types::material::AlphaMode;

    let entry = "@standard/window/glass.material.ts";
    let source = superspec_catalog::text(entry).unwrap();
    let program = compile(&Sources {
        entry: entry.into(),
        modules: [(entry.into(), source.into())].into(),
    })
    .unwrap();
    for position in [[0., 0., 0.], [0.47, 0., 1.29]] {
        let sample = Sample {
            world: position,
            object: position,
            ..Default::default()
        };
        let glass = program.evaluate(&Inputs::default(), &sample).unwrap();
        assert_eq!(glass.base_color, [0.16, 0.26, 0.29]);
        assert!((glass.opacity - 0.16).abs() < 1e-12);
        assert_eq!(glass.roughness, 0.095);
        assert_eq!(glass.height, 0.);
    }
    for theme in ["standard-photographic", "standard-painterly"] {
        let aml = format!(
            r#"<architecture version="1" id="glazing" theme="{theme}">
                <material id="glass" role="window-glass" recipe-preview-resolution="64"/>
                <box id="pane" material="glass" width="0.8" depth="0.01" height="1.2"/>
            </architecture>"#
        );
        let scene =
            compile_with_assets(&aml, 0, &|name| Err(format!("Unexpected asset {name}"))).unwrap();
        let pane = scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.id == "pane")
            .unwrap();
        let glass = scene
            .manifest
            .materials
            .iter()
            .find(|material| Some(material.id.as_str()) == pane.material.as_deref())
            .unwrap();
        assert_eq!(glass.effective_alpha_mode(), AlphaMode::Blend);
        assert_eq!(glass.double_sided, Some(true));
        let [reflection] = glass.live.as_slice() else {
            panic!("The glass needs its reflection probe in {theme}.");
        };
        assert_eq!(reflection.id, "reflectionProbe");
    }
}

const SOURCE: &str = r##"<architecture version="1" id="library">
<material id="unused" texture="unreadable.png"/>
<material id="paint" color="#112233"/>
<box id="one" material="builtin:concrete"/>
<box id="two" position="2 0 0" material="builtin:tile-bed"/>
<box id="named" position="4 0 0" material="paint"/>
</architecture>"##;

#[test]
fn builtin_materials_keep_their_namespace_channels_and_used_asset_set() {
    let reads = RefCell::new(vec![]);
    let output = compile_with_assets(SOURCE, 0, &|name| {
        reads.borrow_mut().push(name.to_owned());
        Ok(PNG.to_vec())
    })
    .unwrap();
    let mut names = reads.borrow().clone();
    names.sort();
    assert_eq!(
        names,
        [
            // The concrete finishes declare a distant level with its own smaller image.
            "superspec-material:concrete-shared-lod128.png",
            "superspec-material:concrete-shared-normal.png",
            "superspec-material:concrete-shared.png"
        ]
    );
    let concrete = output
        .manifest
        .materials
        .iter()
        .find(|m| m.id == "builtin:concrete")
        .unwrap();
    assert_eq!(concrete.repeat, 0.125);
    assert_eq!(concrete.roughness, 0.96);
    assert_eq!(concrete.normal_scale, Some(1.));
    assert_eq!(concrete.color, "#ffffff");
    assert_eq!(concrete.metalness, 0.);
    assert_eq!(
        output
            .manifest
            .materials
            .iter()
            .find(|m| m.id == "paint")
            .unwrap()
            .color,
        "#112233"
    );
    // Every image the used finishes read is delivered once; the unused finish's image is not.
    assert_eq!(output.manifest.assets.len(), names.len());
    assert_eq!(output.asset_bytes, PNG.repeat(names.len()));
    assert!(!output.manifest.materials.iter().any(|m| m.id == "unused"));
    let hidden = r#"<architecture version="1" id="hidden"><box id="physics" material="builtin:concrete" visible="false"/></architecture>"#;
    let output = compile_with_assets(hidden, 0, &|_| {
        panic!("Collision-only geometry must not read render images")
    })
    .unwrap();
    assert_eq!(output.manifest.colliders.len(), 1);
    assert!(output.manifest.assets.is_empty());
    assert!(output.manifest.meshes.iter().all(|m| m.material.is_none()));
    assert_eq!(
        image_name("superspec-material:concrete-shared.png"),
        Some("concrete-shared.png")
    );
    for invalid in [
        "concrete-shared.png",
        "superspec-material:../concrete-shared.png",
        "superspec-material:unknown.png",
    ] {
        assert!(image_name(invalid).is_none());
    }
    assert!(material("concrete").is_none());
    let source = r#"<architecture version="1" id="channels"><box id="drain" material="builtin:worn-cast-iron"/><box id="glyph" material="builtin:passage-stencil-left" position="2 0 0"/></architecture>"#;
    let scene = compile_with_assets(source, 0, &|_| Ok(PNG.to_vec())).unwrap();
    let drain = scene
        .manifest
        .materials
        .iter()
        .find(|m| m.id == "builtin:worn-cast-iron")
        .unwrap();
    let stencil = scene
        .manifest
        .materials
        .iter()
        .find(|m| m.id == "builtin:passage-stencil-left")
        .unwrap();
    assert_eq!(stencil.alpha_cutoff, Some(0.34));
    // Each catalog channel resolves to a delivered image in the material namespace.
    for texture in [
        &drain.texture,
        &drain.normal_texture,
        &drain.metallic_roughness_texture,
        &stencil.texture,
    ] {
        let texture = texture.as_deref().expect("a catalog channel image");
        assert!(image_name(texture).is_some(), "{texture}");
        assert!(
            scene.manifest.assets.iter().any(|asset| asset.id == texture),
            "{texture} is delivered"
        );
    }
}

#[test]
fn structural_surfaces_retain_catalog_lighting_operations() {
    let source = r#"<architecture version="1" id="metal"><box id="trim" material="builtin:casement-enamel"/></architecture>"#;
    let scene = compile_with_assets(source, 0, &|_| Ok(PNG.to_vec())).unwrap();
    let trim = scene
        .manifest
        .materials
        .iter()
        .find(|m| m.id == "builtin:casement-enamel")
        .unwrap();
    assert!(trim.live.iter().any(|op| op.id == "virtualSky"));
    assert!(trim.live.iter().any(|op| op.id == "lightFloor"));
    assert_eq!(trim, &material(&trim.id).unwrap());
}

#[test]
fn builtin_errors_never_poison_later_compilation_or_hide_authored_overrides() {
    for source in [
        SOURCE.replace("builtin:concrete", "builtin:missing"),
        SOURCE.replace(
            "<box id=\"one\"",
            "<material id=\"builtin:concrete\"/><box id=\"one\"",
        ),
    ] {
        assert_eq!(
            compile_with_assets(&source, 0, &|_| Ok(PNG.to_vec()))
                .unwrap_err()
                .code,
            "AML_MATERIAL"
        );
    }
    assert_eq!(
        compile_with_assets(SOURCE, 0, &|name| Err(format!("Missing {name}")))
            .unwrap_err()
            .code,
        "AML_ASSET"
    );
    assert_eq!(
        compile_with_assets(SOURCE, 0, &|_| Ok(vec![1, 2, 3]))
            .unwrap_err()
            .code,
        "AML_ASSET"
    );
    assert!(
        compile_with_assets(SOURCE, 0, &|_| Ok(PNG.to_vec()))
            .unwrap()
            .manifest
            .success
    );
}
