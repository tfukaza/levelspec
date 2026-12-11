use serde_json::json;
use std::collections::BTreeSet;
use superspec_engine::{
    compile_collision_with_assets, compile_with_assets,
    geometry_recipes::definition::{self as item, Values},
};
#[path = "support/catalog_asset.rs"]
mod catalog;
use catalog::catalog_asset;
use superspec_geometry::math::{add, cross, dot, scale, sub};

const STAIR: &str = "@standard/tokyo-office/stair.geometry.json";
const STUDY: &str = include_str!("./fixtures/tokyo-stair/courtyard.aml");

fn world(body: &str) -> String {
    format!("<architecture version=\"1\" id=\"stairs\" validation=\"premap\">{body}</architecture>")
}

#[test]
fn item_studio_selects_the_catalog_stair_and_resolves_seats_and_seams() {
    let source = superspec_catalog::text(STAIR).unwrap();
    let definition = item::parse(STAIR, source).unwrap();
    let absent = |name: &str| Err(format!("Unexpected item dependency {name}"));
    let generate =
        |parameters| item::generate(&definition, &parameters, &absent, &|| false).unwrap();
    let cast = generate(Values::new());
    assert!(cast.surface_seams.is_empty());
    assert!(
        cast.geometry
            .meshes
            .iter()
            .any(|m| m.material_slot == "body")
    );
    assert!(
        cast.attachments
            .iter()
            .any(|mount| mount.name == "flight/arrival" && mount.position == [0., 0.9, 0.45])
    );
    let tiled = generate(Values::from([
        ("treadFinish".into(), json!("tile")),
        ("nosing".into(), json!("metal")),
    ]));
    for (bare, covered) in cast
        .geometry
        .bounds
        .iter()
        .flatten()
        .zip(tiled.geometry.bounds.iter().flatten())
    {
        assert!((bare - covered).abs() < 1e-6);
    }
    assert!(
        tiled
            .geometry
            .meshes
            .iter()
            .any(|m| m.material_slot == "nosing")
    );
    assert_eq!(tiled.surface_seams.len(), 1);
    assert!(tiled.surface_seams.iter().all(|(id, seams)| {
        id.ends_with("/tread") && seams.iter().all(|seam| seam.id == "tile-grout")
    }));
    let tinted = generate(Values::from([(
        "bodyTint".into(),
        json!([0.35, 0.37, 0.36]),
    )]));
    assert_eq!(cast.geometry_key, tinted.geometry_key);
}

#[test]
fn courtyard_flights_keep_canonical_treads_and_publish_catalog_receivers() {
    let no_file = |path: &str| Err(format!("Unexpected world asset {path}"));
    let mut collision = compile_collision_with_assets(STUDY, 1, &no_file).unwrap();
    superspec_engine::validation::audit(&mut collision, &|| false).unwrap();
    let report = collision.manifest.validation.as_ref().unwrap();
    assert_eq!(report.routes.len(), 1);
    assert!(report.routes[0].reachable, "{:?}", report.routes[0]);
    let finished = compile_with_assets(STUDY, 1, &catalog_asset).unwrap();
    let collision_points = |scene: &superspec_engine::Scene| {
        scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| scene.manifest.colliders.contains(&mesh.id))
            .flat_map(|mesh| {
                scene.positions[mesh.vertex_start * 3..(mesh.vertex_start + mesh.vertex_count) * 3]
                    .chunks_exact(3)
            })
            .map(|p| [p[0].to_bits(), p[1].to_bits(), p[2].to_bits()])
            .collect::<BTreeSet<_>>()
    };
    assert_eq!(collision_points(&finished), collision_points(&collision));
    for owner in ["tiled-entry", "outbound", "return", "spiral"] {
        assert!(
            finished.manifest.meshes.iter().any(|mesh| {
                mesh.object_id == owner && mesh.visible && mesh.mesh_artifact_id.is_some()
            }),
            "missing visual stair {owner}"
        );
        assert!(
            collision.manifest.meshes.iter().any(|mesh| {
                mesh.object_id == owner && collision.manifest.colliders.contains(&mesh.id)
            }),
            "missing collision stair {owner}"
        );
    }
    // Probe the middle of each riser a little above the preceding tread.
    // This is where the previous open-riser exhibition flight let light through.
    for step in 1..18 {
        let angle = (step as f64 * 15.).to_radians();
        let (sin, cos) = angle.sin_cos();
        let point = [
            13. + 1.38 * cos,
            3.4 + 1.38 * sin,
            0.16 * step as f64 + 0.02,
        ];
        let tangent = [-sin, cos, 0.];
        let origin = add(point, scale(tangent, -0.02));
        for (name, scene, visible) in [
            ("render", &finished, true),
            ("collision", &collision, false),
        ] {
            assert!(
                scene
                    .manifest
                    .meshes
                    .iter()
                    .filter(|mesh| mesh.object_id == "spiral" && mesh.visible == visible)
                    .any(|mesh| scene.indices
                        [mesh.index_start..mesh.index_start + mesh.index_count]
                        .as_chunks::<3>()
                        .0
                        .iter()
                        .any(|triangle| {
                            let [a, b, c] = triangle.map(|i| {
                                let offset = (mesh.vertex_start + i as usize) * 3;
                                std::array::from_fn(|axis| {
                                    f64::from(scene.positions[offset + axis])
                                })
                            });
                            let [ab, ac] = [sub(b, a), sub(c, a)];
                            let h = cross(tangent, ac);
                            let divisor = dot(ab, h);
                            if divisor.abs() < 1e-10 {
                                return false;
                            }
                            let from_a = sub(origin, a);
                            let u = dot(from_a, h) / divisor;
                            let q = cross(from_a, ab);
                            let v = dot(tangent, q) / divisor;
                            let distance = dot(ac, q) / divisor;
                            u >= -1e-7
                                && v >= -1e-7
                                && u + v <= 1. + 1e-7
                                && (0.019..=0.021).contains(&distance)
                        })),
                "spiral riser {step} has a through-gap in {name}"
            );
        }
    }
    let entry = collision
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.object_id == "tiled-entry")
        .unwrap();
    let positions =
        &collision.positions[entry.vertex_start * 3..(entry.vertex_start + entry.vertex_count) * 3];
    for tread in [0.154, 0.307, 0.46] {
        assert!(
            positions
                .chunks_exact(3)
                .any(|p| (p[2] - tread).abs() < 1e-6)
        );
    }
}

#[test]
fn stair_placement_count_does_not_multiply_visual_prototypes_or_materials() {
    let inspect = |count| {
        let mut body = r#"<path id="axis" points="0 0 0; 0 0.9 0.45"/>"#.to_owned();
        for index in 0..count {
            body.push_str(&format!(
                r#"<stairs id="entry-{index}" src="{STAIR}" path="axis" width="1.8" count="3"
                position="{} 0 0" rotation="0 0 {}"/>"#,
                index * 3,
                (index % 4) * 90
            ));
        }
        let scene = compile_with_assets(&world(&body), 4, &catalog_asset).unwrap();
        let rendered: Vec<_> = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.visible)
            .collect();
        let owners: BTreeSet<_> = rendered
            .iter()
            .map(|mesh| mesh.object_id.as_str())
            .collect();
        let artifact_ids: BTreeSet<_> = rendered
            .iter()
            .map(|mesh| mesh.mesh_artifact_id.as_ref().expect("local prototype"))
            .collect();
        let geometry_bytes = artifact_ids
            .iter()
            .map(|id| {
                let mesh = rendered
                    .iter()
                    .find(|mesh| mesh.mesh_artifact_id.as_ref() == Some(id))
                    .unwrap();
                mesh.vertex_count * 11 * 4 + mesh.index_count * 4
            })
            .sum::<usize>();
        let image_bytes = scene
            .manifest
            .assets
            .iter()
            .map(|a| a.byte_length)
            .sum::<usize>();
        assert_eq!(owners.len(), count);
        (
            artifact_ids.len(),
            geometry_bytes,
            scene.manifest.materials.len(),
            image_bytes,
        )
    };
    let baseline = inspect(1);
    assert_eq!(baseline, inspect(10));
    assert_eq!(baseline, inspect(50));
}

#[test]
fn stair_shape_controls_and_boolean_operands_report_the_authored_source() {
    let no_file = |path: &str| Err(format!("Unexpected world asset {path}"));
    for (body, expected) in [
        (r#"<stairs id="bad" layout="spiral" inner-radius="1" outer-radius="2" rise="2.3" sweep-angle="360"/>"#.into(),
            "catalog asset"),
        (format!(r#"<stairs id="bad" src="{STAIR}" layout="spiral" inner-radius="1" outer-radius="0.6" rise="2.3" sweep-angle="360"/>"#),
            "radius"),
        (format!(r#"<path id="axis" points="0 0 0;0 0.9 0.45"/><subtract id="cut"><stairs id="bad" src="{STAIR}" path="axis" width="1.8"/><box id="tool"/></subtract>"#),
            "booleans"),
        (format!(r#"<path id="axis" points="0 0 0;0 0.9 0.45"/><stairs id="bad" src="{STAIR}" path="axis" width="1.8" parameters='{{"width":2}}'/>"#),
            "flight dimensions"),
    ] {
        let diagnostic = compile_collision_with_assets(&world(&body), 1, &no_file).unwrap_err();
        assert_eq!(diagnostic.code, "AML_STAIR");
        assert!(diagnostic.message.contains(expected), "{:?}", diagnostic);
        assert!(diagnostic.source.line > 0);
    }
}
