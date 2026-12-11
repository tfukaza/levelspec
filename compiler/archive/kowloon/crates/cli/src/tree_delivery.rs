//! Encode the theme's authored foliage rendition through the shared static-mesh exporter.

use serde_json::{Value, json};
use std::path::Path;
use superspec_engine::{Scene, worldspec::shipped};
use superspec_export::{
    MeshAsset, MeshAssetLevel, MeshAssetNode, Options, mesh_asset_levels, mesh_asset_nodes,
};
use superspec_types::color::srgb;

pub(crate) fn glb(mut scene: Scene, name: &str, options: &Options<'_>) -> Result<Vec<u8>, String> {
    let tree = shipped::foliage_prototype(&mut scene, name, options.cancelled)?;
    let image =
        superspec_codec::image::encode_small_cancellable(&tree.coverage, options.cancelled)?;
    let primitives: Vec<_> = tree
        .draws
        .iter()
        .map(|(mesh, material)| (mesh, *material))
        .collect();
    let levels: Vec<_> = tree
        .renditions
        .iter()
        .map(|level| MeshAssetLevel {
            node: &level.node,
            mesh: &level.mesh,
            primitives: &level.draws,
            extras: level.extras.clone(),
        })
        .collect();
    mesh_asset_levels(
        &MeshAsset {
            name,
            primitives: &primitives,
            materials: &tree.materials,
            images: &[(&image, "image/png")],
            scene_extras: serde_json::Value::Null,
        },
        &levels,
        options,
    )
}

pub(crate) fn vines(source: &str, options: &Options<'_>) -> Result<Vec<u8>, String> {
    let sites = shipped::climbing_vines(source, options.cancelled)?;
    if sites.is_empty() {
        return Ok(Vec::new());
    }
    let leaf = superspec_catalog::material("builtin:creeping-fig")
        .ok_or("The catalog is missing creeping fig pigment.")?;
    let mut keys = Vec::<String>::new();
    let mut assign = |key: Option<&str>| -> Result<Value, String> {
        let key =
            key.ok_or("The creeping fig finish requires color, surface and emissive maps.")?;
        let index = match keys.iter().position(|entry| entry == key) {
            Some(index) => index,
            None => {
                keys.push(key.into());
                keys.len() - 1
            }
        };
        Ok(json!({"index": index}))
    };
    let [r, g, b] = leaf.base_color_factor.unwrap_or_else(|| srgb(&leaf.color));
    let material = json!({
        "name": "painted creeping fig leaf",
        "pbrMetallicRoughness": {
            "baseColorFactor": [r, g, b, 1.],
            "baseColorTexture": assign(leaf.texture.as_deref())?,
            "metallicRoughnessTexture": assign(leaf.metallic_roughness_texture.as_deref())?,
            "metallicFactor": leaf.metalness,
            "roughnessFactor": leaf.roughness
        },
        "emissiveTexture": assign(leaf.emissive_texture.as_deref())?,
        "emissiveFactor": leaf.emissive_factor.unwrap_or_default(),
        "doubleSided": leaf.double_sided.unwrap_or(false),
        "extras": {"worldSpecOutline": leaf.outline}
    });
    let images = keys
        .iter()
        .map(|key| crate::assets::read(Path::new("."), key))
        .collect::<Result<Vec<_>, _>>()?;
    let image_views: Vec<_> = images
        .iter()
        .map(|bytes| (bytes.as_slice(), "image/png"))
        .collect();
    let primitives: Vec<_> = sites
        .iter()
        .flat_map(|site| [(&site.wood, 0), (&site.leaves, 1)])
        .collect();
    let indexes: Vec<_> = (0..sites.len()).map(|i| [2 * i, 2 * i + 1]).collect();
    let nodes: Vec<_> = sites
        .iter()
        .zip(&indexes)
        .map(|(site, primitives)| MeshAssetNode {
            node: &site.id,
            mesh: &site.id,
            primitives,
            extras: json!({"leafCount": site.leaf_count, "host": site.id}),
        })
        .collect();
    let wood = json!({
        "name": "creeping fig woody runners and petioles",
        "pbrMetallicRoughness": {"metallicFactor": 0., "roughnessFactor": 0.93},
        "emissiveFactor": [0.02, 0.012, 0.005], "extras": {"worldSpecOutline": false}
    });
    mesh_asset_nodes(
        &MeshAsset {
            name: "climbing vines",
            primitives: &primitives,
            materials: &[wood, material],
            images: &image_views,
            scene_extras: Value::Null,
        },
        &nodes,
        options,
    )
}
