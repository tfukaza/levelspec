use std::{collections::BTreeMap, sync::Arc};
use superspec_codec::image::{Image, decode};
use superspec_engine::{
    geometry_recipes::{
        mesh::{Mesh, Mode},
        primitives::face,
    },
    materialspec::{
        bake::BakedMaterial,
        surface::{Inputs, Layer, RasterSettings, Sample, rasterize},
    },
};
use superspec_geometry::Matrix;
use superspec_model::visual::{BakedVisualInput, VisualInput};

#[test]
fn worldspec_places_project_foliage_with_its_relative_companion() {
    let source = r#"<architecture version="1" id="local-foliage" theme="standard-photographic">
      <foliage id="oak" src="./plants/oak.tree.json" position="2 1 0"/>
      <foliage id="variety" src="plants/oak-variety.tree.json" position="4 1 0"/>
    </architecture>"#;
    let definition =
        include_str!("../src/treespec/fixtures/trees/courtyard-photographic.tree.json");
    let pigment = include_bytes!("../src/treespec/fixtures/trees/courtyard-leaf-cluster.png");
    let session = superspec_engine::Session::default();
    let scene = session
        .compile(source, 0, &|name| match name {
            "plants/oak.tree.json" => Ok(definition.as_bytes().to_vec()),
            "plants/oak-variety.tree.json" => {
                Ok(definition.replace("#625044", "#405062").into_bytes())
            }
            "plants/courtyard-leaf-cluster.png" => Ok(pigment.to_vec()),
            _ => Err(format!("Unexpected asset {name}")),
        })
        .unwrap();
    assert!(
        scene
            .manifest
            .batches
            .iter()
            .any(|batch| batch.object_id == "oak")
    );
    assert!(
        scene
            .manifest
            .assets
            .iter()
            .any(|asset| asset.id == "plants/courtyard-leaf-cluster.png")
    );
    assert!(scene.manifest.colliders.is_empty());
    for pigment in ["#625044", "#405062"] {
        assert!(
            scene
                .manifest
                .materials
                .iter()
                .any(|material| material.color == pigment)
        );
    }
}

#[test]
fn the_industrial_connector_sources_supply_a_chart_for_every_drawable_face() {
    use std::path::Path;
    use superspec_engine::geometry_recipes::definition::{generate, parse};
    use superspec_geometry::mesh::{mapped_triangle, metric_triangle_chart};

    for (name, triangles) in [("plug-body", 8_664), ("socket", 12_088)] {
        let entry = format!("@standard/power/{name}.geometry.json");
        let definition = parse(&entry, superspec_catalog::text(&entry).unwrap()).unwrap();
        let stock = generate(
            &definition,
            &Default::default(),
            &|key| {
                let asset =
                    superspec_catalog::asset(key).ok_or_else(|| format!("Missing {key}"))?;
                std::fs::read(
                    Path::new(env!("CARGO_MANIFEST_DIR"))
                        .join("src")
                        .join(asset.source),
                )
                .map(Arc::from)
                .map_err(|error| error.to_string())
            },
            &|| false,
        )
        .unwrap();
        let mut count = 0;
        for mesh in &stock.geometry.meshes {
            assert_eq!(mesh.uvs.len(), mesh.positions.len(), "{name}/{}", mesh.id);
            for (index, triangle) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
                count += 1;
                let corners = triangle.map(|vertex| vertex as usize);
                if metric_triangle_chart(corners.map(|corner| mesh.positions[corner])).is_some() {
                    assert!(
                        mapped_triangle(corners.map(|corner| mesh.uvs[corner])),
                        "{name}/{} triangle {index} has no usable source UV chart",
                        mesh.id
                    );
                }
            }
        }
        assert_eq!(count, triangles, "{name} stock face count");
    }
}

#[test]
fn a_worldspec_game_bake_keeps_the_catalog_items_production_budget() {
    use superspec_engine::{Session, authoring::Profile};

    let source = r#"<architecture version="1" id="item-bake">
      <visual-item id="pillar" src="@standard/concrete/circular-pillar.geometry.json"/>
    </architecture>"#;
    let companions = superspec_engine::library_assets(source).unwrap();
    let width = |profile| {
        let mut session = Session::default();
        session.set_world_material_profile(profile);
        let scene = session
            .compile(source, 0, &|name| {
                if !companions.contains(name) {
                    return Err(format!("No supplied project override for {name}"));
                }
                let asset = superspec_catalog::asset(name).unwrap();
                std::fs::read(
                    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                        .join("src")
                        .join(asset.source),
                )
                .map_err(|error| error.to_string())
            })
            .unwrap();
        scene
            .manifest
            .assets
            .iter()
            .map(|asset| {
                let bytes =
                    &scene.asset_bytes[asset.byte_start..asset.byte_start + asset.byte_length];
                decode(bytes).unwrap().width
            })
            .max()
            .unwrap()
    };
    assert_eq!(width(Profile::Preview), 128);
    assert!(width(Profile::Production) >= 256);
}

#[test]
fn standard_catalog_items_reuse_art_and_keep_aml_physics_independent() {
    use std::{cell::Cell, path::Path};
    use superspec_engine::worldspec::shipped;

    let source = r#"<architecture version="1" id="room" theme="standard">
      <box id="wall" width="1" depth="4" height="2"/>
      <definition id="notice">
        <object id="sign" src="@standard/signs/critical-power-01.prefab.json"/>
      </definition>
      <instance id="east" ref="notice" position="0 1 0.8"/>
      <instance id="west" ref="notice" position="0 3 0.8"/>
      <visual-item id="hidden" visible="false" src="@missing/hidden.geometry.json"/>
    </architecture>"#;
    let key = "@standard/signs/critical-power-01.glb";
    assert_eq!(
        shipped::library_assets(source)
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>(),
        [key]
    );
    let asset = superspec_catalog::asset(key).unwrap();
    let loads = Cell::new(0);
    let render = shipped::compile_with_assets(source, 1, &|path| {
        if path != key {
            return Err(format!("No supplied project override for {path}"));
        }
        loads.set(loads.get() + 1);
        std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join(asset.source),
        )
        .map_err(|error| error.to_string())
    })
    .unwrap();
    assert_eq!(loads.get(), 1);
    let by_owner = |owner| {
        render
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.object_id == owner)
            .collect::<Vec<_>>()
    };
    let east = by_owner("east/sign/__root/model");
    let west = by_owner("west/sign/__root/model");
    assert_eq!(east.iter().map(|mesh| mesh.index_count).sum::<usize>(), 330);
    assert_eq!(east.len(), west.len());
    for (a, b) in east.iter().zip(&west) {
        assert_eq!(a.material, b.material);
        assert!(a.visible && b.visible);
        assert!(!render.manifest.colliders.contains(&a.id));
        assert!(!render.manifest.colliders.contains(&b.id));
        assert!((b.bounds[0][1] - a.bounds[0][1] - 2.).abs() < 1e-6);
    }
    assert!(by_owner("hidden").is_empty());
    let collision = shipped::compile_collision_with_assets(source, 1, &|path| {
        assert_eq!(
            path, "@standard/signs/critical-power-01.prefab.json",
            "collision requested a render companion"
        );
        Ok(superspec_catalog::text(path).unwrap().as_bytes().to_vec())
    })
    .unwrap();
    assert_eq!(render.manifest.colliders, collision.manifest.colliders);
    assert_eq!(
        render.manifest.geometry_validation,
        collision.manifest.geometry_validation
    );
    assert_eq!(
        render.manifest.navigation_validation,
        collision.manifest.navigation_validation
    );
    let error = shipped::compile(
        &source.replace("theme=\"standard\"", "theme=\"unregistered\""),
        1,
    )
    .expect_err("A misspelled theme should produce a located diagnostic");
    assert_eq!(error.code, "AML_THEME");
    assert_eq!(error.source.line, 1);
}

#[test]
fn a_host_can_supply_its_own_item_authoring_generators() {
    use superspec_engine::{
        Session,
        authoring::Request,
        geometry_recipes::definition::{ItemMesh, NativeGenerators, NativeOutput, Values},
    };

    struct Gallery;
    impl NativeGenerators for Gallery {
        fn identity(&self, name: &str) -> Option<String> {
            (name == "gallery/tile").then(|| "gallery/tile@1".into())
        }
        fn names(&self) -> Vec<String> {
            vec!["gallery/tile".into()]
        }
        fn generate(
            &self,
            name: &str,
            _: &Values,
            _: &dyn Fn() -> bool,
        ) -> Result<NativeOutput, String> {
            assert_eq!(name, "gallery/tile");
            Ok(NativeOutput {
                meshes: vec![ItemMesh {
                    crease_owner: None,
                    vertex_attributes: Default::default(),
                    id: "tile".into(),
                    material_slot: "pigment".into(),
                    positions: vec![[0., 0., 0.], [2., 0., 0.], [0., 1., 0.]],
                    normals: vec![[0., 0., 1.]; 3],
                    uvs: vec![[0., 0.], [1., 0.], [0., 1.]],
                    indices: vec![0, 1, 2],
                    colors: vec![],
                    tangents: vec![],
                    additional_uvs: BTreeMap::new(),
                    roles: vec![],
                }],
                attachments: vec![],
            })
        }
    }

    let request = Request { kind: "geometry-draft".into(), entry: "gallery.geometry.json".into(),
        source: r#"{"format":"studiospec-geometry","version":1,"id":"gallery","parts":[{"id":"plate","generator":{"kind":"native","name":"gallery/tile"}}],"slots":{"pigment":{"entry":"builtin:display-glass"}}}"#.into(),
        ..Default::default() };
    let assets = |path: &str| Err(format!("Unexpected asset {path}"));
    assert!(
        Session::default()
            .build(&request, 1, &assets, &|| false)
            .is_err()
    );
    let mut session = Session::with_native_generators(0, Some(Arc::new(Gallery))).unwrap();
    let scene = session
        .build(&request, 1, &assets, &|| false)
        .unwrap()
        .model
        .scene(1)
        .unwrap();
    assert_eq!(
        scene.manifest.meshes[0].bounds,
        [[0., 0., 0.], [2., 1., 0.]]
    );
    assert_eq!(scene.manifest.meshes[0].index_count, 3);
}

struct GalleryTheme {
    tint: [f64; 3],
    roughness: f64,
}

impl GalleryTheme {
    fn panel(&self) -> (Mesh<'static>, BakedMaterial, BTreeMap<String, String>) {
        let concrete = superspec_catalog::material("builtin:concrete").unwrap();
        let materials = BTreeMap::from([(concrete.id.clone(), concrete.clone())]);
        let image = |pixel: [u8; 4]| Image {
            width: 1,
            height: 1,
            rgba: pixel.to_vec(),
            mime: "image/png",
        };
        let images = BTreeMap::from([
            (
                concrete.texture.clone().unwrap(),
                image([128, 128, 128, 255]),
            ),
            (
                concrete.normal_texture.clone().unwrap(),
                image([128, 128, 255, 255]),
            ),
        ]);
        let raster = rasterize(
            RasterSettings {
                bounds: [0., 0., 2., 1.],
                texels_per_meter: 2.,
                preserve: true,
                repeat: false,
                uv_coordinates: false,
                bump: false,
            },
            &|u, v| {
                Ok(Sample {
                    height: 0.,
                    layers: vec![Layer {
                        material: concrete.id.clone(),
                        weight: 1.,
                        uv: [u * concrete.repeat, v * concrete.repeat],
                        tint: Some(self.tint),
                        roughness: Some(self.roughness),
                        coatings: vec![],
                    }],
                    bump: None,
                    roughness: None,
                    height_weight: None,
                    layer_elevation_weight: None,
                })
            },
            &Inputs {
                materials: &materials,
                images: &images,
            },
            1_000_000,
            &|| false,
        )
        .unwrap();
        let bake = BakedMaterial::encode("gallery/panel", raster, &concrete, &|| false).unwrap();
        let mut mesh = Mesh::new(Mode::Render, 4, &|| false).unwrap();
        face(
            &mut mesh,
            Matrix::default(),
            "gallery-panel",
            "gallery-facing",
            &[[0., 0., 0.], [2., 0., 0.], [2., 0., 1.], [0., 0., 1.]],
            [0., 1., 0.],
            1.,
            Some(&[[0., 0.], [2., 0.], [2., 1.], [0., 1.]]),
            None,
            &|_, _, _| Ok([1.; 3]),
        )
        .unwrap();
        let geometry = mesh
            .vertices
            .iter()
            .map(|v| (v.position, v.normal, v.color))
            .collect::<Vec<_>>();
        let indices = mesh.indices.clone();
        bake.map_uvs(&mut mesh, "gallery-facing").unwrap();
        assert_eq!(
            mesh.vertices
                .iter()
                .map(|v| (v.position, v.normal, v.color))
                .collect::<Vec<_>>(),
            geometry
        );
        assert_eq!(mesh.indices, indices);
        let bindings = BTreeMap::from([("gallery-facing".into(), bake.material().id.clone())]);
        (mesh, bake, bindings)
    }
}

#[test]
fn another_theme_composes_the_common_catalog_material_and_local_item_contracts() {
    let catalog = superspec_catalog::material("builtin:concrete").unwrap();
    let (blue_mesh, blue, blue_bindings) = GalleryTheme {
        tint: [0.25, 0.5, 1.],
        roughness: 0.25,
    }
    .panel();
    let (warm_mesh, warm, warm_bindings) = GalleryTheme {
        tint: [1., 0.5, 0.25],
        roughness: 0.8,
    }
    .panel();
    assert_eq!(
        superspec_catalog::material("builtin:concrete").unwrap(),
        catalog
    );
    assert_eq!(blue_mesh.indices, warm_mesh.indices);
    assert_eq!(
        blue_mesh
            .vertices
            .iter()
            .map(|v| (v.position, v.normal, v.uv))
            .collect::<Vec<_>>(),
        warm_mesh
            .vertices
            .iter()
            .map(|v| (v.position, v.normal, v.uv))
            .collect::<Vec<_>>(),
    );
    for (mesh, bake, bindings) in [
        (&blue_mesh, &blue, &blue_bindings),
        (&warm_mesh, &warm, &warm_bindings),
    ] {
        let geometry: &dyn VisualInput = mesh;
        let finish: &dyn BakedVisualInput = bake;
        assert!(!geometry.surveying());
        assert_eq!(
            (geometry.vertices().len(), geometry.indices().len()),
            (4, 6)
        );
        assert_eq!(geometry.triangle_surfaces(), [0, 0]);
        assert!(
            geometry
                .indices()
                .iter()
                .all(|&index| (index as usize) < geometry.vertices().len())
        );
        assert!(
            geometry
                .vertices()
                .iter()
                .flat_map(|v| v.uv)
                .all(|uv| uv > 0. && uv < 1.)
        );
        assert_eq!(bindings[&geometry.surfaces()[0].slot], finish.material().id);
        finish.material().validate().unwrap();
        assert_eq!(finish.images().len(), 3);
        for path in finish.material().companions() {
            let bytes = &finish.images().iter().find(|(id, _)| id == path).unwrap().1;
            let image = decode(bytes).unwrap();
            assert_eq!((image.width, image.height), (8, 6));
            assert_eq!(image.rgba.len(), 8 * 6 * 4);
        }
        assert_eq!(finish.pixels(), 8 * 6 * 3);
    }
    let channel = |bake: &BakedMaterial, path: &str| {
        decode(&bake.images().iter().find(|(id, _)| id == path).unwrap().1).unwrap()
    };
    let blue_color = channel(&blue, blue.material().texture.as_deref().unwrap());
    let warm_color = channel(&warm, warm.material().texture.as_deref().unwrap());
    assert!(blue_color.rgba[2] > blue_color.rgba[0]);
    assert!(warm_color.rgba[0] > warm_color.rgba[2]);
    let blue_properties = channel(
        &blue,
        blue.material()
            .metallic_roughness_texture
            .as_deref()
            .unwrap(),
    );
    let warm_properties = channel(
        &warm,
        warm.material()
            .metallic_roughness_texture
            .as_deref()
            .unwrap(),
    );
    assert_eq!(&blue_properties.rgba[..4], &[255, 64, 0, 255]);
    assert_eq!(&warm_properties.rgba[..4], &[255, 204, 0, 255]);
}
