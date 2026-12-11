//! Publish the MaterialSpec preview mesh from its reusable geometry recipe.
use std::{io::Write, sync::Arc};
use superspec_engine::geometry_recipes::definition::{ItemMesh, generate, parse};
use superspec_export::{MeshAsset, Options, mesh_asset_gltf};
use superspec_model::instances::LocalMesh;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let source = include_str!("../../engine/src/studiospec/assets/preview/sphere.geometry.json");
    let definition = parse("@standard/preview/sphere.geometry.json", source)?;
    let mut sphere = generate(
        &definition,
        &Default::default(),
        &|path| Err(format!("Unexpected sphere companion {path}.")),
        &|| false,
    )?;
    // The existing editable fixture rounds local positions before moving the sphere onto the floor.
    for position in &mut Arc::make_mut(&mut sphere.geometry).meshes[0].positions {
        *position = position.map(|value| f64::from(value as f32));
    }
    let [mesh]: [ItemMesh; 1] = sphere
        .flattened()?
        .try_into()
        .map_err(|_| "Expected a single preview sphere mesh.")?;
    let gltf_axis = |[x, y, z]: [f64; 3]| [x, z, -y];
    let local = LocalMesh {
        positions: mesh
            .positions
            .into_iter()
            .map(|point| gltf_axis(point).map(|v| v + 0.))
            .collect(),
        // Preserve the existing normal matrix arithmetic after the first Float32 quantization.
        normals: sphere.geometry.meshes[0]
            .normals
            .iter()
            .copied()
            .map(gltf_axis)
            .map(|normal| {
                let [x, y, z] = normal.map(|v| f64::from(v as f32));
                let matrix_normal = [
                    x + 0. * y + 0. * z,
                    0. * x + y + 0. * z,
                    0. * x + 0. * y + z,
                ];
                let inverse = (x * x + y * y + z * z).sqrt().recip();
                matrix_normal.map(|v| v * inverse)
            })
            .collect(),
        uvs: mesh.uvs.into_iter().map(|[u, v]| [u, 1. - v]).collect(),
        colors: vec![],
        indices: mesh.indices,
        tangents: vec![],
        vertex_attributes: Default::default(),
    };
    let matte = 0.24620132669705552;
    let material = serde_json::json!({
        "pbrMetallicRoughness": {"baseColorFactor": [matte, matte, matte, 1.], "metallicFactor": 0., "roughnessFactor": 1.}
    });
    let bytes = mesh_asset_gltf(
        &MeshAsset {
            name: "surface",
            primitives: &[(&local, 0)],
            materials: &[material],
            images: &[],
            scene_extras: serde_json::Value::Null,
        },
        &Options::default(),
    )?;
    std::io::stdout().lock().write_all(&bytes)?;
    Ok(())
}
