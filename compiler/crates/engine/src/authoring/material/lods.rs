use super::session::{Built, Selection, json};
use super::{Artifact, Diagnostic, Output, Request, Session, hash};
use crate::materialspec::program::MaterialLodSource;
use crate::runtime::{dependencies::Runtime, store::Retention};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};
use superspec_codec::image;
use superspec_model::instances::ImageResource;
use superspec_model::lod::texture::{self, Role};
use superspec_types::material::{LiveArgument, Material, MaterialLod};

const MATERIAL_MIPS: Retention = Retention {
    name: "material-lod-images",
    bytes: 16 * 1024 * 1024,
    entries: 256,
};

pub(super) fn effective_levels<'a>(
    request: &'a Request,
    authored: &'a [MaterialLodSource],
) -> &'a [MaterialLodSource] {
    request
        .material_lods
        .get(&request.entry)
        .map(Vec::as_slice)
        .unwrap_or(authored)
}

pub(super) fn repeat_keeps_lod_layout(request: &Request, levels: &[MaterialLodSource]) -> bool {
    levels.iter().all(|level| {
        level
            .entry
            .as_ref()
            .is_none_or(|entry| entry == &request.entry)
            && level.parameters.is_empty()
            && level.layer_parameters.is_empty()
    })
}

// Keep the near UV chart, including its gutters. Repacking a smaller atlas
// would move triangles' UVs, which a whole-material switch cannot change.
fn lower_finish(
    source: &Material,
    images: &BTreeMap<String, ImageResource>,
    output: &mut BTreeMap<String, ImageResource>,
    edge: Option<usize>,
    runtime: &Runtime<Artifact>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Material, String> {
    let mut material = source.clone();
    let mut map = |id: &mut String, role| -> Result<(), String> {
        let resource = images
            .get(id)
            .ok_or_else(|| format!("Missing lower material image {id}."))?;
        let Some(edge) = edge else {
            output.entry(id.clone()).or_insert_with(|| resource.clone());
            return Ok(());
        };
        // Baked source image IDs are content hashes. Placement and project names
        // cannot affect a mip and would prevent reuse during incremental edits.
        let key = Sha256::digest(json(&("material-mip-v1", &*id, role as u8, edge))).into();
        if let Some(cached) = runtime.lookup(MATERIAL_MIPS, &key)? {
            if let Artifact::MaterialMip(name, image) = cached.as_ref() {
                id.clone_from(name);
                output.entry(id.clone()).or_insert_with(|| image.clone());
                return Ok(());
            }
        }
        let info = image::info(&resource.bytes)?;
        let longest = info.width.max(info.height);
        if longest > edge {
            let pixels = image::decode(&resource.bytes)?;
            let dimensions =
                [pixels.width, pixels.height].map(|n| ((n * edge + longest / 2) / longest).max(1));
            let filtered = texture::resample(&pixels, dimensions, role, cancelled)?;
            let bytes = image::encode_cancellable(&filtered, cancelled)?;
            *id = format!("studio/image/{}", hash(&bytes));
            output.entry(id.clone()).or_insert_with(|| ImageResource {
                mime: "image/png",
                pixels: filtered.width * filtered.height,
                bytes: bytes.into(),
            });
        } else {
            output.entry(id.clone()).or_insert_with(|| resource.clone());
        }
        let image = &output[id.as_str()];
        runtime.retain(
            MATERIAL_MIPS,
            key,
            Artifact::MaterialMip(id.clone(), image.clone()),
            image.bytes.len() + id.len() + 128,
            false,
        )?;
        Ok(())
    };
    for (slot, role) in [
        (&mut material.texture, Role::Pigment),
        (&mut material.emissive_texture, Role::Pigment),
        (&mut material.normal_texture, Role::Normal),
        (&mut material.metallic_roughness_texture, Role::Data),
        (&mut material.height_texture, Role::Data),
        (&mut material.occlusion_texture, Role::Data),
    ] {
        if let Some(id) = slot {
            map(id, role)?;
        }
    }
    for operation in &mut material.live {
        for arg in operation.arguments.values_mut() {
            if let LiveArgument::Texture { texture, .. } = arg {
                map(texture, Role::Data)?;
            }
        }
    }
    if let Some(bindings) = material
        .published_wgsl()
        .and_then(|program| program.images.as_ref())
    {
        for id in bindings.values() {
            let resource = images
                .get(id)
                .ok_or_else(|| format!("Missing lower material source image {id}."))?;
            output.entry(id.clone()).or_insert_with(|| resource.clone());
        }
    }
    material.id.clear();
    material.id = format!("studio/material/{}", hash(&json(&material)));
    Ok(material)
}

fn append_level(levels: &mut Vec<MaterialLod>, mut material: Material, source: &MaterialLodSource) {
    // Small receivers can already fit several caps. Keep their authored level indices
    // distinct while allowing the renderer to share the identical image resources.
    if levels.iter().any(|level| level.material.id == material.id) {
        material.id.push_str(&format!("/lod{}", levels.len() + 1));
    }
    levels.push(MaterialLod {
        screen_coverage: source.screen_coverage,
        distance: source.distance,
        material: Box::new(material),
    });
}

impl Session {
    pub(super) fn attach_material_lods(
        &mut self,
        output: &mut Output,
        request: &Request,
        levels: &[MaterialLodSource],
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
        partition_receivers: bool,
    ) -> Result<(), Vec<Diagnostic>> {
        // Inspection passes display an intermediate channel; only final materials own variants.
        if levels.is_empty() || request.inspection.is_some() {
            return Ok(());
        }
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        if levels.len() > superspec_types::limits::MAX_ASSET_LOD_ALTERNATIVES {
            return Err(fail(
                "Material LOD declaration exceeds eight alternatives (LOD1 through LOD8).".into(),
            ));
        }
        superspec_types::material::validate_lod_thresholds(
            levels.iter().map(|l| (l.screen_coverage, l.distance)),
        )
        .map_err(|message| fail(message.into()))?;
        for level in levels {
            if let Some(resolution) = level.resolution {
                let max = superspec_codec::ktx2::MAX_EDGE;
                if !(16..=max).contains(&resolution) {
                    return Err(fail(format!(
                        "Material LOD resolution {resolution} must be between 16 and {max}."
                    )));
                }
            }
        }
        // A resolution-only rendition uses exactly the near bake, UVs and receiver frame.
        // Filter each distinct finish once, including finishes used by instance batches.
        if repeat_keeps_lod_layout(request, levels) {
            let mut images = BTreeMap::new();
            let mut replacements = BTreeMap::new();
            let mut materials = BTreeMap::new();
            for (id, near) in &output.model.materials {
                let mut material = near.clone();
                for level in levels {
                    let lower = lower_finish(
                        near,
                        &output.model.images,
                        &mut images,
                        level.resolution,
                        &self.runtime,
                        cancelled,
                    )
                    .map_err(&fail)?;
                    append_level(&mut material.lods, lower, level);
                }
                material.id.clear();
                material.id = format!("studio/material/{}", hash(&json(&material)));
                material.validate().map_err(&fail)?;
                replacements.insert(id.clone(), material.id.clone());
                materials.insert(material.id.clone(), material);
            }
            for binding in output
                .model
                .instances
                .iter_mut()
                .map(|item| &mut item.material)
                .chain(
                    output
                        .model
                        .batches
                        .iter_mut()
                        .map(|batch| &mut batch.material),
                )
                .flatten()
            {
                if let Some(id) = replacements.get(binding) {
                    binding.clone_from(id);
                }
            }
            output.model.materials = materials;
            output.model.images.extend(images);
            return Ok(());
        }
        let mut variants = BTreeMap::<String, Vec<MaterialLod>>::new();
        for level in levels {
            let mut alternative = request.clone();
            alternative.material_lods.clear();
            let mut replaces_entry = false;
            if let Some(name) = &level.entry {
                // Project records may already use a project-root module key.
                let entry = if request.modules.contains_key(name) {
                    name.clone()
                } else {
                    superspec_catalog::resolve_import(&request.entry, name)
                };
                if entry != request.entry {
                    replaces_entry = true;
                    alternative.source = superspec_catalog::item_material_source(
                        &entry,
                        &request.entry,
                        &mut alternative.modules,
                    )
                    .ok_or_else(|| {
                        fail(format!(
                            "Missing material LOD module {name} for {}.",
                            request.entry
                        ))
                    })?;
                    alternative.entry = entry;
                    alternative.parameters.clear();
                    // A construction seam belongs to the receiver, including alternate paints.
                    alternative
                        .layers
                        .retain(|layer| layer.entry == super::super::surface_seams::ENTRY);
                }
            }
            alternative.parameters.extend(level.parameters.clone());
            let mut overrides_layer = false;
            for layer in &mut alternative.layers {
                if let Some(parameters) = level.layer_parameters.get(&layer.entry) {
                    overrides_layer |= !parameters.is_empty();
                    layer.parameters.extend(parameters.clone());
                }
            }
            if !level.layer_parameters.is_empty()
                && !overrides_layer
                && !replaces_entry
                && level.parameters.is_empty()
                && level.resolution.is_none()
            {
                // Other slots using this entry can have different layers.
                continue;
            }
            let Built::Output(lower, _) = self.material_with(
                &alternative,
                revision,
                assets,
                cancelled,
                Selection::Maps {
                    partition_receivers,
                    repeat: repeat_keeps_lod_layout(request, levels),
                },
            )?
            else {
                unreachable!("no share was requested")
            };
            let receivers: BTreeMap<_, _> = lower
                .model
                .instances
                .iter()
                .map(|item| (item.id.as_str(), item))
                .collect();
            for near in &output.model.instances {
                if near.material.is_none() {
                    continue;
                }
                let far = receivers
                    .get(near.id.as_str())
                    .ok_or_else(|| fail(format!("Missing material LOD receiver {}.", near.id)))?;
                if output.model.meshes.get(&near.mesh) != lower.model.meshes.get(&far.mesh)
                    || near.transform != far.transform
                {
                    return Err(fail(format!(
                        "Material LOD {} changes receiver {} geometry or UV layout.",
                        alternative.entry, near.id
                    )));
                }
                if let Some(receiver) = lower.model.material_receivers.get(&far.id) {
                    let frame = output
                        .model
                        .material_receivers
                        .entry(near.id.clone())
                        .or_insert_with(|| receiver.clone());
                    if frame.frame != receiver.frame {
                        return Err(fail(format!(
                            "Material LOD {} changes receiver {} coordinate frame.",
                            alternative.entry, near.id
                        )));
                    }
                    if frame.authored_uvs.is_none() && receiver.authored_uvs.is_some() {
                        *frame = receiver.clone();
                    }
                }
                let mat = far
                    .material
                    .as_ref()
                    .and_then(|id| lower.model.materials.get(id))
                    .ok_or_else(|| fail(format!("Missing lower material for {}.", near.id)))?;
                let material = lower_finish(
                    mat,
                    &lower.model.images,
                    &mut output.model.images,
                    level.resolution,
                    &self.runtime,
                    cancelled,
                )
                .map_err(&fail)?;
                append_level(
                    variants.entry(near.id.clone()).or_default(),
                    material,
                    level,
                );
            }
        }
        for receiver in &mut output.model.instances {
            let Some(alternatives) = variants.remove(&receiver.id) else {
                continue;
            };
            let mut material = output.model.materials[receiver.material.as_ref().unwrap()].clone();
            material.id.clear();
            material.lods = alternatives;
            material.id = format!("studio/material/{}", hash(&json(&material)));
            material.validate().map_err(fail)?;
            receiver.material = Some(material.id.clone());
            output
                .model
                .materials
                .entry(material.id.clone())
                .or_insert(material);
        }
        let used: std::collections::BTreeSet<_> = output
            .model
            .instances
            .iter()
            .filter_map(|item| item.material.as_ref())
            .chain(
                output
                    .model
                    .batches
                    .iter()
                    .filter_map(|batch| batch.material.as_ref()),
            )
            .collect();
        output.model.materials.retain(|id, _| used.contains(id));
        Ok(())
    }
}
