use super::receiver::{PartReceivers, record_part_receiver, shared_part_edges};
use super::{Artifact, Diagnostic, Output, Receiver, Request, Session};
use crate::{
    geometry_recipes::definition::{
        self, Collision, CollisionIntent, CollisionShape, ItemDiagnostic,
    },
    materialspec::program::{Inputs, MaterialRequest, OutputSet, RecipeKind, Sample},
    runtime::dependencies::{Node, Plan},
};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_geometry::{Matrix, math::unit};
use superspec_model::instances::{IDENTITY, ImageResource, Instance, LocalMesh, Model};
use superspec_types::lod::{GeometryLodGroup, GeometryLodLevel};
use superspec_types::{
    diagnostic::SourceLocation,
    material::{AlphaMode, Material},
};

impl super::Profile {
    pub(super) fn item_controls<'a>(
        self,
        definition: &definition::GeometryDefinition,
        controls: &'a definition::Values,
    ) -> std::borrow::Cow<'a, definition::Values> {
        if self == Self::Ultra {
            std::borrow::Cow::Owned(definition.capture_parameters(controls))
        } else {
            std::borrow::Cow::Borrowed(controls)
        }
    }
}

fn render_level(model: &Model, distance: f64) -> GeometryLodLevel {
    GeometryLodLevel {
        reduced_batches: None,
        distance,
        meshes: model
            .instances
            .iter()
            .filter(|instance| instance.visible)
            .map(|instance| instance.id.clone())
            .collect(),
        batches: model
            .batches
            .iter()
            .filter(|batch| batch.visible)
            .map(|batch| batch.id.clone())
            .collect(),
        screen_coverage: None,
    }
}

/// Local render alternatives own their mesh identities; shared material/image IDs
/// retain their meaning and may merge only when their values agree exactly.
fn append_render_level(
    base: &mut Model,
    mut alternate: Model,
    prefix: &str,
    distance: f64,
) -> Result<GeometryLodLevel, String> {
    for (id, material) in &alternate.materials {
        if base
            .materials
            .get(id)
            .is_some_and(|original| original != material)
        {
            return Err(format!("Render alternative changes shared material {id}."));
        }
    }
    for (id, image) in &alternate.images {
        if base.images.get(id).is_some_and(|original| {
            original.mime != image.mime
                || original.bytes != image.bytes
                || original.pixels != image.pixels
        }) {
            return Err(format!("Render alternative changes shared image {id}."));
        }
    }
    let renamed = |id: &str| format!("{prefix}{id}");
    alternate.meshes = alternate
        .meshes
        .into_iter()
        .map(|(id, mesh)| (renamed(&id), mesh))
        .collect();
    alternate.mesh_artifacts = alternate
        .mesh_artifacts
        .into_iter()
        .map(|(id, key)| (renamed(&id), key))
        .collect();
    for instance in &mut alternate.instances {
        instance.id = renamed(&instance.id);
        instance.mesh = renamed(&instance.mesh);
        instance.collidable = false;
    }
    alternate.material_receivers = alternate
        .material_receivers
        .into_iter()
        .map(|(id, receiver)| (renamed(&id), receiver))
        .collect();
    for batch in &mut alternate.batches {
        batch.id = renamed(&batch.id);
        batch.mesh = renamed(&batch.mesh);
        batch.template = batch.template.as_ref().map(|id| renamed(id));
        batch.collision = superspec_model::batches::Collision::None;
    }
    alternate.decals = alternate
        .decals
        .into_iter()
        .map(|id| renamed(&id))
        .collect();
    let existing_instances: BTreeSet<_> = base
        .instances
        .iter()
        .map(|instance| instance.id.as_str())
        .collect();
    let existing_batches: BTreeSet<_> =
        base.batches.iter().map(|batch| batch.id.as_str()).collect();
    if alternate
        .meshes
        .keys()
        .any(|id| base.meshes.contains_key(id))
        || alternate
            .instances
            .iter()
            .any(|instance| existing_instances.contains(instance.id.as_str()))
        || alternate
            .batches
            .iter()
            .any(|batch| existing_batches.contains(batch.id.as_str()))
    {
        return Err(format!(
            "Render alternative identity prefix {prefix} conflicts with existing geometry."
        ));
    }
    let level = render_level(&alternate, distance);
    base.meshes.extend(alternate.meshes);
    base.mesh_artifacts.extend(alternate.mesh_artifacts);
    base.instances.extend(alternate.instances);
    base.material_receivers.extend(alternate.material_receivers);
    base.batches.extend(alternate.batches);
    base.materials.extend(alternate.materials);
    base.images.extend(alternate.images);
    base.decals.extend(alternate.decals);
    Ok(level)
}

impl From<ItemDiagnostic> for Diagnostic {
    fn from(value: ItemDiagnostic) -> Self {
        Self {
            code: value.code,
            source_name: value.source,
            line: value.line.unwrap_or(1),
            column: value.column.unwrap_or(1),
            offset: value.offset.unwrap_or(0),
            end: value.end,
            message: format!("{} {}", value.pointer, value.message),
        }
    }
}
fn location() -> SourceLocation {
    SourceLocation {
        line: 1,
        column: 1,
        offset: 0,
        end: None,
    }
}

fn catalog_entry(material: &crate::materialspec::program::MaterialRequest) -> Option<&str> {
    material
        .entry
        .starts_with("builtin:")
        .then_some(material.entry.as_str())
}

impl Session {
    /// Sample uniform opacity without building a receiver atlas or loading image fields.
    fn draft_slot_alpha(
        &mut self,
        request: &Request,
        slot: &MaterialRequest,
    ) -> Option<(f64, bool)> {
        let text = request
            .modules
            .get(&slot.entry)
            .map(String::as_str)
            .or_else(|| superspec_catalog::material_module(&slot.entry))?;
        if !superspec_catalog::read_material_metadata(&slot.entry, text)
            .ok()??
            .draft_blend
        {
            return None;
        }
        let source = request.select_material(&slot.entry)?;
        let program = self.program(&source).ok()?;
        let metadata = program.metadata();
        if metadata.alpha_cutoff.is_some() || !metadata.outputs.iter().any(|name| name == "opacity")
        {
            return None;
        }
        let inputs = Inputs {
            parameters: slot.parameters.clone(),
            seed: slot.seed,
            ..Default::default()
        };
        let fields = program.select_fields(&[]).ok()?;
        let opacity = program
            .evaluator_with_budget(&inputs, 100_000)
            .ok()?
            .evaluate_outputs(&Sample::default(), OutputSet::OPACITY, &fields, &mut [])
            .ok()?
            .opacity;
        (opacity > 0.0 && opacity < 1.0).then_some((opacity, metadata.double_sided))
    }

    /// A surface-independent opaque PBR finish needs neither a receiver atlas nor a normal map.
    fn uniform_item_finish(
        &mut self,
        request: &Request,
        slot: &MaterialRequest,
    ) -> Option<Material> {
        if request.inspection.is_some() || !request.material_lods.is_empty() {
            return None;
        }
        let program = self.program(request).ok()?;
        let metadata = program.metadata();
        if metadata.kind != RecipeKind::Material
            || metadata.shading != Default::default()
            || metadata.delivery.is_some()
            || metadata.alpha_cutoff.is_some()
            || !metadata.lods.is_empty()
            || !metadata.live.is_empty()
            || metadata
                .outputs
                .iter()
                .any(|name| !matches!(name.as_str(), "base_color" | "roughness" | "metalness"))
        {
            return None;
        }
        if program.dependency_table().outputs.values().any(|inputs| {
            !inputs.sample.is_empty()
                || !inputs.images.is_empty()
                || !inputs.externals.is_empty()
                || inputs.edges
                || inputs.features
        }) {
            return None;
        }
        let inputs = Inputs {
            parameters: slot.parameters.clone(),
            seed: slot.seed,
            ..Default::default()
        };
        let result = program
            .evaluator_with_budget(&inputs, 100_000)
            .ok()?
            .evaluate_channels(&Sample::default(), None)
            .ok()?;
        let mut finish = Material {
            color: "#ffffff".into(),
            base_color_factor: Some(result.base_color),
            roughness: result.roughness,
            metalness: result.metalness,
            double_sided: Some(metadata.double_sided),
            ..Default::default()
        };
        finish.validate().ok()?;
        finish.id = format!(
            "$item/uniform/{:x}",
            Sha256::digest(serde_json::to_vec(&finish).ok()?)
        );
        Some(finish)
    }

    pub(super) fn item_environment<'a>(
        &self,
        assets: &'a superspec_types::asset::Reader<'a>,
    ) -> definition::Environment<'a> {
        let mut environment = definition::Environment::new(assets);
        environment.natives = self.natives.clone();
        environment
    }

    /// Bind the catalog's material and all its texture companions to the item model.
    fn bind_catalog_slot(
        &self,
        catalog: &str,
        material_id: &str,
        model: &mut Model,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    ) -> Result<(), String> {
        if model.materials.contains_key(material_id) {
            return Ok(());
        }
        let mut material = superspec_catalog::material(catalog)
            .ok_or_else(|| format!("Unknown shipped material {catalog}."))?;
        for texture in material.companions() {
            if model.images.contains_key(texture) {
                continue;
            }
            let bytes = assets(texture).map_err(|error| format!("{texture}: {error}"))?;
            let decoded = self.validate_image(&bytes)?;
            model.images.insert(
                texture.to_owned(),
                ImageResource {
                    mime: decoded.mime,
                    bytes,
                    pixels: decoded.width * decoded.height,
                },
            );
        }
        material.id = material_id.to_owned();
        model.materials.insert(material.id.clone(), material);
        Ok(())
    }

    /// Publish embedded textures under content IDs in both single-item and project scenes.
    fn import_resources(
        &self,
        generated: &definition::GeneratedItem,
        model: &mut Model,
        select: impl Fn(&str, &definition::ImportedMaterial) -> bool,
    ) -> Result<BTreeMap<String, String>, String> {
        let mut image_ids = BTreeMap::new();
        let mut material_ids = BTreeMap::new();
        for image in &generated.geometry.images {
            let decoded = self.validate_image(&image.bytes)?;
            let id = format!("studio/import/image/{:x}", Sha256::digest(&image.bytes));
            image_ids.insert(image.id.clone(), id.clone());
            model.images.insert(
                id,
                ImageResource {
                    mime: decoded.mime,
                    bytes: image.bytes.clone(),
                    pixels: decoded.width * decoded.height,
                },
            );
        }
        for (id, material) in &generated.geometry.imported_materials {
            if !select(id, material)
                || !generated
                    .geometry
                    .nodes
                    .iter()
                    .flat_map(|node| &node.meshes)
                    .any(|index| generated.geometry.meshes[*index].material_slot == *id)
            {
                continue;
            }
            material.ensure_scene_compatible()?;
            let mut material = material.material();
            for image in [
                &mut material.texture,
                &mut material.normal_texture,
                &mut material.metallic_roughness_texture,
                &mut material.height_texture,
                &mut material.emissive_texture,
                &mut material.occlusion_texture,
            ] {
                if let Some(name) = image {
                    *name = image_ids
                        .get(name)
                        .ok_or_else(|| {
                            format!("Imported material references unknown image {name}.")
                        })?
                        .clone();
                }
            }
            material.id.clear();
            material.id = format!(
                "studio/import/material/{:x}",
                Sha256::digest(serde_json::to_vec(&material).unwrap())
            );
            material_ids.insert(id.clone(), material.id.clone());
            model.materials.insert(material.id.clone(), material);
        }
        Ok(material_ids)
    }

    /// Bind the same render-only marking sheets in individual items and composed projects.
    fn bind_item_decals(
        &self,
        model: &mut Model,
        item: &definition::GeneratedItem,
        definition: &definition::GeometryDefinition,
        placement: Matrix,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    ) -> Result<(), String> {
        let mut materials_by_image = BTreeMap::new();
        for decal in &item.decals {
            let sampler = decal.sampler.unwrap_or_default().overrides();
            let binding = (&decal.image, sampler);
            let material_id = if let Some(id) = materials_by_image.get(&binding) {
                id
            } else {
                let bytes = assets(&decal.image).map_err(|error| {
                    format!("Decal {} image {}: {error}", decal.id, decal.image)
                })?;
                let digest = Sha256::digest(&bytes);
                let image_id = format!("studio/decal/image/{digest:x}");
                let mut material_id = format!("studio/decal/material/{digest:x}");
                let mut texture_samplers = BTreeMap::new();
                if sampler != Default::default() {
                    use superspec_types::material::sampler::TextureSlot;
                    let signature = Sha256::digest(serde_json::to_vec(&sampler).unwrap());
                    material_id.push_str(&format!("/{signature:x}"));
                    texture_samplers.insert(TextureSlot::BaseColor, sampler);
                }
                if let std::collections::btree_map::Entry::Vacant(image) =
                    model.images.entry(image_id.clone())
                {
                    let decoded = self.validate_image(&bytes).map_err(|error| {
                        format!("Decal {} image {}: {error}", decal.id, decal.image)
                    })?;
                    image.insert(ImageResource {
                        mime: decoded.mime,
                        bytes,
                        pixels: decoded.width * decoded.height,
                    });
                }
                model
                    .materials
                    .entry(material_id.clone())
                    .or_insert_with(|| Material {
                        id: material_id.clone(),
                        color: "#ffffff".into(),
                        roughness: 0.9,
                        texture: Some(image_id),
                        texture_samplers,
                        opacity: Some(1.),
                        alpha_mode: Some(AlphaMode::Blend),
                        double_sided: Some(false),
                        ..Default::default()
                    });
                materials_by_image.entry(binding).or_insert(material_id)
            };
            let id = format!("decal/{}", decal.id);
            model.meshes.insert(
                id.clone(),
                Arc::new(LocalMesh {
                    vertex_attributes: Default::default(),
                    positions: decal.positions.clone(),
                    normals: decal.normals.clone(),
                    uvs: decal.uvs.clone(),
                    colors: vec![[1.; 3]; decal.positions.len()],
                    indices: decal.indices.clone(),
                    tangents: vec![],
                }),
            );
            model.instances.push(Instance {
                baked_lighting: definition.baked_lighting,
                dedicated_lightmap: None,
                id: id.clone(),
                object_id: item.id.clone(),
                mesh: id.clone(),
                material: Some(material_id.clone()),
                transform: placement.columns(),
                source: location(),
                visible: true,
                collidable: false,
            });
            model.decals.insert(id);
        }
        Ok(())
    }

    /// Names the kept output that would answer an unchanged Draft request, for
    /// [`ItemMemo::placed`](super::item_memo::ItemMemo::placed), without copying it out.
    pub(crate) fn kept_item(
        &self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    ) -> Option<u64> {
        let open = || {
            self.item_memo
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
        };
        let key = open().key(request)?;
        let reads = open().reads(&key)?;
        self.begin_authoring(revision, &request.entry).ok()?;
        for name in &reads {
            if open().unchecked(name) {
                let now = assets(name).ok();
                open().observe(name, now);
            }
        }
        open().touch(&key)
    }

    /// Answers an unchanged Draft request of a world build from its earlier output.
    pub(super) fn item(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Output, Vec<Diagnostic>> {
        let memo = self.item_memo.clone();
        let open = || {
            memo.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
        };
        let Some(key) = open().key(request) else {
            return self.build_item(request, revision, assets, cancelled);
        };
        // Assets are read with the memo released: an enclosing request records the same reads.
        let observe = |names: &mut dyn Iterator<Item = &String>| {
            for name in names {
                if open().unchecked(name) {
                    let now = assets(name).ok();
                    open().observe(name, now);
                }
            }
        };
        let kept = open().reads(&key);
        if let Some(reads) = kept {
            observe(&mut reads.iter());
            let found = open().find(&key);
            if let Some(output) = found {
                return Ok(output);
            }
        }
        open().start_reading();
        let recorded = |path: &str| {
            open().read(path);
            assets(path)
        };
        let result = self.build_item(request, revision, &recorded, cancelled);
        let reads = open().finish_reading();
        if let Ok(output) = &result {
            observe(&mut reads.iter());
            open().keep(key.clone(), reads, output);
            // The kept output shares its meshes with the other placements of the item.
            let kept = open().find(&key);
            if let Some(kept) = kept {
                return Ok(kept);
            }
        }
        result
    }

    fn build_item(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Output, Vec<Diagnostic>> {
        let source = if request.kind == "import-glb" {
            definition::imported_model_source(&request.entry)
        } else {
            request.source.clone()
        };
        let item_failure = |mut error: ItemDiagnostic| {
            if error.source == request.entry {
                definition::locate_diagnostic(&source, &mut error);
            }
            vec![Diagnostic::from(error)]
        };
        let definition = definition::parse(&request.entry, &source).map_err(&item_failure)?;
        let placement_controls = if let Some(placement) = &request.item_placement_id {
            let mut controls = request.parameters.clone();
            definition.spawn_parameters(placement, &mut controls);
            Cow::Owned(controls)
        } else {
            Cow::Borrowed(&request.parameters)
        };
        let sources = |path: &str| super::item_asset(path, &request.modules, assets);
        let mut environment = self.item_environment(&sources);
        let prepared = definition::prepare_in(
            &definition,
            &request
                .profile
                .item_controls(&definition, &placement_controls),
            &mut environment,
            cancelled,
        )
        .map_err(&item_failure)?;
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        let plan = Plan::new(
            vec![Node {
                id: "geometry-draft".into(),
                implementation: "itemspec-geometry-v1".into(),
                inputs: prepared.geometry_key.as_bytes().into(),
                dependencies: vec![],
                source: None,
            }],
            vec!["geometry-draft".into()],
        )
        .map_err(|e| fail(e.to_string()))?;
        let mut item_error = None;
        let result = self
            .runtime
            .run(
                self.build_epoch(),
                &plan,
                cancelled,
                |_, _, stopped| match prepared.build(stopped) {
                    Ok(item) => {
                        let bytes = item.retained_bytes();
                        Ok((Artifact::Item(Arc::new(item)), bytes))
                    }
                    Err(error) => {
                        let message = error.to_string();
                        item_error = item_failure(error).pop();
                        Err(message)
                    }
                },
            )
            .map_err(|e| {
                item_error
                    .clone()
                    .map(|e| vec![e])
                    .unwrap_or_else(|| fail(e))
            })?;
        let Artifact::Item(cached) = result["geometry-draft"].as_ref() else {
            unreachable!()
        };
        let generated = prepared
            .reuse(cached)
            .and_then(|item| item.with_material_overrides(&request.slot_overrides))
            .map_err(&item_failure)?;
        let placement = Matrix(
            request
                .placement_transform
                .unwrap_or_else(definition::identity),
        )
        .checked()
        .and_then(|matrix| matrix.inverse().map(|_| matrix))
        .map_err(&fail)?;
        let mut model = Model {
            id: format!("studio/item/{}", generated.id),
            name: generated.id.clone(),
            ..Default::default()
        };
        let mut material_ids = self
            .import_resources(&generated, &mut model, |id, _| {
                !generated.materials.contains_key(id)
            })
            .map_err(&fail)?;
        let imported = definition.standalone_glb().is_some();
        let selected_meshes: std::collections::BTreeSet<_> = generated
            .geometry
            .nodes
            .iter()
            .flat_map(|node| node.meshes.iter().copied())
            .collect();
        for (index, mesh) in generated.geometry.meshes.iter().enumerate() {
            if !selected_meshes.contains(&index) {
                continue;
            }
            if mesh.colors.iter().any(|rgba| rgba[3] != 1.) {
                return Err(fail(
                    "Per-vertex alpha is not supported by the scene delivery adapter.".into(),
                ));
            }
            let uvs = if mesh.uvs.is_empty() {
                vec![[0., 0.]; mesh.positions.len()]
            } else if imported {
                mesh.uvs.iter().map(|uv| [uv[0], 1. - uv[1]]).collect()
            } else {
                mesh.uvs.clone()
            };
            let tangents = if imported
                && (!mesh.tangents.is_empty()
                    || model
                        .materials
                        .get(
                            material_ids
                                .get(&mesh.material_slot)
                                .unwrap_or(&mesh.material_slot),
                        )
                        .is_some_and(|material| material.normal_texture.is_some()))
            {
                definition::delivery_tangents(mesh).map_err(&fail)?
            } else {
                mesh.tangents.clone()
            };
            let local = LocalMesh {
                vertex_attributes: mesh.vertex_attributes.clone(),
                positions: mesh.positions.clone(),
                normals: mesh.normals.clone(),
                uvs,
                colors: if mesh.colors.is_empty() {
                    vec![[1.; 3]; mesh.positions.len()]
                } else {
                    mesh.colors.iter().map(|c| [c[0], c[1], c[2]]).collect()
                },
                indices: mesh.indices.clone(),
                tangents,
            };
            model.mesh_artifacts.insert(
                mesh.id.clone(),
                format!(
                    "itemspec-delivery-v1/{}/{}/tangents-{}",
                    generated.geometry_key,
                    mesh.id,
                    !local.tangents.is_empty()
                ),
            );
            model.meshes.insert(mesh.id.clone(), Arc::new(local));
            if let Some(catalog) = generated
                .materials
                .get(&mesh.material_slot)
                .and_then(catalog_entry)
            {
                self.bind_catalog_slot(catalog, catalog, &mut model, assets)
                    .map_err(&fail)?;
                material_ids.insert(mesh.material_slot.clone(), catalog.to_owned());
            } else if !material_ids.contains_key(&mesh.material_slot) {
                let alpha = (request.kind == "geometry-draft")
                    .then(|| generated.materials.get(&mesh.material_slot))
                    .flatten()
                    .and_then(|slot| self.draft_slot_alpha(request, slot));
                // AML IDs cannot start with '$'. Share the fallback across equal appearances.
                let id = if request.placement_transform.is_some() {
                    match alpha {
                        Some((opacity, sided)) => format!(
                            "$studio/item/fallback/{:016x}/{}",
                            opacity.to_bits(),
                            u8::from(sided)
                        ),
                        None => "$studio/item/fallback".to_owned(),
                    }
                } else {
                    mesh.material_slot.clone()
                };
                material_ids.insert(mesh.material_slot.clone(), id.clone());
                let mut material = Material {
                    id: id.clone(),
                    ..Default::default()
                };
                if let Some((opacity, sided)) = alpha {
                    material.opacity = Some(opacity);
                    material.alpha_mode = Some(AlphaMode::Blend);
                    material.double_sided = Some(sided);
                }
                model.materials.insert(id, material);
            }
        }
        let transforms = generated.geometry.world_transforms().map_err(&fail)?;
        let mut receiver_transforms = BTreeMap::new();
        let mut mesh_slots = BTreeMap::new();
        // Keep the first part/anchor in definition order, as in geometry recipe lookup.
        let parts_by_node: BTreeMap<_, _> = generated
            .geometry
            .parts
            .iter()
            .rev()
            .map(|p| (p.node, p))
            .collect();
        let anchors_by_part: BTreeMap<_, _> = generated
            .geometry
            .anchors
            .iter()
            .rev()
            .map(|a| (a.part.as_str(), a))
            .collect();
        let mut anchors = request.anchors.clone();
        let mut features = request.features.clone();
        let mut face_groups = PartReceivers::new();
        let world = placement.columns();
        let item_features = features_by_part(&generated.geometry.features, &world);
        let reaching: Vec<_> = generated
            .geometry
            .features
            .iter()
            .filter(|feature| !feature.reach.is_part())
            .map(|feature| Reaching::new(feature, &world))
            .collect();
        for (index, (node, transform)) in
            generated.geometry.nodes.iter().zip(&transforms).enumerate()
        {
            let part = parts_by_node
                .get(&index)
                .map_or("item", |part| part.id.as_str());
            let anchor = anchors_by_part.get(part).map(|anchor| super::Anchor {
                origin: placement.point(anchor.origin),
                u: placement.direction(anchor.u),
                v: placement.direction(anchor.v),
            });
            for &index in &node.meshes {
                let mesh = &generated.geometry.meshes[index];
                let id = format!("{}/{}", node.id, mesh.id);
                record_part_receiver(
                    &mut face_groups,
                    &node.id,
                    mesh.crease_owner.as_deref(),
                    &id,
                );
                let transform = placement.then(*transform).columns();
                if let Some(own) = item_features.get(part) {
                    features
                        .entry(id.clone())
                        .or_default()
                        .extend_from_slice(own);
                }
                if !reaching.is_empty() {
                    let (near, _) =
                        reached(&reaching, Some(part), &transformed_bounds(mesh, &transform));
                    features.entry(id.clone()).or_default().extend(near);
                }
                if let Some(anchor) = anchor {
                    anchors.entry(id.clone()).or_insert(anchor);
                }
                receiver_transforms.insert(id.clone(), transform);
                mesh_slots.insert(id.clone(), mesh.material_slot.clone());
                model.instances.push(Instance {
                    baked_lighting: definition.baked_lighting,
                    dedicated_lightmap: None,
                    id,
                    object_id: generated.id.clone(),
                    mesh: mesh.id.clone(),
                    material: Some(material_ids[&mesh.material_slot].clone()),
                    transform,
                    source: location(),
                    visible: true,
                    collidable: matches!(
                        generated.collision,
                        Collision::Intent(CollisionIntent::Mesh)
                    ),
                });
            }
        }
        collision(&mut model, &generated, placement).map_err(&fail)?;
        self.bind_item_decals(&mut model, &generated, &definition, placement, assets)
            .map_err(&fail)?;
        let mut seams =
            super::surface_seams::placed(&generated.surface_seams, placement).map_err(&fail)?;
        // Shape drafts keep imported and catalog finishes. Procedural receiver maps
        // are evaluated by the full build, which reuses this exact geometry node.
        if request.kind != "geometry-draft"
            && (!generated.materials.is_empty() || !seams.is_empty())
        {
            let scene = model.scene(revision as u32).map_err(&fail)?;
            let part_edges = shared_part_edges(&scene, &face_groups);
            let mut finishes = generated.materials.clone();
            let mut source_request = request.clone();
            let mut plain_flags = BTreeMap::new();
            for (mesh, overlays) in &seams {
                let Some(slot) = mesh_slots.get(mesh) else {
                    continue;
                };
                if finishes
                    .get(slot)
                    .is_some_and(|finish| catalog_entry(finish).is_none())
                {
                    continue;
                }
                let material = model
                    .materials
                    .get(&material_ids[slot])
                    .cloned()
                    .unwrap_or_default();
                let id = format!(
                    "{}-{:x}.material.ts",
                    super::surface_seams::BASE_ENTRY.trim_end_matches(".material.ts"),
                    Sha256::digest(serde_json::to_vec(&material).unwrap())
                );
                let text = super::surface_seams::plain_base(&material)
                    .map_err(|message| super::surface_seams::diagnostic(&overlays[0], message))?;
                finishes.insert(
                    slot.clone(),
                    crate::materialspec::program::MaterialRequest {
                        entry: id.clone(),
                        mapping: Some(super::Mapping::Metric),
                        ..Default::default()
                    },
                );
                source_request.modules.insert(id, text);
                plain_flags.insert(slot.clone(), material);
            }
            for (slot, material) in &finishes {
                if catalog_entry(material).is_some() {
                    continue;
                }
                let mut surface_seams = BTreeMap::new();
                let (seamed, mut unseamed): (Vec<_>, Vec<_>) = scene
                    .manifest
                    .meshes
                    .iter()
                    .filter(|mesh| mesh.visible && mesh_slots.get(&mesh.id) == Some(slot))
                    .map(|mesh| {
                        let receiver = Receiver::from_mesh(
                            &scene,
                            mesh,
                            receiver_transforms.get(&mesh.id).copied(),
                        );
                        if let Some(overlays) =
                            super::surface_seams::for_receiver(&seams, &scene, mesh, &receiver)
                        {
                            surface_seams.insert(receiver.id.clone(), overlays);
                        }
                        receiver
                    })
                    .partition(|receiver| seams.contains_key(&receiver.id));
                // Imported scenes may omit every primitive using this finish. An empty
                // material request would generate a standalone Studio swatch instead.
                if seamed.is_empty() && unseamed.is_empty() {
                    continue;
                }
                let selected =
                    source_request
                        .select_material(&material.entry)
                        .ok_or_else(|| {
                            fail(format!(
                                "Material module {} was not supplied.",
                                material.entry
                            ))
                        })?;
                let density_default = (selected.texel_density.is_none()
                    || selected.fit_texel_density)
                    .then(|| generated.densities.get(slot).copied())
                    .flatten();
                let mut base_layers = selected.layers.clone();
                base_layers.extend(
                    generated
                        .layers
                        .get(slot)
                        .into_iter()
                        .flatten()
                        .map(super::Layer::from),
                );
                let flags = plain_flags.get(slot);
                if !unseamed.is_empty()
                    && flags.is_none()
                    && base_layers.is_empty()
                    && let Some(finish) = self.uniform_item_finish(&selected, material)
                {
                    let receivers: BTreeSet<_> =
                        unseamed.drain(..).map(|receiver| receiver.id).collect();
                    for instance in &mut model.instances {
                        if receivers.contains(&instance.id) {
                            instance.material = Some(finish.id.clone());
                        }
                    }
                    model.materials.insert(finish.id.clone(), finish);
                }
                for (with_seams, receivers) in [(true, seamed), (false, unseamed)] {
                    if receivers.is_empty() || !with_seams && flags.is_some() {
                        continue;
                    }
                    let mut layers = base_layers.clone();
                    if with_seams {
                        layers.insert(0, super::surface_seams::layer());
                    }
                    let material_request = Request {
                        part_edges: receivers
                            .iter()
                            .filter_map(|receiver| {
                                Some((
                                    receiver.id.clone(),
                                    part_edges.get(&receiver.id)?.edges.clone(),
                                ))
                            })
                            .collect(),
                        parameters: material.parameters.clone(),
                        seed: material.seed,
                        receivers,
                        texel_density: density_default.or(selected.texel_density),
                        fit_texel_density: density_default.is_none() && selected.fit_texel_density,
                        mapping: material.mapping.unwrap_or(selected.mapping),
                        anchors: anchors.clone(),
                        features: features.clone(),
                        surface_seams: if with_seams {
                            std::mem::take(&mut surface_seams)
                        } else {
                            BTreeMap::new()
                        },
                        inspection: if layers.is_empty()
                            || selected.inspection.as_deref()
                                == Some(super::surface_seams::INSPECTION)
                        {
                            selected.inspection.clone()
                        } else {
                            None
                        },
                        layers,
                        ..selected.clone()
                    };
                    // A composed slot can span many independent meshes. Each bounded plan still
                    // keeps a complete receiver and its maps together.
                    let mut baked =
                        self.material(&material_request, revision, assets, cancelled, true)?;
                    if let Some(flags) = flags {
                        super::surface_seams::preserve_pbr_flags(&mut baked.model, flags);
                    }
                    model.meshes.extend(baked.model.meshes);
                    model.materials.extend(baked.model.materials);
                    model.images.extend(baked.model.images);
                    model
                        .material_receivers
                        .extend(baked.model.material_receivers);
                    for replacement in baked.model.instances {
                        let existing = model
                            .instances
                            .iter_mut()
                            .find(|instance| instance.id == replacement.id)
                            .ok_or_else(|| {
                                fail("Baked item receiver has no matching placement.".into())
                            })?;
                        existing.mesh = replacement.mesh;
                        existing.material = replacement.material;
                        existing.transform = IDENTITY;
                    }
                }
            }
        }
        let parameters: Vec<_> = definition
            .parameters
            .iter()
            .map(|(name, parameter)| {
                let mut value = serde_json::to_value(parameter).unwrap();
                value["name"] = json!(name);
                value
            })
            .collect();
        let collision_name = match &generated.collision {
            Collision::Intent(CollisionIntent::None) => "none",
            Collision::Intent(CollisionIntent::Mesh) => "mesh",
            Collision::Intent(CollisionIntent::Bounds) => "bounds",
            Collision::Shape(CollisionShape::Box { .. }) => "box",
            Collision::Shape(CollisionShape::Sphere { .. }) => "sphere",
        };
        let attachments = generated
            .attachments
            .iter()
            .map(|attachment| {
                Ok(definition::Attachment {
                    name: attachment.name.clone(),
                    position: placement.point(attachment.position),
                    direction: unit(placement.direction(attachment.direction))?,
                })
            })
            .collect::<Result<Vec<_>, String>>()
            .map_err(&fail)?;
        let mut world_surface_seams = prepared.has_world_surface_seams();
        if !definition.lods.is_empty() {
            let mut levels = vec![render_level(&model, 0.)];
            levels[0].screen_coverage = definition.lods[0].screen_coverage.map(|_| 1.);
            for (index, level) in definition.lods.iter().enumerate() {
                let (alternative, parameters) =
                    definition.render_alternative(level, &placement_controls);
                let mut alternate_request = request.clone();
                alternate_request.source =
                    serde_json::to_string(&alternative).map_err(|error| fail(error.to_string()))?;
                alternate_request.parameters = parameters;
                let alternate = self.item(&alternate_request, revision, assets, cancelled)?;
                let prefix = format!("lod{}/", index + 1);
                world_surface_seams |= alternate.metadata["worldSurfaceSeams"]
                    .as_bool()
                    .unwrap_or(false);
                if let Some(overlays) = alternate.metadata.get("surfaceSeams") {
                    let overlays: super::surface_seams::SeamMap =
                        serde_json::from_value(overlays.clone())
                            .map_err(|error| fail(error.to_string()))?;
                    seams.extend(
                        overlays
                            .into_iter()
                            .map(|(id, seams)| (format!("{prefix}{id}"), seams)),
                    );
                }
                let transforms: BTreeMap<String, [f64; 16]> =
                    serde_json::from_value(alternate.metadata["receiverTransforms"].clone())
                        .map_err(|error| fail(error.to_string()))?;
                receiver_transforms.extend(
                    transforms
                        .into_iter()
                        .map(|(id, t)| (format!("{prefix}{id}"), t)),
                );
                let mut rendition = append_render_level(
                    &mut model,
                    alternate.model,
                    &prefix,
                    level.fallback_distance(index),
                )
                .map_err(&fail)?;
                rendition.screen_coverage = level.screen_coverage;
                levels.push(rendition);
            }
            model.geometry_lods.push(GeometryLodGroup {
                id: format!("{}/lod", generated.id),
                use_project_distance: definition.lods[0].distance.is_none(),
                batch_group: definition.batch_group.clone(),
                levels,
            });
        }
        Ok(Output {
            model,
            metadata: json!({"parameters":parameters,"attachments":attachments,"collision":collision_name,"materials":generated.materials,"meshSlots":mesh_slots,"receiverTransforms":receiver_transforms,"geometryKey":generated.geometry_key,"provenance":generated.provenance,"dependencies":generated.provenance.assets.keys().collect::<Vec<_>>(),"surfaceSeams":seams,"worldSurfaceSeams":world_surface_seams}),
        })
    }
}

/// What a session keeps of an item a scene project placed, by model identity.
pub(crate) struct PlacedItemState {
    item: Arc<definition::GeneratedItem>,
    /// Counts the times any part was generated.
    generation: u64,
    /// The parts generated the last time the geometry changed.
    rebuilt: Vec<String>,
}

/// Features of wider reach one receiver is given at most, from the parts of its item other
/// than its own and, counted apart, from the other items of its scene: the nearest are kept
/// and the number left out is reported (`reachDropped` in the item's metadata).
pub const MAX_REACHED_FEATURES: usize = 256;

/// A feature that reaches beyond its part (`geometry_recipes::definition::Reach`), in world meters,
/// with the box around it: a receiver is given it when its own box comes within `within`.
#[derive(Clone)]
pub(super) struct Reaching {
    feature: crate::materialspec::program::NamedFeature,
    /// The part of its item it belongs to, whose receivers have it already.
    part: String,
    within: f64,
    bounds: [[f64; 3]; 2],
}

impl Reaching {
    fn new(feature: &definition::Feature, world: &[f64; 16]) -> Self {
        let named = super::item_features(std::slice::from_ref(feature), world).remove(0);
        Self {
            bounds: bounds_of(named.points.iter().copied()),
            feature: named,
            part: feature.part.clone(),
            within: feature.within,
        }
    }
    /// How far the box of a receiver is from the feature's, when within its reach.
    fn gap(&self, receiver: &[[f64; 3]; 2]) -> Option<f64> {
        let gap = (0..3)
            .map(|axis| {
                (self.bounds[0][axis] - receiver[1][axis])
                    .max(receiver[0][axis] - self.bounds[1][axis])
                    .max(0.)
                    .powi(2)
            })
            .sum::<f64>()
            .sqrt();
        (gap <= self.within).then_some(gap)
    }
}

fn bounds_of(points: impl Iterator<Item = [f64; 3]>) -> [[f64; 3]; 2] {
    let mut bounds = [[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]];
    for point in points {
        for axis in 0..3 {
            bounds[0][axis] = bounds[0][axis].min(point[axis]);
            bounds[1][axis] = bounds[1][axis].max(point[axis]);
        }
    }
    bounds
}

fn transformed_bounds(mesh: &definition::ItemMesh, transform: &[f64; 16]) -> [[f64; 3]; 2] {
    bounds_of(mesh.positions.iter().map(|p| {
        std::array::from_fn(|row| {
            transform[row] * p[0]
                + transform[4 + row] * p[1]
                + transform[8 + row] * p[2]
                + transform[12 + row]
        })
    }))
}

fn features_by_part<'a>(
    features: &'a [definition::Feature],
    world: &[f64; 16],
) -> BTreeMap<&'a str, Vec<crate::materialspec::program::NamedFeature>> {
    let mut grouped = BTreeMap::<_, Vec<_>>::new();
    for (feature, placed) in features.iter().zip(super::item_features(features, world)) {
        grouped
            .entry(feature.part.as_str())
            .or_default()
            .push(placed);
    }
    grouped
}

/// The features among `reaching` that a receiver with these bounds is given, nearest first and
/// at most [`MAX_REACHED_FEATURES`] (ties keep their order), and how many were left out.
/// `own` is the receiver's part, whose features it has already; `None` takes every one.
pub(super) fn reached(
    reaching: &[Reaching],
    own: Option<&str>,
    receiver: &[[f64; 3]; 2],
) -> (Vec<crate::materialspec::program::NamedFeature>, usize) {
    let mut near: Vec<(f64, &Reaching)> = reaching
        .iter()
        .filter(|feature| own != Some(feature.part.as_str()))
        .filter_map(|feature| Some((feature.gap(receiver)?, feature)))
        .collect();
    near.sort_by(|a, b| a.0.total_cmp(&b.0));
    let dropped = near.len().saturating_sub(MAX_REACHED_FEATURES);
    near.truncate(MAX_REACHED_FEATURES);
    (
        near.into_iter()
            .map(|(_, reaching)| reaching.feature.clone())
            .collect(),
        dropped,
    )
}

/// One item of a scene project, ready to compose: its meshes as placements of local
/// resources, and what its owner knows about each of them.
pub(super) struct PlacedItem {
    /// Placements under the item's own identities; the composer prefixes them.
    pub model: Model,
    /// The item slot of each visible mesh, by placement identity.
    pub slots: BTreeMap<String, String>,
    pub materials: BTreeMap<String, crate::materialspec::program::MaterialRequest>,
    /// Object-to-world transform of each mesh.
    pub transforms: BTreeMap<String, [f64; 16]>,
    /// The named features of each mesh's part, in world meters.
    pub features: BTreeMap<String, Vec<crate::materialspec::program::NamedFeature>>,
    pub surface_seams: super::surface_seams::SeamMap,
    pub face_groups: PartReceivers,
    /// The pattern anchor of each mesh's part, in world meters.
    pub anchors: BTreeMap<String, definition::PatternAnchor>,
    /// The item's weathering layers per item slot, lowest first.
    pub layers: BTreeMap<String, Vec<definition::LayerRequest>>,
    /// The texels per meter the item asks for per item slot (its definition's `densities`,
    /// merged through its sub-items): a default under whatever the project states.
    pub densities: BTreeMap<String, f64>,
    /// World bounds of each mesh, low corner then high.
    pub bounds: BTreeMap<String, [[f64; 3]; 2]>,
    /// The item's features that reach the receivers of other items of the scene.
    pub scene_features: Vec<Reaching>,
    /// Per entry of the metadata's `placements`, in order: the prototype slot and the
    /// placement identity of each mesh it covers, for the composer to state what each is bound to.
    pub placements: Vec<Vec<(String, String)>>,
    /// For inspection and overlays: controls, derived values, parts with their keys,
    /// features, anchors, attachments, decals and handles, in world meters; and the
    /// prototypes the item places with their placements, in the item's own coordinates.
    pub metadata: serde_json::Value,
}

impl Session {
    /// Generates an item model of a scene project (`kind: "geometry"`) under its placement.
    /// Parts whose geometry key is unchanged since the session last placed this model keep
    /// their meshes. `prefix` is put before the mesh identities the metadata names.
    pub(super) fn place_item(
        &mut self,
        project: &super::Project,
        model: &super::ModelSource,
        prefix: &str,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PlacedItem, Vec<Diagnostic>> {
        let entry = model
            .entry
            .clone()
            .unwrap_or_else(|| format!("{}.geometry.json", model.id));
        let fail = |message: String| vec![Diagnostic::message(&entry, message)];
        let source = match (&model.source, project.modules.get(&entry)) {
            (Some(source), _) => source,
            (None, Some(source)) => source,
            (None, None) => {
                return Err(fail(format!(
                    "Model {} names no item definition among the project's modules.",
                    model.id
                )));
            }
        };
        let item_failure = |mut error: ItemDiagnostic| {
            if error.source == entry {
                definition::locate_diagnostic(source, &mut error);
            }
            vec![Diagnostic::from(error)]
        };
        let parsed = definition::parse(&entry, source).map_err(&item_failure)?;
        if parsed.standalone_glb().is_some() && parsed.surface_seams.is_empty() {
            return Err(fail(
                "A scene places imported models with kind glb, not through an item.".into(),
            ));
        }
        // Sub-item entries name the project's modules first, then its assets.
        let modules = |path: &str| super::item_asset(path, &project.modules, assets);
        let mut environment = self.item_environment(&modules);
        let mut controls = model.parameters.clone();
        parsed.spawn_parameters(&model.id, &mut controls);
        let prepared = definition::prepare_in(
            &parsed,
            &project.profile.item_controls(&parsed, &controls),
            &mut environment,
            cancelled,
        )
        .map_err(&item_failure)?;
        let previous = self
            .placed_items
            .borrow()
            .get(&model.id)
            .map(|state| (state.item.clone(), state.generation, state.rebuilt.clone()));
        let (generated, generation, rebuilt) = match previous {
            Some((item, generation, rebuilt)) if item.geometry_key == prepared.geometry_key => (
                prepared.reuse(&item).map_err(&item_failure)?,
                generation,
                rebuilt,
            ),
            Some((item, generation, _)) => {
                let (item, built) = prepared.rebuild(&item, cancelled).map_err(&item_failure)?;
                (item, generation + 1, built)
            }
            None => {
                let item = prepared.build(cancelled).map_err(&item_failure)?;
                let built = if prepared.part_keys.is_empty() {
                    vec!["item".to_owned()]
                } else {
                    prepared
                        .part_keys
                        .iter()
                        .map(|(id, _)| id.clone())
                        .collect()
                };
                (item, 1, built)
            }
        };
        {
            let mut kept = self.placed_items.borrow_mut();
            if kept.len() >= 64 && !kept.contains_key(&model.id) {
                kept.clear();
            }
            kept.insert(
                model.id.clone(),
                PlacedItemState {
                    item: Arc::new(generated.clone()),
                    generation,
                    rebuilt: rebuilt.clone(),
                },
            );
        }
        let placement = Matrix(model.transform.unwrap_or_else(definition::identity))
            .checked()
            .and_then(|matrix| matrix.inverse().map(|_| matrix))
            .map_err(&fail)?;
        let world = placement.columns();
        let geometry = &generated.geometry;
        let mut placed = PlacedItem {
            model: Model {
                id: format!("studio/item/{}", generated.id),
                name: generated.id.clone(),
                ..Default::default()
            },
            slots: BTreeMap::new(),
            materials: generated.materials.clone(),
            transforms: BTreeMap::new(),
            features: BTreeMap::new(),
            surface_seams: super::surface_seams::placed(&generated.surface_seams, placement)
                .map_err(&fail)?,
            face_groups: PartReceivers::new(),
            anchors: BTreeMap::new(),
            layers: generated.layers.clone(),
            densities: generated.densities.clone(),
            bounds: BTreeMap::new(),
            scene_features: Vec::new(),
            placements: Vec::new(),
            metadata: serde_json::Value::Null,
        };
        let textured_slots = self
            .import_resources(&generated, &mut placed.model, |slot, material| {
                !matches!(slot, "lettering" | "board") && !material.textures.is_empty()
            })
            .map_err(&fail)?;
        // Features that reach beyond their part: every receiver of the item near enough is
        // given them, and those of scene reach are handed on for the other items' receivers.
        let reaching: Vec<Reaching> = geometry
            .features
            .iter()
            .filter(|feature| !feature.reach.is_part())
            .map(|feature| Reaching::new(feature, &world))
            .collect();
        placed.scene_features = geometry
            .features
            .iter()
            .filter(|feature| feature.reach == definition::Reach::Scene)
            .map(|feature| Reaching::new(feature, &world))
            .collect();
        let mut reach_dropped = 0;
        let anchor = |anchor: &definition::PatternAnchor| -> Result<_, String> {
            let inverse = placement.inverse()?;
            Ok(definition::PatternAnchor {
                part: anchor.part.clone(),
                origin: placement.point(anchor.origin),
                u: placement.direction(anchor.u),
                v: placement.direction(anchor.v),
                normal: unit([
                    superspec_geometry::math::dot(inverse.0[0], anchor.normal),
                    superspec_geometry::math::dot(inverse.0[1], anchor.normal),
                    superspec_geometry::math::dot(inverse.0[2], anchor.normal),
                ])?,
            })
        };
        let parts_by_node: BTreeMap<_, _> =
            geometry.parts.iter().rev().map(|p| (p.node, p)).collect();
        let anchors_by_part: BTreeMap<_, _> = geometry
            .anchors
            .iter()
            .rev()
            .map(|a| (a.part.as_str(), a))
            .collect();
        let features_by_part = features_by_part(&geometry.features, &world);
        let transforms = geometry.world_transforms().map_err(&fail)?;
        let mut parts = Vec::new();
        for (index, (node, transform)) in geometry.nodes.iter().zip(&transforms).enumerate() {
            let (part, key) = parts_by_node
                .get(&index)
                .map(|p| (p.id.as_str(), p.geometry_key.as_str()))
                .unwrap_or(("item", generated.geometry_key.as_str()));
            let features = features_by_part
                .get(part)
                .map(Vec::as_slice)
                .unwrap_or_default();
            let part_anchor = anchors_by_part
                .get(part)
                .copied()
                .map(&anchor)
                .transpose()
                .map_err(&fail)?;
            let mut meshes = Vec::new();
            for &mesh_index in &node.meshes {
                let mesh = &geometry.meshes[mesh_index];
                let count = mesh.positions.len();
                // The resource is named by its part's key, so an unchanged part shares its
                // meshes with every later build and placement.
                let resource = format!("{key}/{}", mesh.id);
                placed.model.mesh_artifacts.insert(
                    resource.clone(),
                    format!("itemspec-part-v1/{key}/{}", mesh.id),
                );
                placed.model.meshes.insert(
                    resource.clone(),
                    Arc::new(LocalMesh {
                        vertex_attributes: mesh.vertex_attributes.clone(),
                        positions: mesh.positions.clone(),
                        normals: mesh.normals.clone(),
                        uvs: if mesh.uvs.is_empty() {
                            vec![[0., 0.]; count]
                        } else {
                            mesh.uvs.clone()
                        },
                        // A fixture's tints (a sign's board and ink) come through for the slots a
                        // project leaves plain.
                        colors: if mesh.colors.len() == count {
                            mesh.colors.iter().map(|c| [c[0], c[1], c[2]]).collect()
                        } else {
                            vec![[1.; 3]; count]
                        },
                        indices: mesh.indices.clone(),
                        tangents: mesh.tangents.clone(),
                    }),
                );
                let catalog = generated
                    .materials
                    .get(&mesh.material_slot)
                    .and_then(catalog_entry)
                    .filter(|_| !model.slots.contains_key(&mesh.material_slot));
                let material = catalog
                    .map(str::to_owned)
                    .or_else(|| textured_slots.get(&mesh.material_slot).cloned())
                    .unwrap_or_else(|| format!("studio/item/slot/{}", mesh.material_slot));
                // A sign's slots are the shipped catalog materials (the glyph atlas and the
                // board). Keep their existing local aliases.
                let catalog = catalog.or(match mesh.material_slot.as_str() {
                    "lettering" => Some("builtin:lettering"),
                    "board" => Some("builtin:signboard"),
                    _ => None,
                });
                if let Some(catalog) = catalog {
                    self.bind_catalog_slot(catalog, &material, &mut placed.model, assets)
                        .map_err(&fail)?;
                }
                placed
                    .model
                    .materials
                    .entry(material.clone())
                    .or_insert_with(|| {
                        let mut value = geometry
                            .imported_materials
                            .get(&mesh.material_slot)
                            .map(|imported| imported.material())
                            .unwrap_or_default();
                        value.id = material.clone();
                        value
                    });
                let id = format!("{}/{}", node.id, mesh.id);
                record_part_receiver(
                    &mut placed.face_groups,
                    &node.id,
                    mesh.crease_owner.as_deref(),
                    &id,
                );
                let transform = placement.then(*transform).columns();
                placed.model.instances.push(Instance {
                    baked_lighting: parsed.baked_lighting,
                    dedicated_lightmap: None,
                    id: id.clone(),
                    object_id: generated.id.clone(),
                    mesh: resource,
                    material: Some(material),
                    transform,
                    source: location(),
                    visible: true,
                    collidable: matches!(
                        generated.collision,
                        Collision::Intent(CollisionIntent::Mesh)
                    ),
                });
                placed.transforms.insert(id.clone(), transform);
                placed.slots.insert(id.clone(), mesh.material_slot.clone());
                let bounds = transformed_bounds(mesh, &transform);
                let mut features = features.to_vec();
                if !reaching.is_empty() {
                    let (near, dropped) = reached(&reaching, Some(part), &bounds);
                    features.extend(near);
                    reach_dropped += dropped;
                }
                placed.bounds.insert(id.clone(), bounds);
                if !features.is_empty() {
                    placed.features.insert(id.clone(), features);
                }
                if let Some(anchor) = &part_anchor {
                    placed.anchors.insert(id.clone(), anchor.clone());
                }
                meshes.push(format!("{prefix}{id}"));
            }
            parts.push(json!({
                "id": part, "key": key, "meshes": meshes,
                "rebuilt": rebuilt.iter().any(|built| built == part),
                "anchor": part_anchor,
            }));
        }
        collision(&mut placed.model, &generated, placement).map_err(&fail)?;
        self.bind_item_decals(&mut placed.model, &generated, &parsed, placement, assets)
            .map_err(&fail)?;
        let decals: Vec<_> = generated
            .decals
            .iter()
            .map(|decal| {
                json!({
                    "id": decal.id, "part": decal.part, "face": decal.face, "image": decal.image,
                    "layer": decal.layer, "size": decal.size, "offset": decal.offset,
                    "mesh": format!("{prefix}decal/{}", decal.id),
                    "corners": decal.corners.map(|corner| placement.point(corner)),
                })
            })
            .collect();
        let parameters: Vec<_> = parsed
            .parameters
            .iter()
            .map(|(name, parameter)| {
                let mut value = serde_json::to_value(parameter).unwrap();
                value["name"] = json!(name);
                value["value"] = prepared.parameters[name].clone();
                value
            })
            .collect();
        let mut features = Vec::new();
        for feature in &geometry.features {
            let mut feature = feature.clone();
            for point in &mut feature.points {
                *point = placement.point(*point);
            }
            feature.normal = unit(placement.direction(feature.normal)).map_err(&fail)?;
            features.push(feature);
        }
        let mut attachments = Vec::new();
        for attachment in &generated.attachments {
            attachments.push(definition::Attachment {
                name: attachment.name.clone(),
                position: placement.point(attachment.position),
                direction: unit(placement.direction(attachment.direction)).map_err(&fail)?,
            });
        }
        let mut handles = Vec::new();
        for handle in &generated.handles {
            let mut handle = handle.clone();
            // A handle's axis keeps its length under the placement: a scaled item moves a
            // dimension further for the same change of its control.
            let axis = placement.direction(handle.axis);
            handle.scale /= superspec_geometry::math::length(axis).max(1e-12);
            handle.axis = unit(axis).map_err(&fail)?;
            handle.position = placement.point(handle.position);
            handles.push(handle);
        }
        // The prototypes the item places (`docs/plans/parts-as-placements.md`, 8.2): each shared
        // shape by its content key, and each placement in the item's own coordinates, whatever
        // the model's placement, naming the meshes it covers as the scene names them.
        let prototypes: serde_json::Map<_, _> = geometry
            .prototypes
            .iter()
            .map(|(key, prototype)| {
                let slots: Vec<&str> = prototype
                    .meshes
                    .iter()
                    .map(|mesh| mesh.material_slot.as_str())
                    .collect();
                let triangles: usize = prototype
                    .meshes
                    .iter()
                    .map(|mesh| mesh.indices.len() / 3)
                    .sum();
                let mut value = json!({
                    "kind": prototype.kind, "name": prototype.name,
                    "identity": prototype.identity, "content": prototype.content,
                    "mirrored": prototype.mirrored, "roles": prototype.roles,
                    "mount": prototype.mount, "slots": slots, "triangles": triangles,
                });
                if let Some(group) = self
                    .natives
                    .as_ref()
                    .and_then(|natives| natives.prototype_lod_group(prototype))
                {
                    value["lodGroup"] = json!(group);
                }
                (key.clone(), value)
            })
            .collect();
        let mut placements = Vec::new();
        for placement in geometry.placed().map_err(&fail)? {
            let (Some(node), Some(prototype)) = (
                geometry.nodes.get(placement.node),
                geometry.prototypes.get(&placement.prototype),
            ) else {
                return Err(fail(format!(
                    "Placement {} names an unknown node or prototype.",
                    placement.path
                )));
            };
            let mut meshes = Vec::with_capacity(placement.meshes.len());
            // The prototype's surviving meshes, in its mesh order, are the covered ones.
            let mut covered = Vec::with_capacity(placement.meshes.len());
            let surviving = prototype
                .meshes
                .iter()
                .filter(|mesh| placement.slots.contains_key(&mesh.material_slot));
            for (source, &index) in surviving.zip(&placement.meshes) {
                let mesh = geometry
                    .meshes
                    .get(index)
                    .ok_or_else(|| fail(format!("Placement {} names no mesh.", placement.path)))?;
                let id = format!("{}/{}", node.id, mesh.id);
                meshes.push(format!("{prefix}{id}"));
                covered.push((source.material_slot.clone(), id));
            }
            placements.push(json!({
                "prototype": placement.prototype, "path": placement.path,
                "transform": Matrix(placement.transform).columns(),
                "down": placement.down().map_err(&fail)?,
                "inputs": placement.inputs, "slots": placement.slots,
                "binding": {}, "assignments": {}, "meshes": meshes,
            }));
            placed.placements.push(covered);
        }
        // A prototype drawn as it is (a `prototype` part) keeps its roles on its meshes.
        let roles: BTreeMap<String, &[u8]> = geometry
            .nodes
            .iter()
            .flat_map(|node| {
                node.meshes.iter().filter_map(|&index| {
                    let mesh = geometry.meshes.get(index)?;
                    (!mesh.roles.is_empty()).then(|| {
                        (
                            format!("{prefix}{}/{}", node.id, mesh.id),
                            mesh.roles.as_slice(),
                        )
                    })
                })
            })
            .collect();
        placed.metadata = json!({
            "prototypes": prototypes, "placements": placements,
            "entry": entry, "definition": generated.id, "geometryKey": generated.geometry_key,
            "generation": generation, "rebuilt": rebuilt,
            "parameters": parameters, "derived": prepared.derived,
            "parts": parts, "features": features, "attachments": attachments,
            "decals": decals, "handles": handles,
            "surfaceSeams": placed.surface_seams.iter().map(|(id, seams)| (format!("{prefix}{id}"), seams)).collect::<BTreeMap<_, _>>(),
            "reachDropped": reach_dropped,
            "meshSlots": placed.slots.iter().map(|(id, slot)| (format!("{prefix}{id}"), slot.clone())).collect::<BTreeMap<_, _>>(),
        });
        if !roles.is_empty() {
            placed.metadata["meshRoles"] = json!(roles);
        }
        if !parsed.lods.is_empty() {
            let mut levels = vec![render_level(&placed.model, 0.)];
            levels[0].screen_coverage = parsed.lods[0].screen_coverage.map(|_| 1.);
            for (index, level) in parsed.lods.iter().enumerate() {
                let (alternative, parameters) = parsed.render_alternative(level, &model.parameters);
                let relative = format!("lod{}/", index + 1);
                let mut alternate_source = model.clone();
                alternate_source.id = format!("{}/lod{}", model.id, index + 1);
                alternate_source.source = Some(
                    serde_json::to_string(&alternative).map_err(|error| fail(error.to_string()))?,
                );
                alternate_source.parameters = parameters;
                let alternate = self.place_item(
                    project,
                    &alternate_source,
                    &format!("{prefix}{relative}"),
                    assets,
                    cancelled,
                )?;
                let mut rendition = append_render_level(
                    &mut placed.model,
                    alternate.model,
                    &relative,
                    level.fallback_distance(index),
                )
                .map_err(&fail)?;
                rendition.screen_coverage = level.screen_coverage;
                levels.push(rendition);
                placed.slots.extend(
                    alternate
                        .slots
                        .into_iter()
                        .map(|(id, slot)| (format!("{relative}{id}"), slot)),
                );
                placed.transforms.extend(
                    alternate
                        .transforms
                        .into_iter()
                        .map(|(id, transform)| (format!("{relative}{id}"), transform)),
                );
                placed.features.extend(
                    alternate
                        .features
                        .into_iter()
                        .map(|(id, features)| (format!("{relative}{id}"), features)),
                );
                placed.surface_seams.extend(
                    alternate
                        .surface_seams
                        .into_iter()
                        .map(|(id, overlays)| (format!("{relative}{id}"), overlays)),
                );
                placed
                    .face_groups
                    .extend(alternate.face_groups.into_iter().map(|(owner, meshes)| {
                        (
                            format!("{relative}{owner}"),
                            meshes
                                .into_iter()
                                .map(|mesh| format!("{relative}{mesh}"))
                                .collect(),
                        )
                    }));
                placed.anchors.extend(
                    alternate
                        .anchors
                        .into_iter()
                        .map(|(id, anchor)| (format!("{relative}{id}"), anchor)),
                );
                placed.bounds.extend(
                    alternate
                        .bounds
                        .into_iter()
                        .map(|(id, bounds)| (format!("{relative}{id}"), bounds)),
                );
            }
            placed.model.geometry_lods.push(GeometryLodGroup {
                id: format!("{}/lod", generated.id),
                use_project_distance: parsed.lods[0].distance.is_none(),
                batch_group: parsed.batch_group.clone(),
                levels,
            });
        }
        Ok(placed)
    }
}

fn collision(
    model: &mut Model,
    item: &definition::GeneratedItem,
    placement: Matrix,
) -> Result<(), String> {
    let Some((solid, transform)) = crate::geometry_recipes::collision::proxy(item)? else {
        return Ok(());
    };
    let local = superspec_model::collision::solid_mesh(&solid)?;
    let id = format!("studio/collision/{}", item.id);
    model.mesh_artifacts.insert(
        id.clone(),
        format!(
            "itemspec-collision-v1/{}/{:x}",
            item.geometry_key,
            Sha256::digest(
                serde_json::to_vec(&(&item.collision, &item.transform))
                    .map_err(|e| e.to_string())?
            )
        ),
    );
    model.meshes.insert(id.clone(), Arc::new(local));
    model.instances.push(Instance {
        baked_lighting: None,
        dedicated_lightmap: None,
        id: id.clone(),
        object_id: item.id.clone(),
        mesh: id,
        material: None,
        transform: placement.then(transform).columns(),
        source: location(),
        visible: false,
        collidable: true,
    });
    Ok(())
}
