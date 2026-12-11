use superspec_engine::itemspec::{
    mesh::{Mesh, Mode},
    primitives::{PatchVertex, face, patch},
};
use superspec_geometry::Matrix;
use superspec_model::visual::VisualInput;

#[test]
fn native_weed_underpainting_preserves_the_mound_and_seam_sources() {
    use superspec_engine::itemspec::definition::{
        Environment, NativeGenerators, parse, prepare_in,
    };
    use superspec_engine::worldspec::themes::kowloon::items::Natives;

    let source = include_bytes!("fixtures/weed-underpainting/legacy.glb");
    let natives = std::sync::Arc::new(Natives::new());
    let authored = [
        include_str!("../src/worldspec/themes/kowloon/assets/items/plants/weed-paint.item.json"),
        include_str!("../src/worldspec/themes/kowloon/assets/items/plants/weed-seam.item.json"),
    ];
    for (scene, variant, vertices, triangles) in [(0, "mound", 1205, 1300), (1, "seam", 664, 720)] {
        let standalone = parse("weed.item.json", authored[scene]).unwrap();
        let mut embedded =
            Environment::new(&|name| Err(format!("Unexpected geometry dependency {name}.")));
        embedded.natives = Some(natives.clone());
        let built = prepare_in(&standalone, &Default::default(), &mut embedded, &|| false)
            .unwrap()
            .build(&|| false)
            .unwrap();
        assert_eq!(built.geometry.meshes[0].indices.len(), triangles * 3);

        let definition = serde_json::json!({
            "format": "itemspec", "version": 1, "id": "weed-source",
            "parts": [{"id":"model","generator": { "kind": "glb", "asset": "weed-paint.glb", "scene": scene }}],
            "collision": "none"
        });
        let definition = parse("weed-source.item.json", &definition.to_string()).unwrap();
        let assets = |name: &str| {
            assert_eq!(name, "weed-paint.glb");
            Ok(std::sync::Arc::from(source.as_slice()))
        };
        let prior = prepare_in(
            &definition,
            &Default::default(),
            &mut Environment::new(&assets),
            &|| false,
        )
        .unwrap()
        .build(&|| false)
        .unwrap()
        .flattened()
        .unwrap()
        .remove(0);
        let values = [("variant".into(), variant.into())].into();
        let native = natives
            .generate("kowloon/weed-underpainting", &values, &|| false)
            .unwrap()
            .meshes
            .remove(0);
        assert_eq!(
            (native.positions.len(), native.indices.len()),
            (vertices, triangles * 3)
        );
        assert_eq!(native.indices, prior.indices);
        assert_eq!(native.positions, prior.positions);
        assert_eq!(native.colors, prior.colors);
        for (uv, old) in native.uvs.iter().zip(prior.uvs) {
            assert_eq!(*uv, [old[0], 1. - old[1]]);
        }
        for (normal, old) in native.normals.iter().zip(prior.normals) {
            assert!(normal.iter().zip(old).all(|(a, b)| (a - b).abs() < 1e-7));
        }
        for vertex in native.indices.iter().copied().map(|index| index as usize) {
            let (tangent, old) = (native.tangents[vertex], prior.tangents[vertex]);
            assert_eq!(tangent[3], old[3]);
            assert!(
                tangent[..3]
                    .iter()
                    .zip(old)
                    .all(|(a, b)| (a - b).abs() < 1e-6)
            );
        }
    }
}

#[test]
fn native_weed_blades_keep_a_metric_chart_through_every_keel_and_tip() {
    use superspec_engine::itemspec::definition::{
        Environment, NativeGenerators, Values, parse, prepare_in,
    };
    use superspec_engine::worldspec::themes::kowloon::items::Natives;
    use superspec_geometry::math::{length, sub};

    let source = include_str!("../src/worldspec/themes/kowloon/assets/items/plants/weed.item.json");
    let definition = parse("weed.item.json", source).unwrap();
    let natives = std::sync::Arc::new(Natives::new());
    for variant in ["mound", "seam"] {
        let values: Values = [
            ("seed".into(), 7.into()),
            ("variant".into(), variant.into()),
        ]
        .into();
        let direct = natives
            .generate("kowloon/weed-blades", &values, &|| false)
            .unwrap();
        let blade = &direct.meshes[0];
        assert_eq!(blade.uvs.len(), blade.positions.len());
        assert!(blade.positions.len().is_multiple_of(16));
        for (p, uv) in blade
            .positions
            .chunks_exact(16)
            .zip(blade.uvs.chunks_exact(16))
        {
            assert_eq!(uv[1], [0., 0.]);
            let mut distance = 0.;
            for center in [1, 4, 7, 10, 13] {
                let [left, right] = [center - 1, center + 1];
                if center > 1 {
                    distance += length(sub(p[center], p[center - 3]));
                }
                assert!((uv[center][1] - distance).abs() < 1e-10);
                assert_eq!(uv[center][0], 0.);
                assert!(uv[left][0] < 0. && uv[right][0] > 0.);
                for (corner, sign) in [(left, -1.), (right, 1.)] {
                    assert!(
                        (uv[corner][0] - sign * length(sub(p[corner], p[center]))).abs() < 1e-10
                    );
                    assert_eq!(uv[corner][1], uv[center][1]);
                }
            }
            distance += length(sub(p[15], p[13]));
            assert_eq!(uv[15][0], 0.);
            assert!((uv[15][1] - distance).abs() < 1e-10);
        }
        for triangle in blade.indices.as_chunks::<3>().0 {
            let [a, b, c] = triangle.map(|index| blade.uvs[index as usize]);
            let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            assert!(area.is_finite() && area.abs() > 1e-9);
        }

        let mut environment =
            Environment::new(&|name| Err(format!("Unexpected geometry dependency {name}.")));
        environment.natives = Some(natives.clone());
        let item = prepare_in(&definition, &values, &mut environment, &|| false)
            .unwrap()
            .build(&|| false)
            .unwrap();
        let composed = item
            .geometry
            .meshes
            .iter()
            .find(|mesh| mesh.material_slot == "grass")
            .unwrap();
        assert_eq!(composed.uvs, blade.uvs);
        assert_eq!(composed.indices, blade.indices);
    }
}

#[test]
fn duct_register_retains_the_opening_and_separate_finish_slots() {
    use superspec_engine::worldspec::shipped::duct::{Frame, register};
    use superspec_geometry::math::{cross, length, sub};

    let frame = Frame {
        origin: [0.; 3],
        across: [1., 0., 0.],
        up: [0., 0., 1.],
        outward: [0., -1., 0.],
    };
    for (width, blades) in [(0.56, 216), (0.3, 112)] {
        let geometry = register(width, 0.19, frame, &|| false).unwrap();
        let reflected = Frame {
            origin: [2., 3., 4.],
            outward: [0., 1., 0.],
            ..frame
        };
        let mounted = register(width, 0.19, reflected, &|| false).unwrap();
        for (local, mounted) in geometry.meshes.iter().zip(mounted.meshes) {
            assert_eq!(local.uvs, mounted.uvs);
        }
        assert_eq!(geometry.opening_half, [width / 2. - 0.016, 0.079]);
        let mut parts = geometry.meshes.into_iter();
        for (slot, faces) in [
            ("border", 16),
            ("throat", 10),
            ("rear-vanes", 10),
            ("blades", blades),
        ] {
            let part = parts.next().unwrap();
            assert_eq!(part.material_slot, slot);
            assert_eq!(part.indices.len(), faces * 3);
            assert_eq!(part.positions.len(), part.normals.len());
            assert_eq!(part.uvs.len(), part.positions.len());
            assert_eq!(part.colors, vec![[1.; 4]; part.positions.len()]);
            for triangle in part.indices.chunks_exact(3) {
                let [a, b, c] = [0, 1, 2].map(|corner| triangle[corner] as usize);
                let [p, q, r] = [a, b, c].map(|vertex| part.positions[vertex]);
                let xyz = length(cross(sub(q, p), sub(r, p)));
                let [[u0, v0], [u1, v1], [u2, v2]] = [a, b, c].map(|vertex| part.uvs[vertex]);
                let uv = (u1 - u0) * (v2 - v0) - (v1 - v0) * (u2 - u0);
                assert!(uv > 0. && (uv - xyz).abs() < 1e-12, "{slot} face UVs");
            }
            assert!(
                part.normals
                    .iter()
                    .all(|&normal| (length(normal) - 1.).abs() < 1e-12)
            );
        }
        assert!(parts.next().is_none());
    }
    let invalid = Frame {
        across: frame.up,
        ..frame
    };
    assert!(register(0.56, 0.19, invalid, &|| false).is_err());
    assert!(register(0., 0.19, frame, &|| false).is_err());
    assert!(register(0.56, 0.19, frame, &|| true).is_err());
}

#[test]
fn unthemed_item_geometry_exposes_complete_model_input() {
    let mut mesh = Mesh::new(Mode::Render, 8, &|| false).unwrap();
    face(
        &mut mesh,
        Matrix::default(),
        "panel",
        "paint",
        &[[0., 0., 0.], [2., 0., 0.], [2., 0., 1.], [0., 0., 1.]],
        [0., 1., 0.],
        2.,
        None,
        None,
        &|_, _, normal| {
            assert_eq!(normal, [0., 1., 0.]);
            Ok([0.2, 0.4, 0.6])
        },
    )
    .unwrap();
    let input: &dyn VisualInput = &mesh;
    assert_eq!(input.indices().len(), 6);
    assert_eq!(input.vertices().len(), 4);
    assert_eq!(input.surfaces()[0].part, "panel");
    assert_eq!(input.surfaces()[0].slot, "paint");
    assert_eq!(input.triangle_surfaces(), [0, 0]);
    assert!(input.vertices().iter().any(|v| v.uv == [4., 2.]));
    assert!(input.vertices().iter().all(|v| v.color == [0.2, 0.4, 0.6]));
    assert!(!input.surveying());
}

#[test]
fn item_patch_survey_omits_appearance_and_render_rejects_invalid_attributes() {
    let point = |x, y| PatchVertex {
        at: [x, y, 0.],
        uv: [f64::NAN; 2],
        tint: [f64::INFINITY; 3],
    };
    let grid = [
        vec![point(0., 0.), point(1., 0.)],
        vec![point(0., 1.), point(1., 1.)],
    ];
    let mut survey = Mesh::new(Mode::Survey, 10, &|| false).unwrap();
    patch(
        &mut survey,
        Matrix::default(),
        "patch",
        "unresolved-material",
        &grid,
        false,
    )
    .unwrap();
    assert_eq!(survey.triangle_count(), 2);
    let mut render = Mesh::new(Mode::Render, 10, &|| false).unwrap();
    assert!(
        patch(
            &mut render,
            Matrix::default(),
            "patch",
            "paint",
            &grid,
            false
        )
        .is_err()
    );
    assert!(render.vertices.is_empty());
}

#[test]
fn item_primitives_reject_scaled_or_sheared_frames_before_emission() {
    let points = [[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
    let point = |at| PatchVertex {
        at,
        uv: [0.; 2],
        tint: [1.; 3],
    };
    let grid = [
        vec![point(points[0]), point(points[1])],
        vec![point(points[3]), point(points[2])],
    ];
    for matrix in [
        Matrix([[2., 0., 0.], [0., 1., 0.], [0., 0., 1.], [0.; 3]]),
        Matrix([[1., 0., 0.], [0.6, 0.8, 0.], [0., 0., 1.], [0.; 3]]),
    ] {
        let mut mesh = Mesh::new(Mode::Render, 8, &|| false).unwrap();
        assert!(
            face(
                &mut mesh,
                matrix,
                "panel",
                "paint",
                &points,
                [0., 0., 1.],
                1.,
                None,
                None,
                &|_, _, _| panic!("invalid frame must fail before appearance evaluation")
            )
            .is_err()
        );
        assert!(patch(&mut mesh, matrix, "panel", "paint", &grid, false).is_err());
        assert!(mesh.vertices.is_empty());
        assert!(mesh.indices.is_empty());
        face(
            &mut mesh,
            Matrix::default(),
            "panel",
            "paint",
            &points,
            [0., 0., 1.],
            1.,
            None,
            None,
            &|_, _, _| Ok([1.; 3]),
        )
        .unwrap();
        assert_eq!(mesh.triangle_count(), 2);
    }
}
