//! Bind LevelSpec's catalog of procedural materials to the generic TreeSpec scene builder.
use super::{grass, key, tree};
use crate::{Session, authoring::Request};
use foliage::{companion_paths, read_tree};
pub use foliage::{
    GrassLawnSpecies, grass_model, grass_model_with_atlases, grass_model_with_species, grass_species,
    place_tree,
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_asset_kernels::treespec::scene as foliage;
use superspec_model::{
    Scene,
    instances::{ImageResource, Model},
};
use superspec_types::material::{AlphaMode, LiveArgument, shader::Mapping};

fn bind_recipes(
    model: &mut Model,
    definition: &tree::TreeDefinition,
    appearance: &tree::TreeAppearance,
    assets: &foliage::AssetReader<'_>,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), String> {
    if let Some(request) = leaf_transmission_request(definition)? {
        bind_leaf_transmission(model, &appearance.leaves.id, &request, assets, cancelled).map_err(
            |error| format!("{}/appearance/leafTransmission: {error}", definition.source),
        )?;
    }
    if let Some(request) = bark_request(definition)? {
        bind_bark(model, &appearance.bark.id, &request, assets, cancelled)
            .map_err(|error| format!("{}/appearance/barkRecipe: {error}", definition.source))?;
    }

    Ok(())
}

pub fn compile(
    name: &str,
    bytes: &[u8],
    site: Option<&[u8]>,
    revision: u32,
    cancelled: &dyn Fn() -> bool,
) -> Result<Scene, String> {
    compile_with_assets(
        name,
        bytes,
        site,
        revision,
        &|path| Err(format!("Missing foliage companion {path}.")),
        cancelled,
    )
}

/// Standalone tree or grass with caller-resolved companions.
pub fn compile_with_assets(
    name: &str,
    bytes: &[u8],
    site: Option<&[u8]>,
    revision: u32,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Scene, String> {
    foliage::compile_with_materials(
        name,
        bytes,
        site,
        revision,
        assets,
        false,
        &bind_recipes,
        cancelled,
    )
}

/// Source carriers for the Gaussian lab's separate draw-record export. They
/// keep the named inputs to the fitter even when the saved asset uses it by default.
pub fn compile_gaussian_input(
    name: &str,
    bytes: &[u8],
    site: Option<&[u8]>,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Scene, String> {
    foliage::compile_with_materials(name, bytes, site, 0, assets, true, &bind_recipes, cancelled)
}

fn leaf_transmission_request(definition: &tree::TreeDefinition) -> Result<Option<Request>, String> {
    let Some(entry) = definition
        .appearance
        .as_ref()
        .and_then(|look| look.leaf_transmission.as_ref())
    else {
        return Ok(None);
    };
    recipe_request(definition, "leafTransmission", entry).map(Some)
}

fn recipe_request(
    definition: &tree::TreeDefinition,
    slot: &str,
    entry: &str,
) -> Result<Request, String> {
    let source = superspec_catalog::material_module(entry).ok_or_else(|| {
        format!(
            "{}/appearance/{slot}: Unknown MaterialSpec recipe '{entry}'.",
            definition.source
        )
    })?;
    Ok(Request {
        entry: entry.into(),
        source: source.into(),
        mapping: Mapping::Uv,
        resolution: 256,
        ..Default::default()
    })
}

fn bark_request(definition: &tree::TreeDefinition) -> Result<Option<Request>, String> {
    let Some(bark) = definition
        .appearance
        .as_ref()
        .and_then(|look| look.bark_recipe.as_ref())
    else {
        return Ok(None);
    };
    let mut request = recipe_request(definition, "barkRecipe", &bark.entry)?;
    request.parameters.clone_from(&bark.parameters);
    request.seed = bark.seed;
    request.domain = bark.tile_meters;
    Ok(Some(request))
}

fn bake_material(
    request: &Request,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Model, String> {
    Session::default()
        .build(request, 0, assets, cancelled)
        .map_err(|errors| {
            errors
                .into_iter()
                .map(|error| {
                    format!(
                        "{}:{}:{} {}",
                        error.source_name, error.line, error.column, error.message
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .map(|output| output.model)
}

fn bind_leaf_transmission(
    model: &mut Model,
    leaf: &str,
    request: &Request,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), String> {
    let mut baked = bake_material(request, assets, cancelled)?;
    let mut operation = std::mem::take(&mut baked.materials)
        .into_values()
        .flat_map(|material| material.live)
        .find(|operation| operation.id == "diffuseTransmission")
        .ok_or_else(|| format!("{} must define diffuseTransmission.", request.entry))?;
    let mut remapped = std::collections::BTreeMap::new();
    for argument in operation.arguments.values_mut() {
        let LiveArgument::Texture { texture, .. } = argument else {
            continue;
        };
        if let Some(id) = remapped.get(texture.as_str()) {
            *texture = String::clone(id);
            continue;
        }
        let image = baked
            .images
            .remove(texture.as_str())
            .ok_or_else(|| format!("{} did not bake {texture}.", request.entry))?;
        let image = swatch_tile(&baked, &image, request, false, cancelled)?;
        let id = format!(
            "treespec/leaf-transmission/{}.png",
            key("treespec-leaf-transmission-v1", &image.bytes.as_ref())
        );
        remapped.insert(std::mem::replace(texture, id.clone()), id.clone());
        model.images.entry(id).or_insert(image);
    }
    model
        .materials
        .get_mut(leaf)
        .expect("leaves were bound")
        .live
        .push(operation);
    Ok(())
}

fn bind_bark(
    model: &mut Model,
    id: &str,
    request: &Request,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<(), String> {
    let mut baked = bake_material(request, assets, cancelled)?;
    let mut surface = std::mem::take(&mut baked.materials)
        .into_values()
        .next()
        .ok_or("Bark recipe did not bake a surface.")?;
    let inline = model.materials.get(id).expect("bark was bound");
    let mut paths = BTreeMap::new();
    let mut alternatives = std::mem::take(&mut surface.lods);
    for (level, surface) in std::iter::once(&mut surface)
        .chain(alternatives.iter_mut().map(|entry| entry.material.as_mut()))
        .enumerate()
    {
        if surface.program.is_some()
            || !surface.live.is_empty()
            || !matches!(surface.alpha_mode, None | Some(AlphaMode::Opaque))
        {
            return Err("Bark recipes supply opaque, baked PBR channels.".into());
        }
        for path in [
            &mut surface.texture,
            &mut surface.normal_texture,
            &mut surface.metallic_roughness_texture,
            &mut surface.height_texture,
            &mut surface.emissive_texture,
            &mut surface.occlusion_texture,
        ]
        .into_iter()
        .flatten()
        {
            if let Some(new) = paths.get(path.as_str()) {
                *path = String::clone(new);
                continue;
            }
            let original = baked
                .images
                .get(path.as_str())
                .ok_or_else(|| format!("Bark recipe did not bake {path}."))?;
            let tile = swatch_tile(&baked, original, request, level > 0, cancelled)?;
            let new = format!(
                "treespec/bark/{}.png",
                key("treespec-bark-tile-v1", &tile.bytes.as_ref())
            );
            paths.insert(std::mem::replace(path, new.clone()), new.clone());
            model.images.entry(new).or_insert(tile);
        }
        surface.id = if level == 0 {
            id.into()
        } else {
            format!("{id}/lod{level}")
        };
        surface.outline = inline.outline;
        surface.casts_shadow = inline.casts_shadow;
        surface.double_sided = inline.double_sided;
        // Bark repeats the extracted tile; the swatch sampler clamps atlas padding.
        surface.texture_samplers.clear();
    }
    surface.lods = alternatives;
    model.materials.insert(id.into(), surface);
    Ok(())
}

/// Recover the original UV domain of a MaterialSpec swatch, free of atlas padding.
fn swatch_tile(
    baked: &Model,
    source: &ImageResource,
    request: &Request,
    cap_to_chart: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<ImageResource, String> {
    use superspec_codec::image;
    let mesh = baked
        .meshes
        .values()
        .next()
        .ok_or("The material swatch has no mesh.")?;
    let at = |x, z| {
        mesh.positions
            .iter()
            .zip(&mesh.uvs)
            .find_map(|([px, _, pz], uv)| (*px == x && *pz == z).then_some(*uv))
            .ok_or("The material swatch has no UV chart.")
    };
    let origin = at(0., 0.)?;
    let right = at(request.domain[0], 0.)?;
    let top = at(0., request.domain[1])?;
    let source = image::decode(&source.bytes)?;
    // A distant source may already be downsampled. Its usable texels span
    // the UV island, which can be smaller than the padded atlas.
    let size = if cap_to_chart {
        let span = |a: [f64; 2], b: [f64; 2]| {
            ((a[0] - b[0]) * source.width as f64).hypot((a[1] - b[1]) * source.height as f64)
        };
        (span(origin, right).max(span(origin, top)).round() as usize).clamp(1, request.resolution)
    } else {
        request.resolution
    };
    let mut raster = image::Image {
        width: size,
        height: size,
        mime: "image/png",
        rgba: Vec::with_capacity(size * size * 4),
    };
    for y in 0..size {
        if cancelled() {
            return Err("Material tile bake cancelled.".into());
        }
        let v = 1. - (y as f64 + 0.5) / size as f64;
        for x in 0..size {
            let u = (x as f64 + 0.5) / size as f64;
            let map = |axis| {
                origin[axis] + u * (right[axis] - origin[axis]) + v * (top[axis] - origin[axis])
            };
            let sx = ((map(0) * source.width as f64) as usize).min(source.width - 1);
            let sy = (((1. - map(1)) * source.height as f64) as usize).min(source.height - 1);
            let pixel = 4 * (sy * source.width + sx);
            raster
                .rgba
                .extend_from_slice(&source.rgba[pixel..pixel + 4]);
        }
    }
    Ok(ImageResource {
        mime: raster.mime,
        bytes: image::encode_small_cancellable(&raster, cancelled)?.into(),
        pixels: size * size,
    })
}

/// Catalog or confined relative assets read by the tree's declared material surfaces.
pub fn dependencies(name: &str, source: &str) -> Result<Vec<String>, String> {
    if name.ends_with(".grass.json") {
        grass::parse(name, source).map_err(|e| e.to_string())?;
        return Ok(Vec::new());
    }
    let definition = read_tree(name, source)?;
    let mut paths: BTreeSet<_> = companion_paths(&definition)
        .into_iter()
        .map(str::to_owned)
        .collect();
    for request in [
        leaf_transmission_request(&definition)?,
        bark_request(&definition)?,
    ]
    .into_iter()
    .flatten()
    {
        paths.extend(Session::default().library_assets(&request));
    }
    Ok(paths.into_iter().collect())
}

/// Compile reusable local geometry, material bindings, LOD batches and any authored collider.
pub fn tree_model(
    name: &str,
    source: &str,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Model, String> {
    foliage::tree_model_with_materials(name, source, assets, true, &bind_recipes, cancelled)
}

pub(crate) fn tree_visual_model(
    name: &str,
    source: &str,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Model, String> {
    foliage::tree_model_with_materials(name, source, assets, false, &bind_recipes, cancelled)
}
