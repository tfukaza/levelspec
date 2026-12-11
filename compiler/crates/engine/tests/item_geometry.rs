use superspec_engine::geometry_recipes::{
    mesh::{Mesh, Mode},
    primitives::{PatchVertex, face, patch},
};
use superspec_geometry::Matrix;
use superspec_model::visual::VisualInput;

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

#[test]
fn wall_run_head_cap_is_the_only_surface_in_its_top_plane() {
    // Everything under the cap stops inside it, so no face beneath competes with the
    // cap's top for depth when the wall is seen from above.
    use serde_json::json;
    use std::sync::Arc;
    use superspec_engine::geometry_recipes::definition;
    let key = "@standard/industrial/factory-wall-run.geometry.json";
    let item = definition::parse(key, superspec_catalog::text(key).unwrap()).unwrap();
    let read = |name: &str| {
        superspec_catalog::text(name)
            .map(|source| Arc::<[u8]>::from(source.as_bytes()))
            .ok_or_else(|| format!("Missing catalog asset {name}"))
    };
    for (length, height, depth, detail) in
        [(12.5, 3.2, 0.5, 2), (9., 6., 0.5, 0), (4.4, 4.8, 1., 1)]
    {
        let controls = definition::Values::from([
            ("length".into(), json!(length)),
            ("height".into(), json!(height)),
            ("depth".into(), json!(depth)),
            ("detail".into(), json!(detail)),
        ]);
        let wall = definition::generate(&item, &controls, &read, &|| false).unwrap();
        let meshes = &wall.geometry.meshes;
        assert!(meshes.iter().any(|m| m.id.starts_with("wall-bay")));
        let transforms = wall.geometry.world_transforms().unwrap();
        let mut cap = 0;
        for (node, matrix) in wall.geometry.nodes.iter().zip(&transforms) {
            for mesh in node.meshes.iter().map(|&i| &meshes[i]) {
                for t in mesh.indices.chunks_exact(3) {
                    let [a, b, c] = [0, 1, 2].map(|k| matrix.point(mesh.positions[t[k] as usize]));
                    let up = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
                    if up > 1e-9 && [a, b, c].iter().all(|p| (p[2] - height).abs() < 1e-4) {
                        assert!(
                            mesh.id.starts_with("head-cap"),
                            "{} lies in the cap's top plane",
                            mesh.id
                        );
                        cap += 1;
                    }
                }
            }
        }
        assert!(cap > 0);
    }
}
