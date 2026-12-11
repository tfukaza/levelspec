#[path = "support/catalog_asset.rs"]
mod catalog;
use catalog::catalog_asset;
use superspec_engine::{Session, library_assets};

const SOURCE: &str = include_str!("../src/construction/fixtures/modern-industrial.aml");
const PROCEDURAL: &str = include_str!("../src/construction/fixtures/procedural-industrial.aml");

#[test]
fn studio_fixture_boxes_follow_their_mounts() {
    let source = r#"<architecture version="1" id="fixtures" theme="standard">
      <box id="ceiling" width="2" depth="4" height=".1" position="5 3 3"
           rotation="0 0 90" lighting-fixture="runtime" collidable="false"/>
      <box id="wall" anchor="bottom-center" width="1" depth="1" height=".1"
           position="6 0 3" rotation="90 0 0" lighting-fixture="baked"/>
      <group id="hidden" visible="false">
        <box id="hidden-ceiling" lighting-fixture="runtime"/>
      </group>
    </architecture>"#;
    let scene = Session::default()
        .compile(source, 1, &catalog_asset)
        .unwrap();
    let lighting = scene.manifest.lighting.unwrap();
    let fixtures: Vec<_> = lighting.local_lights().collect();
    assert_eq!(fixtures.len(), 2);
    for (id, position, aim, runtime) in [
        ("fixture-ceiling", [3., 4., 2.955], [0., 0., -1.], true),
        ("fixture-wall", [6., 0.045, 3.], [0., 1., 0.], false),
    ] {
        let fixture = fixtures.iter().find(|fixture| fixture.id == id).unwrap();
        assert_eq!(fixture.runtime == Some(true), runtime);
        for axis in 0..3 {
            assert!((fixture.position.unwrap()[axis] - position[axis]).abs() < 1e-6);
            assert!((fixture.aim.unwrap()[axis] - aim[axis]).abs() < 1e-6);
        }
    }
}

#[test]
fn studio_profile_adds_scene_reflection_volumes_to_the_shared_rig() {
    let source = r#"<architecture version="1" id="reflection-room" theme="standard"
        lighting-profile="room.lighting.ts"><box id="floor"/></architecture>"#;
    let profile = r#"import { defineLighting } from "@superspec/lighting/v1";
      export default defineLighting({
        "version": 1, "rig": "@standard/rigs/day.lighting.json",
        "volumes": [{
          "id": "room", "kind": "reflection",
          "bounds": {"min": [-1, -1, 1], "max": [3, 3, 4]},
          "capture": [1, 2, 2]
        }]
      });"#;
    let scene = Session::default()
        .compile(source, 1, &|key| {
            if key == "room.lighting.ts" {
                Ok(profile.as_bytes().to_vec())
            } else {
                catalog_asset(key)
            }
        })
        .unwrap();
    let lighting = scene.manifest.lighting.unwrap();
    assert_eq!(lighting.sun().unwrap().intensity, 3.);
    assert_eq!(lighting.volumes.len(), 1);
    assert_eq!(lighting.volumes[0].id, "room");
    assert_eq!(lighting.volumes[0].capture, Some([1., 2., 2.]));
}

#[test]
fn office_timber_grain_follows_rotated_and_upright_members_in_physical_metres() {
    use superspec_geometry::math::{dot, sub};
    let source = r#"<architecture version="1" id="wood" theme="modern-industrial">
      <material id="oak" role="office-timber"/>
      <box id="flat" material="oak" width="1.6" depth="0.38" height="0.09"/>
      <box id="turned" material="oak" width="1.6" depth="0.38" height="0.09"
           position="4 0 0" rotation="0 0 37"/>
      <box id="upright" material="oak" width="0.38" depth="0.09" height="1.6" position="6 0 0"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(source, 0, &catalog_asset)
        .unwrap();
    let (sin, cos) = 37_f64.to_radians().sin_cos();
    for (name, origin, u, v) in [
        ("flat", [0., 0., 0.09], [1., 0., 0.], [0., 1., 0.]),
        ("turned", [4., 0., 0.09], [cos, sin, 0.], [-sin, cos, 0.]),
        ("upright", [6., 0., 0.], [0., 0., 1.], [1., 0., 0.]),
    ] {
        let mesh = scene
            .manifest
            .meshes
            .iter()
            .find(|m| m.object_id == name && m.visible)
            .unwrap();
        let mat = scene
            .manifest
            .materials
            .iter()
            .find(|m| Some(&m.id) == mesh.material.as_ref())
            .unwrap();
        let asset = scene
            .manifest
            .assets
            .iter()
            .find(|a| Some(&a.id) == mat.texture.as_ref())
            .unwrap();
        let image = superspec_codec::image::decode(
            &scene.asset_bytes[asset.byte_start..asset.byte_start + asset.byte_length],
        )
        .unwrap();
        let mut axial = 0.;
        let mut transverse = 0.;
        for face in
            scene.indices[mesh.index_start..mesh.index_start + mesh.index_count].chunks_exact(3)
        {
            let indices = [face[0], face[1], face[2]].map(|n| mesh.vertex_start + n as usize);
            let points = indices.map(|i| {
                sub(
                    std::array::from_fn(|a| f64::from(scene.positions[3 * i + a])),
                    origin,
                )
            });
            if points
                .iter()
                .any(|&p| dot(p, superspec_geometry::math::cross(u, v)).abs() > 1e-5)
            {
                continue;
            }
            let plane = points.map(|p| [dot(p, u), dot(p, v), 0.]);
            let red = |point: [f64; 2]| -> Option<f64> {
                let w = superspec_geometry::grading::barycentric([point[0], point[1], 0.], plane)?;
                let uv: [f64; 2] = std::array::from_fn(|a| {
                    (0..3)
                        .map(|k| w[k] * f64::from(scene.uvs[2 * indices[k] + a]))
                        .sum()
                });
                let x = (uv[0] * image.width as f64).floor() as usize;
                let y = ((1. - uv[1]) * image.height as f64).floor() as usize;
                Some(f64::from(image.rgba[4 * (x + y * image.width)]))
            };
            // Equal 25 mm steps in both directions, sampled on the same actual triangle.
            for i in 1..31 {
                for j in 1..12 {
                    let (s, t) = (0.05 * f64::from(i), 0.028 * f64::from(j));
                    if let (Some(p), Some(a), Some(b)) =
                        (red([s, t]), red([s + 0.025, t]), red([s, t + 0.025]))
                    {
                        axial += (a - p).abs();
                        transverse += (b - p).abs();
                    }
                }
            }
        }
        assert!(
            transverse > axial * 2. && transverse > 100.,
            "{name}: along {axial}, across {transverse}"
        );
    }
}

#[test]
fn kit_uses_catalog_companions_and_independent_collision() {
    let companions = library_assets(SOURCE).unwrap();
    for key in [
        "@standard/power/socket.glb",
        "@standard/power/plug-body.glb",
    ] {
        assert!(companions.contains(key), "{key}");
    }
    let assets = |name: &str| {
        assert!(companions.contains(name), "undiscovered companion {name}");
        catalog_asset(name)
    };
    let session = Session::default();
    let collision = session
        .compile_collision(SOURCE, 0, &|_| {
            panic!("visual asset read during collision compilation")
        })
        .unwrap();
    let scene = session.compile(SOURCE, 0, &assets).unwrap();
    let colliders = |scene: &superspec_model::Scene| {
        scene
            .manifest
            .colliders
            .iter()
            .map(|id| {
                let mesh = scene
                    .manifest
                    .meshes
                    .iter()
                    .find(|mesh| &mesh.id == id)
                    .unwrap();
                (mesh.object_id.clone(), mesh.bounds, mesh.index_count)
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(colliders(&scene), colliders(&collision));
    assert!(colliders(&scene).contains(&("block/body".into(), [[16., 3., 1.], [22., 7., 6.]], 36)));
    for owner in ["block/west-clerestory-1", "hall/bench", "hall/service-plug"] {
        assert!(
            scene
                .manifest
                .meshes
                .iter()
                .any(|mesh| mesh.object_id == owner && mesh.visible),
            "{owner}"
        );
    }
    let mut concrete_finishes = std::collections::BTreeSet::new();
    for owner in [
        "hall/west-wall",
        "hall/floor",
        "hall/gallery-1-west",
        "hall/north-wall",
        "hall/garden-base",
    ] {
        let material = scene
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.object_id == owner && mesh.visible)
            .and_then(|mesh| mesh.material.as_deref())
            .unwrap_or_else(|| panic!("Missing concrete finish on {owner}"));
        assert!(
            concrete_finishes.insert(material),
            "{owner} reused another surface's concrete finish"
        );
    }
    assert!(
        scene
            .manifest
            .batches
            .iter()
            .any(|batch| batch.object_id == "hall/garden-tree")
    );
    assert_eq!(scene.manifest.navigation_validation, "not-run");
    let lighting = scene.manifest.lighting.as_ref().unwrap();
    assert_eq!(
        lighting
            .lights
            .iter()
            .find(|light| light.id == "sun")
            .unwrap()
            .intensity,
        3.0
    );
    assert!(collision.manifest.lighting.is_none());
    let audited = superspec_engine::studiospec::audit::check(collision, &|| false).unwrap();
    let report = audited.manifest.validation.as_ref().unwrap();
    assert!(report.success);
    assert!(report.diagnostics.is_empty(), "{:?}", report.diagnostics);
}

#[test]
fn kit_errors_link_to_the_authored_declaration() {
    for (source, code, object) in [
        (
            SOURCE.replace("depth=\"11\"", "depth=\"3\""),
            "AML_BUILDING",
            "hall",
        ),
        (
            SOURCE.replace("modern-industrial", "standard-photographic"),
            "AML_THEME",
            "hall",
        ),
        (
            SOURCE.replace(
                "</architecture>",
                "<box id=\"block/body\" width=\"1\" depth=\"1\" height=\"1\"/></architecture>",
            ),
            "AML_DUPLICATE_ID",
            "block",
        ),
    ] {
        let error = library_assets(&source).unwrap_err();
        assert_eq!(error.code, code);
        assert_eq!(error.objects, [object]);
        assert!(error.source.line > 1);
    }
}

#[test]
fn both_kit_styles_discover_their_concrete_recipes() {
    let painterly = library_assets(SOURCE).unwrap();
    let photographic =
        library_assets(&SOURCE.replace("modern-industrial", "modern-industrial-photographic"))
            .unwrap();
    assert!(painterly.contains("@standard/textures/concrete-painterly-4m.png"));
    assert!(photographic.contains("@standard/textures/concrete-photographic-4m.png"));
}

#[test]
fn procedural_buildings_export_subthemes_with_independent_collision() {
    let companions = library_assets(PROCEDURAL).unwrap();
    let assets = |name: &str| {
        assert!(companions.contains(name), "undiscovered companion {name}");
        catalog_asset(name)
    };
    let session = Session::default();
    let collision = |source: &str| {
        session
            .compile_collision(source, 1, &|_| panic!("collision read a visual asset"))
            .unwrap()
    };
    let solid = collision(PROCEDURAL);
    let neutral = PROCEDURAL.replace("theme=\"modern-industrial\"", "theme=\"standard\"");
    let neutral = collision(&neutral);
    let visual = session.compile(PROCEDURAL, 1, &assets).unwrap();
    let lighting = visual.manifest.lighting.as_ref().unwrap();
    let fixtures: Vec<_> = lighting.local_lights().collect();
    let diffusers: Vec<_> = visual
        .manifest
        .meshes
        .iter()
        .filter(|mesh| {
            mesh.visible && mesh.material.as_deref() == Some("building-finish/fixture-diffuser")
        })
        .collect();
    assert!(!diffusers.is_empty());
    for mesh in diffusers {
        let [min, max] = mesh.bounds;
        let center = [
            (min[0] + max[0]) * 0.5,
            (min[1] + max[1]) * 0.5,
            min[2] - 0.045,
        ];
        assert!(
            fixtures.iter().any(|fixture| {
                fixture.runtime != Some(true)
                    && fixture
                        .position
                        .unwrap()
                        .into_iter()
                        .zip(center)
                        .all(|(actual, expected)| (actual - expected).abs() < 0.003)
            }),
            "No baked spotlight below {}",
            mesh.object_id
        );
    }
    let context = visual.manifest.architecture.as_ref().unwrap();
    assert!(context.objects.iter().any(|object| {
        object.id == "annex/body" && object.assemblies.iter().any(|id| id == "annex")
    }));
    assert_eq!(visual.manifest.navigation_validation, "not-run");
    let meshes = |owner: &str| {
        visual
            .manifest
            .meshes
            .iter()
            .filter(|m| m.object_id == owner && m.visible)
            .collect::<Vec<_>>()
    };
    for id in [
        "factory/facade/0/0/0/2/shutter",
        "factory/facade/0/0/0/2/steel-header",
        "factory/facade/0/0/0/2/pipe-main",
        "utility/body",
    ] {
        let visible = meshes(id);
        assert!(!visible.is_empty(), "{id}");
        if id.contains("facade") {
            assert!(
                visible
                    .iter()
                    .all(|m| !visual.manifest.colliders.contains(&m.id) && m.source.line > 1),
                "{id}"
            );
        }
    }
    for building in ["office", "annex", "gatehouse"] {
        let prefix = format!("{building}/");
        let parts = visual
            .manifest
            .meshes
            .iter()
            .filter(|m| {
                m.visible
                    && m.object_id.starts_with(&prefix)
                    && m.object_id != format!("{building}/body")
            })
            .collect::<Vec<_>>();
        assert!(
            !parts.is_empty(),
            "{building} lost its generated architecture"
        );
        assert!(
            parts
                .iter()
                .all(|m| m.source.line > 1 && !visual.manifest.colliders.contains(&m.id))
        );
    }
    assert!(
        !visual
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id.starts_with("utility/facade"))
    );

    fn collision_triangles(scene: &superspec_model::Scene) -> Vec<(&str, Vec<[f32; 3]>)> {
        scene
            .manifest
            .colliders
            .iter()
            .map(|id| {
                let mesh = scene.manifest.meshes.iter().find(|m| &m.id == id).unwrap();
                let vertices = scene.indices[mesh.index_start..mesh.index_start + mesh.index_count]
                    .iter()
                    .map(|i| {
                        let offset = (mesh.vertex_start + *i as usize) * 3;
                        scene.positions[offset..offset + 3].try_into().unwrap()
                    })
                    .collect();
                (mesh.object_id.as_str(), vertices)
            })
            .collect()
    }
    let triangles = collision_triangles(&solid);
    let mut bodies = triangles
        .iter()
        .map(|(owner, _)| *owner)
        .collect::<Vec<_>>();
    bodies.sort();
    assert_eq!(
        bodies,
        [
            "annex/body",
            "factory/body",
            "gatehouse/body",
            "office/body",
            "utility/body"
        ]
    );
    assert_eq!(triangles, collision_triangles(&visual));
    assert_eq!(triangles, collision_triangles(&neutral));
    assert!(
        !neutral
            .manifest
            .architecture
            .as_ref()
            .unwrap()
            .objects
            .iter()
            .any(|object| object.id.contains("/facade/"))
    );
    let alternate = collision(&PROCEDURAL.replace("subtheme=\"service\"", "subtheme=\"office\""));
    let reseeded = collision(&PROCEDURAL.replace("seed=\"6\"", "seed=\"14\""));
    assert_eq!(triangles, collision_triangles(&alternate));
    assert_eq!(triangles, collision_triangles(&reseeded));
    let facade = |scene: &superspec_model::Scene, building: &str| {
        let prefix = format!("{building}/");
        scene
            .manifest
            .architecture
            .as_ref()
            .unwrap()
            .objects
            .iter()
            .filter_map(|object| {
                let suffix = object.id.strip_prefix(&prefix)?;
                if suffix == "body" {
                    return None;
                }
                let design = [
                    "width",
                    "depth",
                    "height",
                    "position",
                    "rotation",
                    "material",
                    "parameters",
                ]
                .map(|key| object.attributes.get(key));
                Some((suffix.to_owned(), serde_json::to_string(&design).unwrap()))
            })
            .collect::<Vec<_>>()
    };
    assert_ne!(facade(&solid, "factory"), facade(&alternate, "factory"));
    assert_ne!(facade(&solid, "office"), facade(&reseeded, "office"));
    let moved = collision(&PROCEDURAL.replace(
        "id=\"office\" width",
        "id=\"moved\" position=\"-17 0 0\" width",
    ));
    assert_eq!(facade(&solid, "office"), facade(&moved, "moved"));

    use superspec_geometry::math::{cross, dot};
    let mass = triangles
        .iter()
        .find(|(owner, _)| *owner == "factory/body")
        .unwrap();
    let volume = mass
        .1
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| {
            let [a, b, c] = t.map(|p| p.map(f64::from));
            dot(a, cross(b, c)) / 6.
        })
        .sum::<f64>();
    assert!(
        (volume - (14. * 11. - 4. * 5. - 2. * 3.) * 5.8).abs() < 0.001,
        "{volume}"
    );
}

#[test]
fn procedural_building_roundtrip_and_source_errors() {
    let document = superspec_aml::architecture::parse(PROCEDURAL).unwrap();
    let serialized = superspec_aml::format::serialize(&document).unwrap();
    assert_eq!(
        library_assets(PROCEDURAL).unwrap(),
        library_assets(&serialized).unwrap()
    );
    for form in ["auto", "stepped", "split"] {
        let source = format!(
            r#"<architecture version="1" id="forms"><building id="office" massing="{form}" width="54" depth="20" floors="7"/></architecture>"#
        );
        let parsed = superspec_aml::architecture::parse(&source).unwrap();
        let serialized = superspec_aml::format::serialize(&parsed).unwrap();
        let restored = superspec_aml::architecture::parse(&serialized).unwrap();
        assert_eq!(restored.elements[0].text("massing"), Some(form));
    }
    let photographic = PROCEDURAL.replace("modern-industrial", "modern-industrial-photographic");
    assert!(
        library_assets(&photographic)
            .unwrap()
            .contains("@standard/textures/concrete-photographic-4m.png")
    );
    for (source, code, object) in [
        (
            PROCEDURAL.replace("front-edge=\"5\"", "massing=\"unknown\""),
            "AML_BUILDING",
            "annex",
        ),
        (
            "<architecture version=\"1\" id=\"empty\" theme=\"modern-industrial\">\n<group id=\"section\" subtheme=\"unknown\"/>\n</architecture>".into(),
            "AML_THEME",
            "section",
        ),
        (
            PROCEDURAL.replace("width=\"15\"", "width=\"500000\""),
            "AML_COMPLEXITY",
            "office",
        ),
        (
            PROCEDURAL.replace("subtheme=\"service\"", "subtheme=\"unknown\""),
            "AML_THEME",
            "production",
        ),
        (
            PROCEDURAL.replace("front-edge=\"5\"", "front-edge=\"7\""),
            "AML_BUILDING",
            "annex",
        ),
        (
            PROCEDURAL.replace("width=\"15\"", "footprint=\"0 0; 15 0; 15 5\" width=\"15\""),
            "AML_BUILDING",
            "office",
        ),
        (
            PROCEDURAL.replace(
                "points=\"10 4; 10 7; 12 7; 12 4\"",
                "points=\"5 4; 5 7; 8 7; 8 4\"",
            ),
            "AML_PROFILE",
            "factory/footprint",
        ),
        (
            PROCEDURAL.replace(
                "</architecture>",
                "<box id=\"office/body\" width=\"1\" depth=\"1\" height=\"1\"/></architecture>",
            ),
            "AML_DUPLICATE_ID",
            "office",
        ),
    ] {
        let error = Session::default()
            .compile_collision(&source, 1, &|_| panic!("collision read an asset"))
            .unwrap_err();
        assert_eq!(error.code, code, "{error:?}");
        assert_eq!(error.objects, [object]);
        assert!(error.source.line > 1);
    }
}
