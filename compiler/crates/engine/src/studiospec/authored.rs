//! Scene composition from saved material and item definitions, with explicit project overrides.
use crate::{
    Session,
    authoring::{Diagnostic, Mapping, Output, Receiver, Request},
    geometry_recipes::definition,
    materialspec::program::MaterialRequest,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_model::composition::WorldModel;
use superspec_model::visual::GraphicsTier;
use superspec_types::bake::{BakeReceiver, DedicatedLightmap};

const MAX_WORLD_ITEM_PLACEMENTS: usize = 1024;
const MAX_WORLD_MATERIAL_ASSIGNMENTS: usize = 256;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct World {
    pub items: Vec<Placement>,
    pub materials: Vec<Assignment>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub material_lods: crate::materialspec::program::MaterialLodSources,
    pub theme_presets: BTreeMap<String, BTreeMap<String, serde_json::Value>>,
    pub project_presets: BTreeMap<String, BTreeMap<String, serde_json::Value>>,
    /// Minimum graphics preset by stable scene object ID.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub render_visibility: BTreeMap<String, GraphicsTier>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Placement {
    pub id: String,
    pub entry: String,
    #[serde(default)]
    pub parameters: BTreeMap<String, serde_json::Value>,
    /// Explicit slot replacements; otherwise the item's saved assignments remain authoritative.
    #[serde(default)]
    pub slots: BTreeMap<String, MaterialRequest>,
    #[serde(default = "definition::identity")]
    pub transform: definition::Transform,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub baked_lighting: Option<BakeReceiver>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dedicated_lightmap: Option<DedicatedLightmap>,
}

impl World {
    /// Apply defaults from broadest scope to the selected placement.
    pub fn item_parameters(&self, placement: &Placement) -> definition::Values {
        let mut parameters = self
            .theme_presets
            .get(&placement.entry)
            .cloned()
            .unwrap_or_default();
        parameters.extend(
            self.project_presets
                .get(&placement.entry)
                .into_iter()
                .flatten()
                .map(|(name, value)| (name.clone(), value.clone())),
        );
        parameters.extend(placement.parameters.clone());
        parameters
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Assignment {
    pub objects: Vec<String>,
    pub entry: String,
    #[serde(default)]
    pub parameters: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    pub seed: u32,
    #[serde(default)]
    pub mapping: Mapping,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub texel_density: Option<f64>,
}

/// Physical compilation precedes item placement and visual overrides. Call validation on the result
/// when the host needs navigation or declared route checks over the added collision contributions.
pub fn build_model(
    session: &mut Session,
    source_name: &str,
    source: &str,
    modules: &BTreeMap<String, String>,
    world: &World,
    resolution: usize,
    revision: u64,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
    draft: bool,
) -> Result<WorldModel, Vec<Diagnostic>> {
    let fail = |message: String| vec![Diagnostic::message(source_name, message)];
    let profile = session.world_material_profile;
    crate::materialspec::program::check_lod_owners(&world.material_lods, modules).map_err(&fail)?;
    if world.items.len() > MAX_WORLD_ITEM_PLACEMENTS
        || world.materials.len() > MAX_WORLD_MATERIAL_ASSIGNMENTS
    {
        return Err(fail("World authoring placement allowance exceeded.".into()));
    }
    if cancelled() {
        return Err(fail("World authoring cancelled.".into()));
    }
    // Resolve each independent item once, including the saved transform and
    // presets. Construction borrows its actual geometry before final composition.
    let mut staged =
        WorldModel::from_instances_with_limits(Default::default(), session.world_limits)
            .map_err(&fail)?;
    let mut ids = BTreeSet::new();
    let mut transforms = BTreeMap::<String, [f64; 16]>::new();
    for placement in &world.items {
        if placement.id.is_empty() || placement.id.len() > 256 || !ids.insert(&placement.id) {
            return Err(fail(
                "World item placement identities must be unique and bounded.".into(),
            ));
        }
        if cancelled() {
            return Err(fail("World authoring cancelled.".into()));
        }
        if let Some(lightmap) = placement.dedicated_lightmap {
            lightmap
                .check()
                .map_err(|message| fail(format!("Item {}: {message}", placement.id)))?;
            if placement.baked_lighting == Some(BakeReceiver::Probes) {
                return Err(fail(format!(
                    "Item {}: A dedicated lightmap requires a fixed surface receiver.",
                    placement.id
                )));
            }
        }
        let text = modules
            .get(&placement.entry)
            .ok_or_else(|| fail(format!("Missing saved item {}.", placement.entry)))?;
        let request = Request {
            kind: if draft { "geometry-draft" } else { "geometry" }.into(),
            entry: placement.entry.clone(),
            source: text.clone(),
            material_lods: world.material_lods.clone(),
            modules: modules.clone(),
            parameters: world.item_parameters(placement),
            resolution,
            profile,
            placement_transform: Some(placement.transform),
            item_placement_id: Some(placement.id.clone()),
            slot_overrides: placement.slots.clone(),
            ..Default::default()
        };
        let mut output = session.build(&request, revision, assets, cancelled)?;
        let prefix = format!("item/{}/", placement.id);
        let receiver_transforms: BTreeMap<String, [f64; 16]> =
            serde_json::from_value(output.metadata["receiverTransforms"].clone())
                .map_err(|e| fail(e.to_string()))?;
        for (id, matrix) in receiver_transforms {
            transforms.insert(format!("{prefix}{id}"), matrix);
        }
        for instance in &mut output.model.instances {
            instance.baked_lighting = placement.baked_lighting.or(instance.baked_lighting);
            instance.dedicated_lightmap = placement.dedicated_lightmap;
        }
        output.model.place_under(&format!("item/{}", placement.id));
        staged.append(output.model).map_err(&fail)?;
    }
    // Apply cumulative resource admission and mesh sharing before the survey.
    // Release the staging owner before moving models into final composition.
    let placements: Vec<_> = staged
        .layers()
        .iter()
        .map(|layer| match layer {
            superspec_model::composition::Layer::Append(model) => model.clone(),
            _ => unreachable!("Only independent placements are staged."),
        })
        .collect();
    drop(staged);
    let placements: Vec<_> = placements.into_iter().map(Arc::unwrap_or_clone).collect();
    let scene = session
        .compile_placed(&placements, source, revision as u32, draft, &|name| {
            assets(name).map(|bytes| bytes.to_vec())
        })
        .map_err(|error| {
            vec![Diagnostic {
                code: error.code.into(),
                source_name: source_name.into(),
                line: error.source.line,
                column: error.source.column,
                offset: error.source.offset,
                end: error.source.end,
                message: error.message.to_string(),
            }]
        })?;
    let mut model =
        WorldModel::from_scene_with_limits(scene, session.world_limits).map_err(&fail)?;
    for placement in placements {
        model.append(placement).map_err(&fail)?;
    }
    for assignment in world.materials.iter().filter(|_| !draft) {
        if cancelled() {
            return Err(fail("World authoring cancelled.".into()));
        }
        let mut scene = model
            .scene_cancellable(revision as u32, cancelled)
            .map_err(&fail)?;
        let objects: BTreeSet<_> = assignment.objects.iter().cloned().collect();
        if objects.is_empty() || objects.len() != assignment.objects.len() {
            return Err(fail(
                "Material assignments need distinct object identities.".into(),
            ));
        }
        for object in &objects {
            if !scene
                .manifest
                .meshes
                .iter()
                .any(|mesh| mesh.visible && &mesh.object_id == object)
            {
                return Err(fail(format!(
                    "Unknown material assignment object {object}."
                )));
            }
        }
        let selected: BTreeSet<_> = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.visible && objects.contains(&mesh.object_id))
            .map(|mesh| mesh.id.clone())
            .collect();
        let receivers = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| selected.contains(&mesh.id))
            .map(|mesh| Receiver::from_mesh(&scene, mesh, transforms.get(&mesh.id).copied()))
            .collect();
        let source = modules
            .get(&assignment.entry)
            .ok_or_else(|| fail(format!("Missing saved material {}.", assignment.entry)))?;
        let mut request = Request {
            kind: "material".into(),
            entry: assignment.entry.clone(),
            source: source.clone(),
            material_lods: world.material_lods.clone(),
            modules: modules.clone(),
            parameters: assignment.parameters.clone(),
            seed: assignment.seed,
            resolution,
            profile,
            receivers,
            mapping: assignment.mapping,
            texel_density: assignment.texel_density,
            ..Default::default()
        };
        let selected = if session.page_materials {
            session.page_world_material(&mut scene, &mut request, cancelled)?;
            if !request.page_contexts.is_empty() {
                model = WorldModel::from_scene_with_limits(scene, session.world_limits)
                    .map_err(&fail)?;
            }
            request.receivers.iter().map(|r| r.id.clone()).collect()
        } else {
            selected
        };
        let Output {
            model: replacement,
            metadata: _,
        } = if request.page_contexts.is_empty() {
            session.build(&request, revision, assets, cancelled)?
        } else {
            session.build_bound_material(&request, revision, assets, cancelled)?
        };
        model
            .replace_receivers(replacement, selected)
            .map_err(&fail)?;
    }
    if cancelled() {
        return Err(fail("World authoring cancelled.".into()));
    }
    model
        .set_render_visibility(world.render_visibility.clone())
        .map_err(&fail)?;
    Ok(model)
}
