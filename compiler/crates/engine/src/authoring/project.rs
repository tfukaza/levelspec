use super::{
    Diagnostic, Mapping, PreparedProject, Receiver, Request, Session,
    material::{CheckedLayerStack, layer_preview::linked_stack},
    receiver::{PartEdges, PartReceivers, apply_part_edges},
};
use crate::materialspec::program::{ShaderTarget, WgslPlan};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_model::{Scene, composition::WorldModel};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Base {
    pub kind: String,
    pub source: Option<String>,
    pub name: Option<String>,
}
impl Default for Base {
    fn default() -> Self {
        Self {
            kind: "swatch".into(),
            source: None,
            name: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Target {
    pub mesh: Option<String>,
    pub binding: Option<String>,
    pub scope: String,
    pub enabled: bool,
}
impl Default for Target {
    fn default() -> Self {
        Self {
            mesh: None,
            binding: None,
            scope: "mesh".into(),
            enabled: false,
        }
    }
}

/// One model of a multi-model project: a GLB companion, an AML scene or an item. Its mesh and
/// owner identities are placed under `<id>/` so several models compose without collisions.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModelSource {
    pub id: String,
    /// `glb` (the companion named `name`), `aml` (the scene text in `source`) or `geometry` (the
    /// geometry recipe in the project module `entry`, or in `source`).
    pub kind: String,
    pub source: Option<String>,
    pub name: Option<String>,
    /// `item`: the project module holding the definition.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry: Option<String>,
    /// `item`: values of the definition's controls.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub parameters: BTreeMap<String, serde_json::Value>,
    /// `item`: where the item stands, as four affine columns (three basis vectors and the
    /// translation) in meters, Z up.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transform: Option<crate::geometry_recipes::definition::Transform>,
    /// `item`: the project material (a `MaterialAssignment` identity) each of the item's
    /// slots shows. Every mesh of a part's face group with that slot is a receiver of that
    /// material, as if the assignment listed it; a slot left out keeps a plain surface.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub slots: BTreeMap<String, String>,
    /// `item`: texels per meter for the meshes of a slot of this item, where it is not the
    /// density of the slot's material or the project's (`Project::texel_densities`, which this
    /// fills per mesh; a density the project states for a mesh itself stays). It comes before
    /// the item definition's own `densities`, which come before a material's and the project's.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub slot_densities: BTreeMap<String, f64>,
}

/// A scene project with its item models resolved (`Session::resolve_items`).
pub(super) struct ResolvedItems {
    /// The project with every item slot's meshes added to the material assignment it names
    /// and each of those meshes given its part's named features.
    pub project: Project,
    /// What each item reports about itself, by model identity (see `PlacedItem::metadata`).
    pub metadata: serde_json::Map<String, serde_json::Value>,
    pub face_groups: PartReceivers,
}

/// The geometry and placements already produced while resolving an item's receiver bindings.
type PlacedModels = BTreeMap<
    String,
    (
        superspec_model::instances::Model,
        BTreeMap<String, [f64; 16]>,
    ),
>;

/// One material applied to a set of meshes. Every assignment's entry module comes from the
/// project's shared module map, so several materials are edited side by side.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MaterialAssignment {
    pub id: String,
    pub entry: String,
    pub parameters: BTreeMap<String, serde_json::Value>,
    pub seed: u32,
    /// Visible mesh identities of the composed scene; disjoint from every other assignment.
    pub meshes: Vec<String>,
    /// Weathering layers over this material, the lowest first (`Request::layers`): each with
    /// its parameters and the feature it follows.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<super::Layer>,
}

/// Portable authored inputs. Encoded companion bytes are decoded and supplied by the host adapter.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Project {
    #[serde(default)]
    pub schema_version: u32,
    pub kind: String,
    pub entry: String,
    pub modules: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub material_lods: crate::materialspec::program::MaterialLodSources,
    pub parameters: BTreeMap<String, serde_json::Value>,
    pub seed: u32,
    pub resolution: usize,
    pub inspection: String,
    pub mapping: Mapping,
    pub domain: [f64; 2],
    pub base: Base,
    pub target: Target,
    pub world: Option<crate::studiospec::authored::World>,
    pub edges: Vec<crate::materialspec::program::Edge>,
    pub gravity: [f64; 3],
    /// Imported models composed into one scene; when present they replace `base`.
    pub models: Vec<ModelSource>,
    /// Materials applied in order to disjoint mesh sets; when present they replace `target`.
    pub materials: Vec<MaterialAssignment>,
    /// Bake sizing and scheduling.
    pub profile: super::Profile,
    /// Texels per meter on each receiver. Production grows the atlas within delivery limits.
    /// Preview fits within `resolution`, and Ultra preserves authored density or reports an error.
    /// Unset, every receiver fills `resolution`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub texel_density: Option<f64>,
    /// Texels per meter where it is not the project's: by material assignment id, for every
    /// receiver of that material (an item's weathered slot is baked at its bound material's), or
    /// by mesh id, for that receiver alone, which comes first. A sign's lettering or a notice can
    /// so be baked finer than the walls. Uses the same sizing rules as `texel_density`.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub texel_densities: BTreeMap<String, f64>,
    /// Planes bound to the external inputs of the materials baked on each mesh, by mesh id and
    /// then input name (`Request::planes`): the layers over a base, per receiver.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub planes: BTreeMap<String, BTreeMap<String, super::PlaneSource>>,
    /// The materials planes are baked from (`Request::materials`), by the name `planes` uses.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub plane_materials: BTreeMap<String, crate::materialspec::program::MaterialRequest>,
    /// Named features of each mesh, by mesh id, in world meters (`Request::features`).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub features: BTreeMap<String, Vec<crate::materialspec::program::NamedFeature>>,
    /// The mapping of a material assignment where it is not the project's, by assignment id:
    /// `uv`, `object`, `world`, `anchored` or `metric`, slot by slot.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub mappings: BTreeMap<String, Mapping>,
    /// The pattern anchor of each mesh an anchored material is baked on, by mesh id
    /// (`Request::anchors`).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub anchors: BTreeMap<String, super::Anchor>,
    /// Derived from placed geometry resources when a project is prepared.
    #[serde(skip)]
    pub surface_seams:
        BTreeMap<String, Vec<crate::geometry_recipes::definition::ResolvedSurfaceSeam>>,
    #[serde(skip)]
    pub seam_bases: BTreeMap<String, superspec_types::material::Material>,
}
impl Project {
    /// A composed project supplies a scene model or explicit material assignments.
    pub fn is_composed(&self) -> bool {
        self.schema_version == 1
            && matches!(self.kind.as_str(), "geometry" | "material")
            && (!self.models.is_empty() || !self.materials.is_empty())
    }

    fn mapping_for(&self, assignment: &MaterialAssignment) -> Mapping {
        self.mappings
            .get(&assignment.id)
            .copied()
            .unwrap_or(self.mapping)
    }
}

impl Default for Project {
    fn default() -> Self {
        Self {
            schema_version: 1,
            kind: "material".into(),
            entry: "main.material.ts".into(),
            modules: BTreeMap::new(),
            material_lods: BTreeMap::new(),
            parameters: BTreeMap::new(),
            seed: 0,
            resolution: 128,
            inspection: "final".into(),
            mapping: Mapping::Object,
            domain: [1., 1.],
            base: Base::default(),
            target: Target::default(),
            world: None,
            edges: vec![],
            gravity: [0., 0., -1.],
            models: vec![],
            materials: vec![],
            profile: super::Profile::Preview,
            texel_density: None,
            texel_densities: BTreeMap::new(),
            planes: BTreeMap::new(),
            plane_materials: BTreeMap::new(),
            features: BTreeMap::new(),
            mappings: BTreeMap::new(),
            anchors: BTreeMap::new(),
            surface_seams: BTreeMap::new(),
            seam_bases: BTreeMap::new(),
        }
    }
}
pub struct ProjectOutput {
    pub model: WorldModel,
    pub metadata: serde_json::Value,
}

impl ProjectOutput {
    /// Expands a fresh delivery view; persistent inputs and other consumers stay unchanged.
    pub fn scene(&self, revision: u32) -> Result<Scene, String> {
        self.model.scene(revision)
    }
}

impl Session {
    pub fn build_project(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectOutput, Vec<Diagnostic>> {
        self.build_project_impl(project, revision, assets, cancelled, false)
    }

    /// Compose the same saved world with geometry and base finishes for an interactive review.
    pub fn build_project_draft(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectOutput, Vec<Diagnostic>> {
        self.build_project_impl(project, revision, assets, cancelled, true)
    }

    fn build_project_impl(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
        draft: bool,
    ) -> Result<ProjectOutput, Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        if project.schema_version != 1
            || !matches!(project.kind.as_str(), "material" | "geometry" | "world")
            || !matches!(project.target.scope.as_str(), "mesh" | "binding")
        {
            return Err(fail(
                "Unsupported studio project version, kind or target scope.".into(),
            ));
        }
        self.begin_authoring(revision, &project.entry)?;
        let source = project
            .modules
            .get(&project.entry)
            .ok_or_else(|| fail("Project entry source is missing.".into()))?;
        if project.kind == "world" {
            let world = project
                .world
                .as_ref()
                .ok_or_else(|| fail("World project requires its composition settings.".into()))?;
            let mut world = world.clone();
            for (owner, levels) in &project.material_lods {
                world.material_lods.insert(owner.clone(), levels.clone());
            }
            let previous_profile =
                std::mem::replace(&mut self.world_material_profile, project.profile);
            let model = crate::studiospec::authored::build_model(
                self,
                &project.entry,
                source,
                &project.modules,
                &world,
                project.resolution,
                revision,
                assets,
                cancelled,
                draft,
            );
            self.world_material_profile = previous_profile;
            return Ok(ProjectOutput {
                model: model?,
                metadata: serde_json::json!({"items":world.items.len(),"materialAssignments":world.materials.len()}),
            });
        }
        crate::materialspec::program::check_lod_owners(&project.material_lods, &project.modules)
            .map_err(&fail)?;
        if project.is_composed() {
            let prepared = self.prepare_project_model(project, revision, assets, cancelled)?;
            return self.bake_project_assignments(prepared, None, revision, assets, cancelled);
        }
        let mut request = Request {
            kind: project.kind.clone(),
            entry: project.entry.clone(),
            source: source.clone(),
            modules: project.modules.clone(),
            material_lods: project.material_lods.clone(),
            parameters: project.parameters.clone(),
            seed: project.seed,
            resolution: project.resolution,
            inspection: (project.inspection != "final").then(|| project.inspection.clone()),
            mapping: project.mapping,
            domain: project.domain,
            edges: project.edges.clone(),
            gravity: project.gravity,
            profile: project.profile,
            texel_density: project.texel_density,
            planes: project.planes.clone(),
            materials: project.plane_materials.clone(),
            features: project.features.clone(),
            ..Default::default()
        };
        let mut transforms = BTreeMap::<String, [f64; 16]>::new();
        let base = if project.kind == "geometry" {
            None
        } else {
            match project.base.kind.as_str() {
                "swatch" => None,
                "aml" => {
                    let source = project
                        .base
                        .source
                        .as_ref()
                        .ok_or_else(|| fail("Project AML scene is missing.".into()))?;
                    let scene = self
                        .compile(source, revision as u32, &|name| {
                            assets(name).map(|bytes| bytes.to_vec())
                        })
                        .map_err(|error| {
                            vec![Diagnostic {
                                code: error.code.into(),
                                source_name: "scene.aml".into(),
                                line: error.source.line,
                                column: error.source.column,
                                offset: error.source.offset,
                                end: error.source.end,
                                message: error.message.to_string(),
                            }]
                        })?;
                    Some(
                        WorldModel::from_scene_with_limits(scene, self.world_limits)
                            .map_err(&fail)?,
                    )
                }
                "glb" => {
                    let name = project
                        .base
                        .name
                        .as_ref()
                        .ok_or_else(|| fail("Project GLB asset name is missing.".into()))?;
                    let imported = self.build(
                        &Request {
                            kind: "import-glb".into(),
                            entry: name.clone(),
                            ..Default::default()
                        },
                        revision,
                        assets,
                        cancelled,
                    )?;
                    transforms =
                        serde_json::from_value(imported.metadata["receiverTransforms"].clone())
                            .map_err(|e| fail(e.to_string()))?;
                    Some(
                        WorldModel::from_instances_with_limits(imported.model, self.world_limits)
                            .map_err(&fail)?,
                    )
                }
                _ => return Err(fail("Unsupported project base scene.".into())),
            }
        };
        let mut ids = BTreeSet::new();
        if let Some(base) = &base {
            if project.target.enabled {
                let base = base
                    .scene_cancellable(revision as u32, cancelled)
                    .map_err(&fail)?;
                let target = base.manifest.meshes.iter().find(|mesh|mesh.visible && match (&project.target.mesh,&project.target.binding) {
                    (Some(id),_)=>&mesh.id==id,
                    (None,Some(binding))=>mesh.material.as_ref()==Some(binding),
                    _=>true,
                })
                    .ok_or_else(|| {
                        fail("The saved material receiver or binding is missing from the project scene.".into())
                    })?;
                ids = base
                    .manifest
                    .meshes
                    .iter()
                    .filter(|mesh| {
                        mesh.visible
                            && if project.target.scope == "binding" {
                                mesh.material == target.material
                            } else {
                                mesh.id == target.id
                            }
                    })
                    .map(|mesh| mesh.id.clone())
                    .collect();
                // Contacts with the rest of the scene become `contact` features, as in scene projects.
                let touching = ContactScene::new(&base);
                request.receivers = receivers(&base, &ids, &transforms)
                    .into_iter()
                    .map(|mut receiver| {
                        receiver.contacts = touching.contacts(&base, &receiver);
                        receiver
                    })
                    .collect();
            }
        }
        let output = self.build(&request, revision, assets, cancelled)?;
        let model = match base {
            Some(mut base) if project.target.enabled => {
                base.replace_receivers(output.model, ids).map_err(&fail)?;
                base
            }
            Some(base) => base,
            None => WorldModel::from_instances_with_limits(output.model, self.world_limits)
                .map_err(&fail)?,
        };
        if cancelled() {
            return Err(fail("Project authoring cancelled.".into()));
        }
        Ok(ProjectOutput {
            model,
            metadata: output.metadata,
        })
    }
}

pub use superspec_types::limits::{
    MAX_PROJECT_MATERIAL_ASSIGNMENTS as MAX_ASSIGNMENTS, MAX_PROJECT_MODELS as MAX_MODELS,
};

fn valid_identity(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

impl Session {
    /// Composes every project model into one scene, each under its own `<id>/` identities, with
    /// the object-to-world transforms of imported GLB receivers under the same identities.
    pub(super) fn compose_models(
        &mut self,
        project: &Project,
        mut placed_models: PlacedModels,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(WorldModel, BTreeMap<String, [f64; 16]>), Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        let mut seen = BTreeSet::new();
        let mut composed: Option<Scene> = None;
        let mut transforms = BTreeMap::new();
        for model in &project.models {
            if !valid_identity(&model.id) || !seen.insert(model.id.as_str()) {
                return Err(fail(format!(
                    "Model identities are unique, 1-64 characters of letters, digits, '-', '_' or '.': {}.",
                    model.id
                )));
            }
            if cancelled() {
                return Err(fail("Project authoring cancelled.".into()));
            }
            let scene = match model.kind.as_str() {
                "aml" => {
                    let source = model
                        .source
                        .as_ref()
                        .ok_or_else(|| fail(format!("Model {} has no AML scene.", model.id)))?;
                    self.compile(source, revision as u32, &|name| {
                        assets(name).map(|bytes| bytes.to_vec())
                    })
                    .map_err(|error| {
                        vec![Diagnostic {
                            code: error.code.into(),
                            source_name: format!("{}.aml", model.id),
                            line: error.source.line,
                            column: error.source.column,
                            offset: error.source.offset,
                            end: error.source.end,
                            message: error.message.to_string(),
                        }]
                    })?
                }
                "glb" => {
                    let name = model.name.as_ref().ok_or_else(|| {
                        fail(format!("Model {} names no GLB companion.", model.id))
                    })?;
                    let imported = self.build(
                        &Request {
                            kind: "import-glb".into(),
                            entry: name.clone(),
                            ..Default::default()
                        },
                        revision,
                        assets,
                        cancelled,
                    )?;
                    let imported_transforms: BTreeMap<String, [f64; 16]> =
                        serde_json::from_value(imported.metadata["receiverTransforms"].clone())
                            .map_err(|e| fail(e.to_string()))?;
                    for (id, matrix) in imported_transforms {
                        transforms.insert(format!("{}/{id}", model.id), matrix);
                    }
                    WorldModel::from_instances_with_limits(imported.model, self.world_limits)
                        .and_then(|model| model.scene_cancellable(revision as u32, cancelled))
                        .map_err(&fail)?
                }
                "geometry" => {
                    let prefix = format!("{}/", model.id);
                    let (geometry, item_transforms) = placed_models
                        .remove(&model.id)
                        .ok_or_else(|| fail(format!("Missing placement for item {}.", model.id)))?;
                    for (id, matrix) in item_transforms {
                        transforms.insert(format!("{prefix}{id}"), matrix);
                    }
                    WorldModel::from_instances_with_limits(geometry, self.world_limits)
                        .and_then(|model| model.scene_cancellable(revision as u32, cancelled))
                        .map_err(&fail)?
                }
                other => {
                    return Err(fail(format!(
                        "Model {} has unsupported kind {other}; use glb, aml or item.",
                        model.id
                    )));
                }
            };
            let scene = superspec_model::composition::prefixed(scene, &format!("{}/", model.id));
            composed = Some(match composed {
                None => scene,
                Some(base) => superspec_model::composition::append(base, scene).map_err(&fail)?,
            });
        }
        let scene = composed.expect("at least one model");
        Ok((
            WorldModel::from_scene_with_limits(scene, self.world_limits).map_err(&fail)?,
            transforms,
        ))
    }

    /// Resolves the item models of a scene project: generates each one (parts whose geometry
    /// key did not change since the session last placed it are kept), adds the meshes of every
    /// slot the model binds to the material assignment it names, and gives each of those
    /// meshes the named features of its part, so a material can follow a sill, a base, a top
    /// or a joint. `None` for a project without item models, which is used as it is.
    pub(super) fn resolve_items(
        &mut self,
        project: &Project,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(Option<ResolvedItems>, PlacedModels), Vec<Diagnostic>> {
        let mut placements = BTreeMap::new();
        if project.models.is_empty() || project.models.len() > MAX_MODELS {
            return Err(vec![Diagnostic::message(
                &project.entry,
                format!("A scene project composes 1 to {MAX_MODELS} models."),
            )]);
        }
        if !project.models.iter().any(|model| model.kind == "geometry") {
            return Ok((None, placements));
        }
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        let mut resolved = ResolvedItems {
            project: project.clone(),
            metadata: serde_json::Map::new(),
            face_groups: PartReceivers::new(),
        };
        // Per item: its features that reach the scene, and the world bounds of its meshes.
        let mut scene_reach = Vec::new();
        for model in project
            .models
            .iter()
            .filter(|model| model.kind == "geometry")
        {
            if !valid_identity(&model.id) {
                return Err(fail(format!("Invalid model identity {}.", model.id)));
            }
            let prefix = format!("{}/", model.id);
            let mut placed = self.place_item(project, model, &prefix, assets, cancelled)?;
            let item_entry = model.entry.as_deref().unwrap_or_default();
            let assigned: BTreeSet<_> = resolved
                .project
                .materials
                .iter()
                .flat_map(|assignment| assignment.meshes.iter().cloned())
                .collect();
            for (slot, finish) in &placed.materials {
                if model.slots.contains_key(slot) || finish.entry.starts_with("builtin:") {
                    continue;
                }
                let meshes: Vec<_> = placed
                    .slots
                    .iter()
                    .filter(|(_, used)| *used == slot)
                    .map(|(mesh, _)| format!("{prefix}{mesh}"))
                    .filter(|mesh| !assigned.contains(mesh))
                    .collect();
                if meshes.is_empty() {
                    continue;
                }
                if !resolved.project.modules.contains_key(&finish.entry) {
                    let source =
                        superspec_catalog::material_module(&finish.entry).ok_or_else(|| {
                            fail(format!(
                                "{item_entry} slot {slot}: Missing material {}.",
                                finish.entry
                            ))
                        })?;
                    resolved
                        .project
                        .modules
                        .insert(finish.entry.clone(), source.into());
                }
                let digest = Sha256::digest(format!("{prefix}{slot}").as_bytes());
                let id = format!("item-{digest:x}")[..37].to_owned();
                if resolved
                    .project
                    .materials
                    .iter()
                    .any(|assignment| assignment.id == id)
                {
                    return Err(fail(format!(
                        "Item {} slot {slot} conflicts with a project assignment.",
                        model.id
                    )));
                }
                let layers = placed
                    .layers
                    .get(slot)
                    .into_iter()
                    .flatten()
                    .map(super::Layer::from)
                    .collect();
                if let Some(mapping) = finish.mapping {
                    resolved
                        .project
                        .mappings
                        .entry(id.clone())
                        .or_insert(mapping);
                }
                resolved.project.materials.push(MaterialAssignment {
                    id,
                    entry: finish.entry.clone(),
                    parameters: finish.parameters.clone(),
                    seed: finish.seed,
                    meshes,
                    layers,
                });
            }
            for (slot, material) in &model.slots {
                // An item's slots depend on its controls (a seed or a condition can leave a
                // fixture out), so a binding for a slot it does not emit this time is unused.
                if !placed.slots.values().any(|used| used == slot) {
                    continue;
                }
                let base = resolved
                    .project
                    .materials
                    .iter()
                    .position(|assignment| &assignment.id == material)
                    .ok_or_else(|| {
                        fail(format!(
                            "Model {} binds slot {slot} to {material}, which is not a material of the project.",
                            model.id
                        ))
                    })?;
                // A slot the item weathers is its own assignment: the bound material with the
                // item's layers over the material's own, so the base bake is still shared.
                let index = match placed.layers.get(slot).filter(|layers| !layers.is_empty()) {
                    None => base,
                    Some(layers) => {
                        let id = format!("{material}.{}.{slot}", model.id);
                        if !valid_identity(&id) {
                            return Err(fail(format!(
                                "Model {} weathers slot {slot}, whose assignment {id} is not a valid identity.",
                                model.id
                            )));
                        }
                        match resolved.project.materials.iter().position(|a| a.id == id) {
                            Some(index) => index,
                            None => {
                                let mut derived = resolved.project.materials[base].clone();
                                // It is mapped as the material it derives from.
                                if let Some(mapping) =
                                    resolved.project.mappings.get(material).cloned()
                                {
                                    resolved.project.mappings.insert(id.clone(), mapping);
                                }
                                // And baked at its texel density, where it has one of its own.
                                if let Some(density) =
                                    resolved.project.texel_densities.get(material).copied()
                                {
                                    resolved.project.texel_densities.insert(id.clone(), density);
                                }
                                derived.id = id;
                                derived.meshes.clear();
                                derived.layers.extend(layers.iter().map(super::Layer::from));
                                resolved.project.materials.push(derived);
                                resolved.project.materials.len() - 1
                            }
                        }
                    }
                };
                let assignment = &mut resolved.project.materials[index];
                for (mesh, _) in placed.slots.iter().filter(|(_, used)| *used == slot) {
                    let id = format!("{prefix}{mesh}");
                    if !assignment.meshes.contains(&id) {
                        assignment.meshes.push(id);
                    }
                }
            }
            for (slot, density) in &model.slot_densities {
                for (mesh, _) in placed.slots.iter().filter(|(_, used)| *used == slot) {
                    resolved
                        .project
                        .texel_densities
                        .entry(format!("{prefix}{mesh}"))
                        .or_insert(*density);
                }
            }
            // Then what the item itself asks for its slots, under what the project says of a
            // mesh or the model of a slot, and over a material's or the project's density. It
            // reaches each receiver's layout, so every bake of the receiver is keyed by it.
            for (slot, density) in &placed.densities {
                for (mesh, _) in placed.slots.iter().filter(|(_, used)| *used == slot) {
                    resolved
                        .project
                        .texel_densities
                        .entry(format!("{prefix}{mesh}"))
                        .or_insert(*density);
                }
            }
            for instance in &placed.model.instances {
                let Some(seams) = placed.surface_seams.get(&instance.id) else {
                    continue;
                };
                let mesh = format!("{prefix}{}", instance.id);
                if resolved
                    .project
                    .materials
                    .iter()
                    .any(|assignment| assignment.meshes.contains(&mesh))
                {
                    continue;
                }
                let source = instance
                    .material
                    .as_ref()
                    .and_then(|id| placed.model.materials.get(id))
                    .cloned()
                    .unwrap_or_default();
                let digest = Sha256::digest(serde_json::to_vec(&source).unwrap());
                let id = format!("seam-base-{digest:x}")[..50].to_owned();
                if let Some(existing) = resolved
                    .project
                    .materials
                    .iter_mut()
                    .find(|assignment| assignment.id == id)
                {
                    existing.meshes.push(mesh);
                    continue;
                }
                let text = super::surface_seams::plain_base(&source)
                    .map_err(|message| super::surface_seams::diagnostic(&seams[0], message))?;
                let entry = format!("@internal/{id}.material.ts");
                resolved.project.modules.insert(entry.clone(), text);
                resolved
                    .project
                    .mappings
                    .insert(id.clone(), Mapping::Metric);
                resolved.project.seam_bases.insert(id.clone(), source);
                resolved.project.materials.push(MaterialAssignment {
                    id,
                    entry,
                    meshes: vec![mesh],
                    ..Default::default()
                });
            }
            for (mesh, features) in placed.features {
                resolved
                    .project
                    .features
                    .entry(format!("{prefix}{mesh}"))
                    .or_default()
                    .extend(features);
            }
            resolved.project.surface_seams.extend(
                placed
                    .surface_seams
                    .into_iter()
                    .map(|(mesh, seams)| (format!("{prefix}{mesh}"), seams)),
            );
            scene_reach.push((
                model.id.clone(),
                std::mem::take(&mut placed.scene_features),
                std::mem::take(&mut placed.bounds),
            ));
            // Each mesh is anchored to its part's pattern anchor (read by `Mapping::Anchored`),
            // unless the project states an anchor of its own for it.
            for (mesh, anchor) in placed.anchors {
                resolved
                    .project
                    .anchors
                    .entry(format!("{prefix}{mesh}"))
                    .or_insert(super::Anchor {
                        origin: anchor.origin,
                        u: anchor.u,
                        v: anchor.v,
                    });
            }
            // What each placed prototype's slots are bound to, now that the model's slots,
            // layers, mappings and densities are resolved: everything of a shared raster's key
            // that the prototype does not itself fix.
            if !placed.placements.is_empty() {
                let project = &resolved.project;
                let assigned: BTreeMap<&str, &MaterialAssignment> = project
                    .materials
                    .iter()
                    .flat_map(|assignment| {
                        assignment
                            .meshes
                            .iter()
                            .map(move |mesh| (mesh.as_str(), assignment))
                    })
                    .collect();
                for (index, covered) in placed.placements.iter().enumerate() {
                    let mut binding = serde_json::Map::new();
                    let mut assignments = serde_json::Map::new();
                    for (slot, mesh) in covered {
                        let id = format!("{prefix}{mesh}");
                        let Some(assignment) = assigned.get(id.as_str()) else {
                            continue;
                        };
                        let density = project
                            .texel_densities
                            .get(&id)
                            .or_else(|| project.texel_densities.get(&assignment.id))
                            .copied()
                            .or(project.texel_density);
                        binding.entry(slot.clone()).or_insert_with(|| {
                            serde_json::json!({
                                "entry": assignment.entry, "parameters": assignment.parameters,
                                "seed": assignment.seed, "layers": assignment.layers,
                                "mapping": project.mapping_for(assignment),
                                "density": density,
                            })
                        });
                        assignments
                            .entry(slot.clone())
                            .or_insert_with(|| assignment.id.clone().into());
                    }
                    let record = &mut placed.metadata["placements"][index];
                    record["binding"] = binding.into();
                    record["assignments"] = assignments.into();
                }
            }
            resolved.metadata.insert(model.id.clone(), placed.metadata);
            resolved
                .face_groups
                .extend(placed.face_groups.into_iter().map(|(owner, meshes)| {
                    (
                        format!("{prefix}{owner}"),
                        meshes
                            .into_iter()
                            .map(|mesh| format!("{prefix}{mesh}"))
                            .collect(),
                    )
                }));
            placements.insert(model.id.clone(), (placed.model, placed.transforms));
        }
        // Features of scene reach: the receivers of every other item that come near enough are
        // given them (an item's own receivers have them already, by its item reach).
        if scene_reach
            .iter()
            .any(|(_, features, _)| !features.is_empty())
        {
            for (id, _, bounds) in &scene_reach {
                let others: Vec<super::item::Reaching> = scene_reach
                    .iter()
                    .filter(|(other, _, _)| other != id)
                    .flat_map(|(_, features, _)| features.iter().cloned())
                    .collect();
                let mut dropped = 0;
                for (mesh, bounds) in bounds {
                    let (near, left) = super::item::reached(&others, None, bounds);
                    dropped += left;
                    if !near.is_empty() {
                        resolved
                            .project
                            .features
                            .entry(format!("{id}/{mesh}"))
                            .or_default()
                            .extend(near);
                    }
                }
                if let Some(metadata) = resolved.metadata.get_mut(id) {
                    metadata["sceneReachDropped"] = dropped.into();
                }
            }
        }
        if !resolved.project.surface_seams.is_empty() {
            let project = &mut resolved.project;
            let mut separate = Vec::new();
            for assignment in &mut project.materials {
                let meshes: Vec<_> = assignment
                    .meshes
                    .iter()
                    .filter(|id| project.surface_seams.contains_key(*id))
                    .cloned()
                    .collect();
                if meshes.is_empty() {
                    continue;
                }
                if meshes.len() == assignment.meshes.len() {
                    assignment.layers.insert(0, super::surface_seams::layer());
                } else {
                    let mut with_seams = assignment.clone();
                    assignment
                        .meshes
                        .retain(|id| !project.surface_seams.contains_key(id));
                    let digest = Sha256::digest(assignment.id.as_bytes());
                    with_seams.id = format!("seams-{digest:x}")[..46].to_owned();
                    with_seams.meshes = meshes;
                    with_seams.layers.insert(0, super::surface_seams::layer());
                    if let Some(mapping) = project.mappings.get(&assignment.id).copied() {
                        project.mappings.insert(with_seams.id.clone(), mapping);
                    }
                    if let Some(density) = project.texel_densities.get(&assignment.id).copied() {
                        project
                            .texel_densities
                            .insert(with_seams.id.clone(), density);
                    }
                    separate.push(with_seams);
                }
            }
            project.materials.extend(separate);
            project.modules.insert(
                super::surface_seams::ENTRY.into(),
                super::surface_seams::layer_source(super::surface_seams::ENTRY)
                    .unwrap()
                    .into(),
            );
        }
        Ok((Some(resolved), placements))
    }

    /// Builds a multi-model, multi-material project: the composed models, then each material
    /// baked onto its own meshes in order. A material without meshes is still compiled, so its
    /// diagnostics and parameters are reported while it waits to be applied.
    /// Bake the original material assignments of a prepared project. An offline publisher
    /// can keep receiver maps it already owns and assemble pages from the other receivers.
    pub fn bake_prepared_project(
        &mut self,
        prepared: PreparedProject,
        keep: &BTreeSet<String>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectOutput, Vec<Diagnostic>> {
        self.bake_project_assignments(prepared, Some(keep), revision, assets, cancelled)
    }

    fn bake_project_assignments(
        &mut self,
        prepared: PreparedProject,
        keep: Option<&BTreeSet<String>>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectOutput, Vec<Diagnostic>> {
        let PreparedProject {
            project,
            items,
            mut model,
            scene,
            transforms,
            touching,
            part_edges,
            part_receivers,
        } = prepared;
        let project = &project;
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        let visible: BTreeSet<&str> = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.visible)
            .map(|mesh| mesh.id.as_str())
            .collect();
        let mut identities = BTreeSet::new();
        let mut claimed = BTreeSet::new();
        let mut materials = serde_json::Map::new();
        let mut distributed = None;
        for assignment in &project.materials {
            if !valid_identity(&assignment.id) || !identities.insert(assignment.id.as_str()) {
                return Err(fail(format!(
                    "Material identities are unique, 1-64 characters of letters, digits, '-', '_' or '.': {}.",
                    assignment.id
                )));
            }
            let source = project.modules.get(&assignment.entry).ok_or_else(|| {
                fail(format!(
                    "Material {} uses missing module {}.",
                    assignment.id, assignment.entry
                ))
            })?;
            for mesh in &assignment.meshes {
                if !visible.contains(mesh.as_str()) {
                    return Err(fail(format!(
                        "Material {} names mesh {mesh}, which is not a visible mesh of the project's models.",
                        assignment.id
                    )));
                }
                if !claimed.insert(mesh.as_str()) {
                    return Err(fail(format!(
                        "Mesh {mesh} is assigned more than one material."
                    )));
                }
            }
            if cancelled() {
                return Err(fail("Project authoring cancelled.".into()));
            }
            let ids: BTreeSet<String> = assignment
                .meshes
                .iter()
                .filter(|mesh| keep.is_none_or(|keep| !keep.contains(*mesh)))
                .cloned()
                .collect();
            let part_edges = part_edges
                .get_or_init(|| super::receiver::shared_part_edges(&scene, &part_receivers));
            let mut request = material_request(
                project,
                assignment,
                source,
                // Contacts with the rest of the composed scene become `contact` features.
                receivers(&scene, &ids, &transforms)
                    .into_iter()
                    .map(|mut receiver| {
                        receiver.contacts = touching
                            .get_or_init(|| ContactScene::new(&scene))
                            .contacts_with_part(&scene, &receiver, part_edges.get(&receiver.id));
                        receiver
                    })
                    .collect(),
            );
            request.part_edges = ids
                .iter()
                .filter_map(|id| Some((id.clone(), part_edges.get(id)?.edges.clone())))
                .collect();
            if ids.is_empty() {
                let program = self.program(&request)?;
                let mut metadata = serde_json::to_value(program.metadata()).unwrap();
                metadata["mapping"] = serde_json::to_value(request.mapping).unwrap();
                materials.insert(assignment.id.clone(), metadata);
                continue;
            }
            let mut replace = ids;
            if self.page_materials && request.profile != super::Profile::Preview {
                let mut staged = model
                    .scene_cancellable(revision as u32, cancelled)
                    .map_err(&fail)?;
                self.page_world_material(&mut staged, &mut request, cancelled)?;
                if !request.page_contexts.is_empty() {
                    model = WorldModel::from_scene_with_limits(staged, self.world_limits)
                        .map_err(&fail)?;
                    replace = request
                        .receivers
                        .iter()
                        .map(|receiver| receiver.id.clone())
                        .collect();
                }
            }
            let bake = if request.page_contexts.is_empty() {
                self.build_request(&request, revision, assets, cancelled, keep.is_some())
            } else {
                self.build_bound_material(&request, revision, assets, cancelled)
            };
            let mut output = match bake {
                Ok(output) => output,
                // A bake handed to other sessions: go on, so one build reports every such bake
                // of the project and the host can have them all evaluated before it builds again.
                Err(stopped) if stopped.iter().all(|d| d.code == "BAKE_PENDING") => {
                    distributed = Some(stopped);
                    continue;
                }
                Err(failed) => return Err(failed),
            };
            if let Some(flags) = project.seam_bases.get(&assignment.id) {
                super::surface_seams::preserve_pbr_flags(&mut output.model, flags);
            }
            model
                .replace_receivers(output.model, replace)
                .map_err(&fail)?;
            materials.insert(assignment.id.clone(), output.metadata);
        }
        if let Some(stopped) = distributed {
            return Err(stopped);
        }
        if cancelled() {
            return Err(fail("Project authoring cancelled.".into()));
        }
        let meshes: Vec<&str> = visible.into_iter().collect();
        let mut metadata = serde_json::json!({
            "materials": materials,
            "meshes": meshes,
            "receiverTransforms": transforms,
        });
        if let Some(items) = items {
            metadata["items"] = serde_json::Value::Object(items);
            metadata["bindings"] = bindings(project);
        }
        Ok(ProjectOutput { model, metadata })
    }
}

/// The bake request of one material assignment of a scene project over `receivers`: what
/// `build_project` bakes, and what a layout or field bake of the same project must describe.
pub(super) fn material_request(
    project: &Project,
    assignment: &MaterialAssignment,
    source: &str,
    receivers: Vec<Receiver>,
) -> Request {
    // The CPU bake samples named features and resolves pattern anchors for this assignment.
    request_with(
        project,
        assignment,
        source,
        receivers,
        project.features.clone(),
        project.anchors.clone(),
        project.texel_densities.clone(),
    )
}

/// [`material_request`] over one receiver alone, with that receiver's named features and
/// pattern anchor and no other mesh's: a bake or a layout reads them by the receiver's own
/// identity, so the request describes the same bake. A host that bakes a scene's receivers one
/// at a time (field bakes) would otherwise copy every mesh's features for each of them.
pub(super) fn receiver_request(
    project: &Project,
    assignment: &MaterialAssignment,
    source: &str,
    receiver: Receiver,
) -> Request {
    let features = project
        .features
        .get_key_value(&receiver.id)
        .map(|(id, features)| (id.clone(), features.clone()))
        .into_iter()
        .collect();
    let anchors = project
        .anchors
        .get_key_value(&receiver.id)
        .map(|(id, anchor)| (id.clone(), *anchor))
        .into_iter()
        .collect();
    let densities = project
        .texel_densities
        .get_key_value(&receiver.id)
        .map(|(id, density)| (id.clone(), *density))
        .into_iter()
        .collect();
    request_with(
        project,
        assignment,
        source,
        vec![receiver],
        features,
        anchors,
        densities,
    )
}

fn request_with(
    project: &Project,
    assignment: &MaterialAssignment,
    source: &str,
    receivers: Vec<Receiver>,
    features: BTreeMap<String, Vec<crate::materialspec::program::NamedFeature>>,
    anchors: BTreeMap<String, super::Anchor>,
    densities: BTreeMap<String, f64>,
) -> Request {
    // What the project binds to these receivers: their planes and named features.
    let of = |receiver: &Receiver| receiver.id.clone();
    let planes: BTreeMap<_, _> = receivers
        .iter()
        .filter_map(|receiver| Some((of(receiver), project.planes.get(&receiver.id)?.clone())))
        .collect();
    let surface_seams = receivers
        .iter()
        .filter_map(|receiver| {
            Some((
                of(receiver),
                project.surface_seams.get(&receiver.id)?.clone(),
            ))
        })
        .collect();
    Request {
        kind: "material".into(),
        entry: assignment.entry.clone(),
        source: source.to_owned(),
        modules: project.modules.clone(),
        material_lods: project.material_lods.clone(),
        parameters: assignment.parameters.clone(),
        seed: assignment.seed,
        inspection: (project.inspection != "final").then(|| project.inspection.clone()),
        edges: project.edges.clone(),
        texel_densities: densities,
        receivers,
        anchors,
        materials: if planes.is_empty() {
            BTreeMap::new()
        } else {
            project.plane_materials.clone()
        },
        planes,
        features,
        surface_seams,
        layers: assignment.layers.clone(),
        ..layout_settings(project, assignment)
    }
}

/// Only chart sizing and mapping. The caller supplies receiver overrides where needed.
pub(super) fn layout_settings(project: &Project, assignment: &MaterialAssignment) -> Request {
    Request {
        resolution: project.resolution,
        mapping: project.mapping_for(assignment),
        domain: project.domain,
        gravity: project.gravity,
        profile: project.profile,
        texel_density: project
            .texel_densities
            .get(&assignment.id)
            .copied()
            .or(project.texel_density),
        ..Default::default()
    }
}

fn glsl_plan(
    program: &crate::materialspec::program::Program,
    target: ShaderTarget,
) -> Result<crate::materialspec::program::Shader, String> {
    if target == ShaderTarget::GlslAtlas {
        program.atlas_shader_plan()
    } else {
        program.shader_plan()
    }
}

impl Session {
    /// A layered slot's layers for a renderer that composes them itself (the GPU preview's pass
    /// graph), lowest first: each layer's program as a shader plan in which every
    /// `base.<channel>` input is a CPU field (`below.<channel>`) the renderer binds to the
    /// texture of that channel beneath, with the seed values, the features it follows and the
    /// material each of those inputs reads (`stack.base`, `stack.1`, ...). Also the material
    /// each channel of the result comes from.
    fn layer_shaders(
        assignment: &MaterialAssignment,
        stack: &CheckedLayerStack,
        target: ShaderTarget,
    ) -> Result<(serde_json::Value, serde_json::Value), Vec<Diagnostic>> {
        use crate::materialspec::program::{self as program, seed_value};
        let mut layers = Vec::with_capacity(assignment.layers.len());
        for (k, layer) in assignment.layers.iter().enumerate() {
            let id = format!("stack.{}", k + 1);
            let program = &stack.programs[k + 1];
            let reads = &stack.reads[&id];
            let shader = program
                .shader()
                .map_err(|message| vec![Diagnostic::message(&layer.entry, message)])?;
            let seeds = |names: Vec<&str>| -> Vec<u32> {
                names
                    .into_iter()
                    .map(|name| seed_value(layer.seed, name))
                    .collect()
            };

            let mut entry = serde_json::json!({
                "id": id,
                "entry": layer.entry,
                "parameters": layer.parameters,
                "follow": layer.follow,
                "reads": reads.iter().map(|(input, (producer, _))| (input, producer)).collect::<BTreeMap<_, _>>(),
                "metadata": program.metadata(),
                "seedValues": seeds(shader.seeds.iter().map(|seed| seed.name.as_str()).collect()),
            });
            match glsl_plan(&program, target) {
                Ok(plan) => {
                    let values = seeds(plan.seeds.iter().map(|seed| seed.name.as_str()).collect());
                    entry["plan"] = serde_json::json!({ "seedValues": values, "shader": plan });
                }
                Err(reason) => entry["planError"] = serde_json::json!(reason),
            }
            entry["shader"] = serde_json::to_value(&shader).unwrap();
            if target == ShaderTarget::Wgsl {
                let bound_below = reads.keys().cloned().collect();
                match program.wgsl_layer_entry(&bound_below, None) {
                    Ok(shader) => {
                        let seeds = shader
                            .inputs
                            .iter()
                            .filter_map(|input| {
                                let program::WgslInput::Seed { name, .. } = input else {
                                    return None;
                                };
                                Some((name, seed_value(layer.seed, name)))
                            })
                            .collect::<BTreeMap<_, _>>();
                        entry["wgsl"] = serde_json::json!({ "shader": shader, "seeds": seeds });
                    }
                    Err(error) => entry["wgslError"] = serde_json::json!(error.to_string()),
                }
            }
            layers.push(entry);
        }
        Ok((
            serde_json::Value::Array(layers),
            serde_json::to_value(&stack.channels).unwrap(),
        ))
    }
}

/// At most this many features of a receiver reach a preview shader, which visits every one of
/// them per pixel; the sharpest creases and the open edges are kept.
pub const PREVIEW_FEATURES: usize = 1024;

/// A receiver's features as a preview shader reads them, twelve numbers each (see
/// [`Session::shade_project`]): its derived creases, open edges and contacts (the receiver's
/// `contacts` must be found), then its named features that `names` (a shader's
/// `named_features`) queries, with kind 5 plus the name's place in `names`. A shader that follows
/// (`follow`, a layer's own name to the receiver's) sees a receiver's feature by the name it
/// follows it as, and the receiver's other names as they are, as a CPU bake renames them.
fn preview_features(
    receiver: &Receiver,
    found: &[crate::materialspec::program::Feature],
    named: Option<&[crate::materialspec::program::NamedFeature]>,
    names: &[String],
    follow: &BTreeMap<String, crate::materialspec::program::Follow>,
) -> Vec<f64> {
    let mut features = Vec::new();
    use crate::materialspec::program::FeatureKind as Kind;
    for feature in found {
        let kind = match feature.kind {
            Kind::Convex => 0.,
            Kind::Concave => 1.,
            Kind::Boundary => 2.,
            Kind::Seam => 3.,
            Kind::Contact => 4.,
            // Derived features are never named.
            Kind::Named => continue,
        };
        let normal = feature.normal.unwrap_or([0.; 3]);
        features.extend(feature.start);
        features.push(kind);
        features.extend(feature.end);
        features.push(feature.angle);
        features.extend(normal);
        features.push(f64::from(u8::from(feature.normal.is_some())));
    }
    for contact in receiver.contacts.iter().take(PREVIEW_FEATURES / 2) {
        features.extend(contact.start);
        features.push(4.);
        features.extend(contact.end);
        features.extend([0., 0., 0., 0., 0.]);
    }
    for feature in named.into_iter().flatten() {
        // The names the shader sees this feature by: a name that follows several features
        // holds the segments of them all, under its one kind.
        for seen in crate::materialspec::program::followed_names(&feature.name, follow) {
            let Some(place) = names.iter().position(|name| name == seen) else {
                continue;
            };
            let last = feature
                .points
                .first()
                .filter(|_| feature.closed && feature.points.len() > 2);
            let ends = feature.points.iter().skip(1).chain(last);
            for (start, end) in feature.points.iter().zip(ends) {
                features.extend(start);
                features.push(5. + place as f64);
                features.extend(end);
                features.extend([0., 0., 0., 0., 0.]);
            }
        }
    }
    features
}

impl Session {
    /// Describes a multi-model, multi-material project for a renderer that evaluates materials
    /// itself: the composed models without any bake, and for each material its program as a
    /// preview shader (see `materialspec::program::Shader`) with the values of its named seeds.
    /// Each assigned mesh lists its material, world bounds and, when the program queries them,
    /// its receiver features as twelve numbers each: start and kind (0 convex, 1 concave,
    /// 2 boundary, 3 seam, 4 contact), end and angle in degrees, middle normal and whether it has
    /// one. Nothing is baked, so this answers in the time it takes to compile the recipes.
    pub fn shade_project(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectOutput, Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        if !project.is_composed() {
            return Err(fail("Shader previews require a composed project.".into()));
        }
        let prepared = self.prepare_project(project, revision, assets, cancelled)?;
        let metadata = self.shade_prepared(&prepared, cancelled)?;
        Ok(ProjectOutput {
            model: prepared.model,
            metadata,
        })
    }

    /// [`Session::shade_project`]'s description of a prepared project
    /// ([`Session::prepare_project`]); the composed models are the prepared project's.
    pub fn shade_prepared(
        &mut self,
        prepared: &super::PreparedProject,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<serde_json::Value, Vec<Diagnostic>> {
        self.shade_prepared_for_target(prepared, ShaderTarget::default(), None, cancelled)
    }

    /// Describe the same shaders and receivers while allowing a binary transport
    /// to replace each feature array by a handle to its exact source values.
    pub fn shade_prepared_with_features(
        &mut self,
        prepared: &super::PreparedProject,
        feature_data: &mut dyn FnMut(&[f64]) -> serde_json::Value,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<serde_json::Value, Vec<Diagnostic>> {
        self.shade_prepared_for_target(
            prepared,
            ShaderTarget::default(),
            Some(feature_data),
            cancelled,
        )
    }

    /// Describe a prepared project and include shader records for the requested backend.
    pub fn shade_prepared_for_target(
        &mut self,
        prepared: &super::PreparedProject,
        target: ShaderTarget,
        feature_data: Option<&mut dyn FnMut(&[f64]) -> serde_json::Value>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<serde_json::Value, Vec<Diagnostic>> {
        self.shade_prepared_for_receivers(prepared, target, &[], feature_data, cancelled)
    }

    /// Describe both the ordinary receivers and any authored root-material batches.
    pub fn shade_prepared_for_receivers(
        &mut self,
        prepared: &super::PreparedProject,
        target: ShaderTarget,
        batches: &[superspec_model::batches::ProjectBatch],
        feature_data: Option<&mut dyn FnMut(&[f64]) -> serde_json::Value>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<serde_json::Value, Vec<Diagnostic>> {
        use superspec_types::batch::{FoliageFamily, FoliageProfile, attribute};
        let mut painted_roots = BTreeSet::new();
        let mut lit_roots = BTreeSet::new();
        let mut leaf_roots = BTreeSet::new();
        let mut painted_surfaces = BTreeSet::new();
        for batch in batches
            .iter()
            .map(|record| &record.batch)
            .filter(|batch| batch.visible)
        {
            let Some(foliage) = &batch.foliage else {
                continue;
            };
            let Some(material) = foliage.material.as_deref() else {
                continue;
            };
            match (foliage.family, foliage.profile) {
                (FoliageFamily::Grass, FoliageProfile::Painted) => painted_roots.insert(material),
                (FoliageFamily::Grass, FoliageProfile::Lit) => lit_roots.insert(material),
                (FoliageFamily::Leaves, FoliageProfile::Painted)
                    if foliage.mass.is_none()
                        && !batch.vectors.contains_key(attribute::OPENNESS) =>
                {
                    leaf_roots.insert(material)
                }
                (FoliageFamily::Hull, FoliageProfile::Painted) if foliage.mass.is_none() => {
                    painted_surfaces.insert(material)
                }
                _ => false,
            };
        }
        let mut inline = |values: &[f64]| serde_json::json!(values);
        let feature_data = feature_data.unwrap_or(&mut inline);
        let super::PreparedProject {
            project,
            items,
            scene,
            transforms,
            touching,
            ..
        } = prepared;
        let items = items.as_ref();
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        if !project.surface_seams.is_empty() {
            let mut message =
                Diagnostic::message(&project.entry, "This preview uses baked surface seams.");
            message.code = "SEAM_PREVIEW_BAKE".into();
            return Err(vec![message]);
        }
        if !project.is_composed() {
            return Err(fail("Shader previews require a composed project.".into()));
        }
        let visible: BTreeSet<&str> = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.visible)
            .map(|mesh| mesh.id.as_str())
            .collect();
        let mut materials = serde_json::Map::new();
        let mut meshes = serde_json::Map::new();
        for assignment in &project.materials {
            let source = project.modules.get(&assignment.entry).ok_or_else(|| {
                fail(format!(
                    "Material {} uses missing module {}.",
                    assignment.id, assignment.entry
                ))
            })?;
            let program = self.program(&Request {
                kind: "material".into(),
                entry: assignment.entry.clone(),
                source: source.clone(),
                modules: project.modules.clone(),
                ..Default::default()
            })?;
            let shader = program.shader().map_err(&fail)?;
            let mut metadata = serde_json::to_value(program.metadata()).unwrap();
            metadata["mapping"] = serde_json::to_value(project.mapping_for(assignment)).unwrap();
            metadata["seedValues"] = shader
                .seeds
                .iter()
                .map(|seed| crate::materialspec::program::seed_value(assignment.seed, &seed.name))
                .collect();
            let wants_features = shader.features;
            // A program with CPU-only operations (runoff, zones) or external planes also gets a
            // plan: a shader that reads the CPU-baked fields as textures, with its own seeds (it
            // holds less of the program).
            if target == ShaderTarget::GlslAtlas
                || program.metadata().required_inputs.iter().any(|input| {
                    input == "edges" || input == "zones" || input.starts_with("plane:")
                })
            {
                match glsl_plan(&program, target) {
                    Ok(plan) if !plan.cpu_fields.is_empty() => {
                        let seeds: Vec<_> = plan
                            .seeds
                            .iter()
                            .map(|seed| {
                                crate::materialspec::program::seed_value(
                                    assignment.seed,
                                    &seed.name,
                                )
                            })
                            .collect();
                        metadata["plan"] =
                            serde_json::json!({ "shader": plan, "seedValues": seeds });
                    }
                    Ok(_) => {}
                    Err(reason) => metadata["planError"] = serde_json::json!(reason),
                }
            }
            metadata["shader"] = serde_json::to_value(shader).unwrap();
            if target == ShaderTarget::Wgsl {
                if assignment.layers.is_empty() {
                    let wire = |shader| WgslPlan {
                        seeds: crate::materialspec::program::wgsl_seed_values(
                            &shader,
                            assignment.seed,
                        ),
                        shader,
                    };
                    if painted_roots.contains(assignment.id.as_str())
                        || leaf_roots.contains(assignment.id.as_str())
                    {
                        match program.wgsl_root_shader() {
                            Ok(shader) => metadata["wgslRoot"] = serde_json::json!(wire(shader)),
                            Err(error) => {
                                metadata["wgslRootError"] = serde_json::json!(error.to_string())
                            }
                        }
                    }
                    if lit_roots.contains(assignment.id.as_str()) {
                        match program.wgsl_root_base_color_shader() {
                            Ok(shader) => {
                                metadata["wgslRootBaseColor"] = serde_json::json!(wire(shader))
                            }
                            Err(error) => {
                                metadata["wgslRootBaseColorError"] =
                                    serde_json::json!(error.to_string())
                            }
                        }
                    }
                    if painted_surfaces.contains(assignment.id.as_str()) {
                        match program.wgsl_surface_paint_shader() {
                            Ok(shader) => {
                                metadata["wgslSurfacePaint"] = serde_json::json!(wire(shader))
                            }
                            Err(error) => {
                                metadata["wgslSurfacePaintError"] =
                                    serde_json::json!(error.to_string())
                            }
                        }
                    }
                    if !(painted_roots.is_empty() && lit_roots.is_empty())
                        && assignment
                            .meshes
                            .iter()
                            .any(|name| visible.contains(name.as_str()))
                    {
                        match program.wgsl_base_color_shader() {
                            Ok(shader) => {
                                metadata["wgslBaseColor"] = serde_json::json!(wire(shader))
                            }
                            Err(error) => {
                                metadata["wgslBaseColorError"] =
                                    serde_json::json!(error.to_string())
                            }
                        }
                    }
                    match program.wgsl_shader() {
                        Ok(shader) => {
                            let seeds = crate::materialspec::program::wgsl_seed_values(
                                &shader,
                                assignment.seed,
                            );
                            if !seeds.is_empty() {
                                metadata["wgslSeeds"] = serde_json::json!(seeds);
                            }
                            metadata["wgsl"] = serde_json::json!(shader);
                        }
                        Err(reason) => {
                            metadata["wgslError"] = serde_json::json!(reason.to_string())
                        }
                    }
                    if metadata.get("plan").is_some() {
                        match program.wgsl_shader_plan() {
                            Ok(shader) => {
                                metadata["wgslPlan"] = serde_json::json!(WgslPlan {
                                    seeds: crate::materialspec::program::wgsl_seed_values(
                                        &shader,
                                        assignment.seed
                                    ),
                                    shader,
                                })
                            }
                            Err(reason) => {
                                metadata["wgslPlanError"] = serde_json::json!(reason.to_string())
                            }
                        }
                    }
                } else {
                    metadata["wgslError"] = serde_json::json!(format!(
                        "{}: WGSL preview does not yet bind layered materials.",
                        assignment.entry
                    ));
                    if painted_roots.contains(assignment.id.as_str())
                        || leaf_roots.contains(assignment.id.as_str())
                    {
                        metadata["wgslRootError"] = metadata["wgslError"].clone();
                    }
                    if lit_roots.contains(assignment.id.as_str()) {
                        metadata["wgslRootBaseColorError"] = metadata["wgslError"].clone();
                    }
                    if painted_surfaces.contains(assignment.id.as_str()) {
                        metadata["wgslSurfacePaintError"] = metadata["wgslError"].clone();
                    }
                }
            }
            // What each layer's shader queries of a receiver: whether it reads derived features,
            // the named features it reads, and which of the receiver's names it follows.
            let mut layer_queries: Vec<(
                bool,
                Vec<String>,
                BTreeMap<String, crate::materialspec::program::Follow>,
            )> = Vec::new();
            // And the zone names each layer's shader queries, in their kinds' order.
            let mut layer_zones: Vec<Vec<String>> = Vec::new();
            let base_zones = program.metadata().zones.clone();
            if !assignment.layers.is_empty() {
                // A slot its bake would refuse is refused here too, with the same diagnostics.
                // Layer declarations and their parameters can be checked before any receiver is shaped.
                let stack = self
                    .check_layered(&request_with(
                        project,
                        assignment,
                        source,
                        Vec::new(),
                        BTreeMap::new(),
                        BTreeMap::new(),
                        BTreeMap::new(),
                    ))?
                    .expect("layer stack checked for its nonempty layers");
                let (layers, channels) = Self::layer_shaders(assignment, &stack, target)?;
                for (layer, described) in assignment
                    .layers
                    .iter()
                    .zip(layers.as_array().into_iter().flatten())
                {
                    // The plan is what a GPU host bakes; its queries are the program's.
                    let shader = if matches!(target, ShaderTarget::GlslAtlas | ShaderTarget::Wgsl) {
                        // Receiver queries follow original expressions across staged and live shader plans.
                        &described["shader"]
                    } else {
                        described
                            .get("plan")
                            .map_or(&described["shader"], |plan| &plan["shader"])
                    };
                    let names = shader["namedFeatures"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|name| name.as_str().map(str::to_owned))
                        .collect();
                    layer_queries.push((
                        shader["features"].as_bool().unwrap_or(false),
                        names,
                        layer.follow.clone(),
                    ));
                    layer_zones.push(
                        shader["zones"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|name| name.as_str().map(str::to_owned))
                            .collect(),
                    );
                }
                if target == ShaderTarget::Wgsl {
                    match linked_stack(assignment, &stack, &layers) {
                        Ok(plan) => {
                            metadata["wgslStackBase"] = serde_json::json!(plan.base);
                            if let Some(relief) = plan.relief {
                                metadata["wgslStackRelief"] = serde_json::json!(relief);
                            }
                            if let Some(mask) = plan.shadow_mask {
                                metadata["wgslStackShadowMask"] = serde_json::json!(mask);
                            }
                            metadata
                                .as_object_mut()
                                .expect("material metadata")
                                .remove("wgslError");
                        }
                        Err(reason) => metadata["wgslError"] = serde_json::json!(reason),
                    }
                }
                metadata["layers"] = layers;
                metadata["channels"] = channels;
            }
            materials.insert(assignment.id.clone(), metadata);
            let ids: BTreeSet<String> = assignment.meshes.iter().cloned().collect();
            if let Some(missing) = ids.iter().find(|id| !visible.contains(id.as_str())) {
                return Err(fail(format!(
                    "Material {} names mesh {missing}, which is not a visible mesh of the project's models.",
                    assignment.id
                )));
            }
            for mut receiver in receivers(scene, &ids, transforms) {
                if cancelled() {
                    return Err(fail("Project authoring cancelled.".into()));
                }
                let mut low = [f64::INFINITY; 3];
                let mut high = [f64::NEG_INFINITY; 3];
                for point in receiver.positions.chunks_exact(3) {
                    for axis in 0..3 {
                        low[axis] = low[axis].min(point[axis]);
                        high[axis] = high[axis].max(point[axis]);
                    }
                }
                let mut derived = Vec::new();
                if wants_features || layer_queries.iter().any(|(derived, _, _)| *derived) {
                    let part = prepared.part_edges().get(&receiver.id);
                    derived = crate::materialspec::program::receiver_features(
                        &receiver.positions,
                        &receiver.indices,
                    );
                    receiver.contacts = touching
                        .get_or_init(|| ContactScene::new(scene))
                        .contacts_for(scene, &receiver.id, &derived, part);
                    if let Some(part) = part {
                        apply_part_edges(&mut derived, &part.edges);
                    }
                    // Every layer samples the same sharpest creases. Contact order stays the
                    // receiver's original edge order, before this stable sort.
                    derived.sort_by(|a, b| b.angle.total_cmp(&a.angle));
                    derived.truncate(
                        PREVIEW_FEATURES - receiver.contacts.len().min(PREVIEW_FEATURES / 2),
                    );
                }
                let named = project.features.get(&receiver.id).map(Vec::as_slice);
                let features = if wants_features {
                    preview_features(
                        &receiver,
                        &derived,
                        named,
                        &program.metadata().named_features,
                        &BTreeMap::new(),
                    )
                } else {
                    Vec::new()
                };
                let mut entry = serde_json::json!({
                    "material": assignment.id, "boundsMin": low, "boundsMax": high, "features": feature_data(&features),
                    "objectToWorld": receiver.object_to_world,
                });
                if !layer_queries.is_empty() {
                    // Each layer of the slot queries the receiver's features by its own names
                    // (and follows the slot's): a GPU host binds these to that layer's shader.
                    entry["layerFeatures"] = layer_queries
                        .iter()
                        .map(|(reads_features, names, follow)| {
                            if *reads_features {
                                feature_data(&preview_features(
                                    &receiver, &derived, named, names, follow,
                                ))
                            } else {
                                feature_data(&[])
                            }
                        })
                        .collect();
                }
                // The receiver's zones as each shader that queries them reads them: only the
                // segments whose zones can reach the receiver's box, so a bake's per-texel loop
                // visits a few (`materialspec::program::pack`).
                let zones = |names: &[String],
                             follow: &BTreeMap<String, crate::materialspec::program::Follow>| {
                    let (rows, count) = crate::materialspec::program::pack_zones(
                        named.unwrap_or(&[]),
                        names,
                        follow,
                        [low, high],
                    );
                    serde_json::json!({"rows": rows, "count": count})
                };
                if !base_zones.is_empty() {
                    entry["zones"] = zones(&base_zones, &BTreeMap::new());
                }
                if layer_zones.iter().any(|names| !names.is_empty()) {
                    entry["layerZones"] = layer_zones
                        .iter()
                        .zip(&layer_queries)
                        .map(|(names, (_, _, follow))| {
                            if names.is_empty() {
                                serde_json::Value::Null
                            } else {
                                zones(names, follow)
                            }
                        })
                        .collect();
                }
                meshes.insert(receiver.id.clone(), entry);
            }
        }
        let ids: Vec<&str> = visible.into_iter().collect();
        let mut metadata = serde_json::json!({
            "meshes": ids,
            "gravity": project.gravity,
            "domain": project.domain,
        });
        metadata["materials"] = serde_json::Value::Object(materials);
        metadata["shading"] = serde_json::Value::Object(meshes);
        if let Some(items) = items {
            metadata["items"] = serde_json::Value::Object(items.clone());
            metadata["bindings"] = bindings(project);
        }
        Ok(metadata)
    }
}

/// The material each assigned mesh of a (resolved) project shows, by mesh identity: with item
/// models, the assignments a host wrote plus the meshes of the slots the items bind.
fn bindings(project: &Project) -> serde_json::Value {
    project
        .materials
        .iter()
        .flat_map(|assignment| {
            assignment
                .meshes
                .iter()
                .map(|mesh| (mesh.clone(), serde_json::Value::from(assignment.id.clone())))
        })
        .collect::<serde_json::Map<_, _>>()
        .into()
}

/// Points this close to another surface, in meters, touch it.
pub const CONTACT_TOLERANCE: f64 = 0.001;

fn closest_on_triangle(p: [f64; 3], a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> [f64; 3] {
    let sub = |u: [f64; 3], v: [f64; 3]| [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    let dot = |u: [f64; 3], v: [f64; 3]| u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    let at = |s: f64, t: f64| std::array::from_fn(|i| a[i] + (b[i] - a[i]) * s + (c[i] - a[i]) * t);
    // Real-Time Collision Detection 5.1.5: regions of the triangle's Voronoi diagram.
    let (ab, ac, ap) = (sub(b, a), sub(c, a), sub(p, a));
    let (d1, d2) = (dot(ab, ap), dot(ac, ap));
    if d1 <= 0. && d2 <= 0. {
        return a;
    }
    let bp = sub(p, b);
    let (d3, d4) = (dot(ab, bp), dot(ac, bp));
    if d3 >= 0. && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0. && d1 >= 0. && d3 <= 0. {
        return at(d1 / (d1 - d3), 0.);
    }
    let cp = sub(p, c);
    let (d5, d6) = (dot(ab, cp), dot(ac, cp));
    if d6 >= 0. && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0. && d2 >= 0. && d6 <= 0. {
        return at(0., d2 / (d2 - d6));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0. && d4 - d3 >= 0. && d5 - d6 >= 0. {
        let w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return std::array::from_fn(|i| b[i] + (c[i] - b[i]) * w);
    }
    let denominator = 1. / (va + vb + vc);
    at(vb * denominator, vc * denominator)
}

/// A scene prepared for finding the contacts of its receivers ([`ContactScene::contacts`]): the
/// bounds of every triangle of its visible meshes, so a point is measured only against the
/// triangles it can touch. Measuring every edge end of every receiver against every triangle
/// of the meshes near it was most of the time a scene of many receivers took to describe.
pub(crate) struct ContactScene {
    /// Each visible mesh, by its place in the scene's manifest, with its triangles' bounds
    /// (low corner, then high) in index order.
    meshes: Vec<ContactMesh>,
}

struct ContactMesh {
    index: usize,
    triangles: Vec<[f32; 6]>,
    nearby: std::cell::OnceCell<(crate::lighting::raytrace::Bvh, Vec<u32>)>,
}

impl ContactScene {
    pub(super) fn new(scene: &Scene) -> Self {
        let meshes = scene
            .manifest
            .meshes
            .iter()
            .enumerate()
            .filter(|(_, mesh)| mesh.visible)
            .map(|(at, mesh)| {
                let boxes = scene.indices[mesh.index_start..mesh.index_start + mesh.index_count]
                    .chunks_exact(3)
                    .map(|triangle| {
                        let mut bounds = [f32::INFINITY; 6];
                        bounds[3..].fill(f32::NEG_INFINITY);
                        for corner in triangle {
                            let at = (mesh.vertex_start + *corner as usize) * 3;
                            for axis in 0..3 {
                                let value = scene.positions[at + axis];
                                bounds[axis] = bounds[axis].min(value);
                                bounds[axis + 3] = bounds[axis + 3].max(value);
                            }
                        }
                        bounds
                    })
                    .collect();
                ContactMesh {
                    index: at,
                    triangles: boxes,
                    nearby: Default::default(),
                }
            })
            .collect();
        Self { meshes }
    }

    /// Crease and rim edges of `receiver` that lie on another visible mesh of `scene` (the scene
    /// this was made for): both ends and the midpoint within [`CONTACT_TOLERANCE`] of its
    /// triangles. A wall's base on a slab or a crate's bottom edges on the ground are contacts.
    pub(super) fn contacts(&self, scene: &Scene, receiver: &Receiver) -> Vec<super::Contact> {
        self.contacts_with_part(scene, receiver, None)
    }

    pub(super) fn contacts_with_part(
        &self,
        scene: &Scene,
        receiver: &Receiver,
        part: Option<&PartEdges>,
    ) -> Vec<super::Contact> {
        let features =
            crate::materialspec::program::receiver_features(&receiver.positions, &receiver.indices);
        self.contacts_for(scene, &receiver.id, &features, part)
    }

    fn contacts_for(
        &self,
        scene: &Scene,
        id: &str,
        features: &[crate::materialspec::program::Feature],
        part: Option<&PartEdges>,
    ) -> Vec<super::Contact> {
        if features.is_empty() {
            return Vec::new();
        }
        let tolerance = CONTACT_TOLERANCE;
        // A triangle whose bounds a point is farther from than this cannot be within the tolerance
        // of it, whatever the rounding of the exact measure below; the measure decides the rest.
        let reach = tolerance * 1.001 + 1e-9;
        // Only meshes overlapping the receiver's edges can touch an endpoint or midpoint.
        // Reject distant meshes once per receiver, before testing individual samples.
        let mut low = [f64::INFINITY; 3];
        let mut high = [f64::NEG_INFINITY; 3];
        for edge in features {
            for axis in 0..3 {
                low[axis] = low[axis].min(edge.start[axis]).min(edge.end[axis]);
                high[axis] = high[axis].max(edge.start[axis]).max(edge.end[axis]);
            }
        }
        let candidates: Vec<_> = self
            .meshes
            .iter()
            .filter_map(|source| {
                let mesh = &scene.manifest.meshes[source.index];
                let [min, max] = mesh.bounds;
                (mesh.id != id
                    && (0..3).all(|axis| {
                        high[axis] >= min[axis] - reach && low[axis] <= max[axis] + reach
                    }))
                .then_some((mesh, source))
            })
            .collect();
        let point = |index: usize| -> [f64; 3] {
            std::array::from_fn(|axis| f64::from(scene.positions[index * 3 + axis]))
        };
        let touches = |p: [f64; 3], opposite: Option<&str>| {
            candidates.iter().any(|&(mesh, source)| {
                if opposite == Some(mesh.id.as_str()) {
                    return false;
                }
                let [low, high] = mesh.bounds;
                let outside =
                    (0..3).any(|i| p[i] < low[i] - tolerance || p[i] > high[i] + tolerance);
                if outside {
                    return false;
                }
                let corners = |triangle: usize| {
                    let at = mesh.index_start + triangle * 3;
                    [0, 1, 2].map(|k| point(mesh.vertex_start + scene.indices[at + k] as usize))
                };
                let test = |triangle: usize| {
                    let bounds = &source.triangles[triangle];
                    if (0..3).any(|i| {
                        p[i] < f64::from(bounds[i]) - reach
                            || p[i] > f64::from(bounds[i + 3]) + reach
                    }) {
                        return false;
                    }
                    let [a, b, c] = corners(triangle);
                    let q = closest_on_triangle(p, a, b, c);
                    let gap: f64 = (0..3).map(|i| (p[i] - q[i]).powi(2)).sum();
                    gap <= tolerance * tolerance
                };
                if source.triangles.len() < 64 {
                    return (0..source.triangles.len()).any(test);
                }
                let (tree, source_order) = source.nearby.get_or_init(|| {
                    crate::lighting::raytrace::Bvh::ordered(
                        (0..source.triangles.len()).map(corners).collect(),
                    )
                });
                tree.any_near(p, reach, |i| test(source_order[i] as usize))
            })
        };
        features
            .iter()
            .filter(|feature| {
                let middle = std::array::from_fn(|i| (feature.start[i] + feature.end[i]) * 0.5);
                // The face across a shared edge belongs to the same solid. Other
                // parts can still touch that edge.
                let opposite = part
                    .and_then(|part| {
                        part.opposites
                            .get(&crate::materialspec::program::feature_edge_key(feature))
                    })
                    .map(AsRef::as_ref);
                touches(feature.start, opposite)
                    && touches(feature.end, opposite)
                    && touches(middle, opposite)
            })
            .map(|feature| super::Contact {
                start: feature.start,
                end: feature.end,
            })
            .collect()
    }
}

pub(super) fn receivers(
    scene: &Scene,
    ids: &BTreeSet<String>,
    transforms: &BTreeMap<String, [f64; 16]>,
) -> Vec<Receiver> {
    scene
        .manifest
        .meshes
        .iter()
        .filter(|mesh| mesh.visible && ids.contains(&mesh.id))
        .map(|mesh| Receiver::from_mesh(scene, mesh, transforms.get(&mesh.id).copied()))
        .collect()
}
