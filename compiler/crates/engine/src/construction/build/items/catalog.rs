//! Place catalog geometry while retaining their AML hosts.
use super::{super::ThemeAdapter, ItemOutput};
use crate::construction::STAIR_ITEM;
use crate::{
    Session,
    architecture::build::PhysicalBuild,
    authoring::{Profile, Request},
    geometry_recipes::definition,
};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet, HashSet, btree_map::Entry},
};
use superspec_aml::architecture::{Document, Node};
use superspec_geometry::{Matrix, math::dot};
use superspec_model::instances::Model;
use superspec_types::{
    bake::BakeReceiver, diagnostic::Diagnostic, limits::MAX_MODEL_RECORDS_PER_KIND,
};
mod facade;
mod facade_batches;

struct ItemDesign {
    source: Cow<'static, str>,
    definition: definition::GeometryDefinition,
    embedded: bool,
}

fn load_design(
    key: &str,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<ItemDesign, String> {
    let source = if key.ends_with(".glb") {
        Cow::Owned(crate::geometry_recipes::definition::imported_model_source(
            key,
        ))
    } else if superspec_types::asset::is_geometry_source(key) {
        superspec_catalog::supplied_text(key, || assets(key))?
    } else {
        return Err(format!("Unsupported model source {key}."));
    };
    let item = definition::parse(key, &source).map_err(|error| error.to_string())?;
    let asset = item.glb_asset().map_err(|error| error.to_string())?;
    let embedded = asset
        .as_ref()
        .is_some_and(|asset| superspec_catalog::asset(asset).is_some())
        && matches!(
            item.collision,
            definition::Collision::Intent(definition::CollisionIntent::None)
        )
        && item.parameters.is_empty()
        && item.slots.is_empty()
        && item.layers.is_empty()
        && item.surface_seams.is_empty()
        && item.decals.is_empty()
        && item.lods.is_empty();
    Ok(ItemDesign {
        source,
        definition: item,
        embedded,
    })
}

impl ItemDesign {
    fn base_request(&self, entry: &str) -> Request {
        Request {
            kind: "geometry".into(),
            entry: entry.into(),
            source: self.source.to_string(),
            ..Default::default()
        }
    }

    fn request(
        &self,
        node: &Node,
        theme: &dyn ThemeAdapter,
        entry: &str,
    ) -> Result<Option<Request>, String> {
        let stated = node.text("parameters");
        let defaults = theme.item_parameters(entry);
        if self.embedded && stated.is_none() && defaults.is_none() {
            return Ok(None);
        }
        let mut parameters = defaults.cloned().unwrap_or_default();
        if let Some(stated) = stated {
            let overrides: definition::Values = serde_json::from_str(stated)
                .map_err(|error| format!("Invalid item parameters: {error}"))?;
            parameters.extend(overrides);
        }
        let owner = if node.boolean("studiospec-model", false) {
            node.id.rsplit_once('/').map(|(owner, _)| owner)
        } else {
            None
        };
        self.definition
            .spawn_parameters(owner.unwrap_or(&node.id), &mut parameters);
        Ok(Some(Request {
            parameters,
            ..self.base_request(entry)
        }))
    }

    fn prototype_parameters(&self, request: &Request) -> Result<Vec<u8>, String> {
        // The normal defaults still affect declared LODs even when Ultra selects a
        // capture default for the nearest level.
        let defaults = self
            .definition
            .resolve_parameters(&request.parameters)
            .map_err(|error| error.to_string())?;
        let capture = (request.profile == Profile::Ultra)
            .then(|| self.definition.capture_parameters(&request.parameters));
        let closest = capture
            .as_ref()
            .map(|parameters| self.definition.resolve_parameters(parameters))
            .transpose()
            .map_err(|error| error.to_string())?;
        serde_json::to_vec(&(defaults, closest)).map_err(|error| error.to_string())
    }

    fn keep_canonical_rendition(&self, request: &mut Request) -> Result<(), String> {
        let mut canonical = self.definition.clone();
        canonical.lods.clear();
        canonical.batch_group = None;
        request.source = serde_json::to_string(&canonical).map_err(|error| error.to_string())?;
        Ok(())
    }
}

pub(crate) fn catalog_assets(
    document: &Document,
    theme: &dyn ThemeAdapter,
    supplied: &superspec_types::asset::Reader<'_>,
    assets: &mut superspec_model::library_assets::LibraryDependencies,
) -> Result<(), Diagnostic> {
    let mut seen = BTreeSet::new();
    let mut item_requests = HashSet::new();
    let mut items = BTreeMap::new();
    let mut authoring = None;
    let mut pending: Vec<&Node> = document.elements.iter().collect();
    while let Some(node) = pending.pop() {
        if !node.boolean("visible", true) || node.kind == "collision" {
            continue;
        }
        if matches!(node.kind.as_str(), "visual-item" | "stairs") {
            if let Some(key) = node.text("src") {
                let fail = |error: String| node.fail("AML_ITEM", error);
                if node.kind == "visual-item" && facade::is_run(node, key)? {
                    for key in facade::PROTOTYPES {
                        if !item_requests.insert((key, Vec::new())) {
                            continue;
                        }
                        // The build asks the host for the item's own source first and
                        // reads the catalog's otherwise.
                        assets.optional.insert(key.to_owned());
                        let item = load_design(key, supplied).map_err(&fail)?;
                        let session = authoring.get_or_insert_with(|| {
                            Session::with_native_generators(32 * 1024 * 1024, None)
                                .expect("catalog session budget")
                        });
                        // Enumerate the catalog's conditional materials irrespective of
                        // which fitted lengths the current guide produces.
                        if key == facade::BAY {
                            for (glazing, backing) in [
                                ("vision", "quiet"),
                                ("vision", "lit"),
                                ("vision", "shade"),
                                ("crown", "quiet"),
                                ("lobby", "none"),
                            ] {
                                let mut request = item.base_request(key);
                                request.parameters.extend([
                                    ("glazing".into(), glazing.into()),
                                    ("backing".into(), backing.into()),
                                ]);
                                assets
                                    .extend(session.library_dependencies_with(&request, supplied));
                            }
                        } else {
                            assets.extend(
                                session
                                    .library_dependencies_with(&item.base_request(key), supplied),
                            );
                        }
                    }
                    continue;
                }
                assets.optional.insert(key.to_owned());
                let item = match items.entry(key) {
                    std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                    std::collections::btree_map::Entry::Vacant(entry) => {
                        entry.insert(load_design(key, supplied).map_err(&fail)?)
                    }
                };
                let request = item
                    .request(node, theme, key)
                    .map_err(&fail)?
                    .unwrap_or_else(|| item.base_request(key));
                // Companion discovery reads the local design and its parameters, independent of placement.
                let parameters = serde_json::to_vec(&request.parameters)
                    .map_err(|error| fail(error.to_string()))?;
                if item_requests.insert((key, parameters)) {
                    let session = authoring.get_or_insert_with(|| {
                        Session::with_native_generators(32 * 1024 * 1024, None)
                            .expect("catalog session budget")
                    });
                    assets.extend(session.library_dependencies_with(&request, supplied));
                }
            }
        } else if node.kind == "window" {
            if item_requests.insert((super::windows::CASEMENT, Vec::new())) {
                let fail = |error: String| node.fail("AML_WINDOW", error);
                let session = authoring.get_or_insert_with(|| {
                    Session::with_native_generators(32 * 1024 * 1024, None)
                        .expect("catalog session budget")
                });
                let request = super::windows::request(1., 1., false).map_err(fail)?;
                assets.extend(session.library_dependencies_with(&request, supplied));
            }
        } else if node.kind == "instance"
            && let Some(reference) = node.text("ref")
            && seen.insert(reference)
            && let Some(definition) = document.declarations.get(reference)
        {
            pending.push(definition);
        }
        pending.extend(&node.children);
    }
    Ok(())
}

fn affine(transform: [f64; 16]) -> Matrix {
    Matrix(std::array::from_fn(|i| {
        std::array::from_fn(|j| transform[4 * i + j])
    }))
}

fn configure_world_item(request: &mut Request, profile: Profile, draft: bool) {
    if draft {
        request.kind = "geometry-draft".into();
    }
    request.profile = profile;
    let budget = match profile {
        Profile::Preview => None,
        Profile::Production => Some((512, 96.)),
        Profile::Ultra => Some((1024, 128.)),
    };
    if let Some((resolution, density)) = budget {
        request.resolution = resolution;
        request.texel_density = Some(density);
        request.fit_texel_density = true;
    }
}

fn unit_upright_rotation(matrix: Matrix) -> bool {
    const TOLERANCE: f64 = 1e-8;
    let [x, y, z, _] = matrix.0;
    (matrix.determinant() - 1.).abs() <= TOLERANCE
        && z[0].abs() <= TOLERANCE
        && z[1].abs() <= TOLERANCE
        && (z[2] - 1.).abs() <= TOLERANCE
        && x[2].abs() <= TOLERANCE
        && y[2].abs() <= TOLERANCE
        && (dot(x, x) - 1.).abs() <= TOLERANCE
        && (dot(y, y) - 1.).abs() <= TOLERANCE
        && dot(x, y).abs() <= TOLERANCE
}

fn shared_placement(matrix: Matrix) -> Result<(), String> {
    unit_upright_rotation(matrix).then_some(()).ok_or_else(|| {
        "Shared building items support translation and rotation about Z at unit scale.".into()
    })
}

fn upright_uniform_placement(matrix: Matrix) -> bool {
    let [x, y, z, _] = matrix.0;
    let scale = z[2];
    if !scale.is_finite() || scale <= 0. {
        return false;
    }
    // Shared kit parts retain their local finishes and gravity-driven weathering.
    // A uniform scale resizes the geometry and its finishes together.
    let normalized = [x, y, z].map(|axis| axis.map(|value| value / scale));
    unit_upright_rotation(Matrix([
        normalized[0],
        normalized[1],
        normalized[2],
        [0.; 3],
    ]))
}

#[derive(Clone)]
struct LocalDesign {
    namespace: String,
    model: Model,
    shared: bool,
    world_surface_seams: bool,
}

struct FacadePlacements<'a> {
    poses: &'a [Matrix],
    owners: Option<&'a [String]>,
}

impl LocalDesign {
    fn add_resources(&self, drawings: &mut Model) {
        for (id, mesh) in &self.model.meshes {
            let name = format!("{}/{id}", self.namespace);
            if let Some(artifact) = self.model.mesh_artifacts.get(id) {
                drawings
                    .mesh_artifacts
                    .insert(name.clone(), artifact.clone());
            } else if self.shared {
                // Baked MaterialSpec surfaces have already been bound in the prototype's
                // frame. The exporter can retain the resulting immutable local mesh.
                drawings.mesh_artifacts.insert(name.clone(), id.clone());
            }
            drawings.meshes.insert(name, mesh.clone());
        }
        drawings.materials.extend(self.model.materials.clone());
        drawings.images.extend(self.model.images.clone());
    }

    fn place(
        &self,
        drawings: &mut Model,
        owner: &str,
        location: &superspec_types::diagnostic::SourceLocation,
        placement: Matrix,
        retain_receiver: bool,
    ) {
        let mut placed = Model {
            instances: self.model.instances.clone(),
            geometry_lods: self.model.geometry_lods.clone(),
            decals: self.model.decals.clone(),
            ..Model::default()
        };
        for instance in &mut placed.instances {
            if let Some(receiver) = self.model.material_receivers.get(&instance.id) {
                drawings
                    .material_receivers
                    .insert(format!("{owner}/{}", instance.id), receiver.clone());
            }
            instance.mesh = format!("{}/{}", self.namespace, instance.mesh);
            instance.transform = placement.then(affine(instance.transform)).columns();
            instance.source = location.clone();
            if self.shared && !retain_receiver {
                instance.baked_lighting = Some(BakeReceiver::Probes);
                instance.dedicated_lightmap = None;
            }
        }
        placed.place_under(owner);
        drawings.instances.extend(placed.instances);
        drawings.geometry_lods.extend(placed.geometry_lods);
        drawings.decals.extend(placed.decals);
    }

    fn place_facade(
        &self,
        drawings: &mut Model,
        owner: &str,
        location: &superspec_types::diagnostic::SourceLocation,
        section: usize,
        FacadePlacements { poses, owners }: FacadePlacements<'_>,
        preserve_linked_relief: bool,
    ) {
        use superspec_model::batches::{InstanceBatch, Placement};
        use superspec_types::{
            lod::{GeometryLodGroup, GeometryLodLevel},
            material::{AlphaMode, shader::WgslChannel},
        };

        let prefix = format!("{owner}/$facade-{section}");
        let mut meshes = BTreeMap::new();
        let mut batches = BTreeMap::new();
        for (index, instance) in self.model.instances.iter().enumerate() {
            let local = affine(instance.transform);
            let mesh = format!("{}/{}", self.namespace, instance.mesh);
            let id = format!("{prefix}/{index}");
            let material = instance
                .material
                .as_ref()
                .and_then(|id| self.model.materials.get(id));
            // Transparent glass sorts by pane. The upper curtain wall has opaque
            // vision finishes and can share instanced draw state.
            let sort_pane = material.is_some_and(|m| m.effective_alpha_mode() == AlphaMode::Blend);
            // WebGPU needs individual receivers for linked relief. Existing facade
            // guides use their baked relief on instanced receivers.
            let linked_relief = preserve_linked_relief
                && material
                    .and_then(|m| m.published_wgsl())
                    .is_some_and(|linked| {
                        linked.shader.relief.is_some()
                            || linked.shader.entry.outputs.iter().any(|output| {
                                matches!(
                                    output.name,
                                    WgslChannel::ReceiverNormal | WgslChannel::NormalOffset
                                )
                            })
                    });
            let local_mesh = &self.model.meshes[&instance.mesh];
            let named = facade_batches::named_vertex_inputs(local_mesh);
            let batchable = !sort_pane
                && !linked_relief
                && !self.model.decals.contains(&instance.id)
                && unit_upright_rotation(local);
            if let Some(named) = named.filter(|_| batchable) {
                let mesh = if local_mesh.vertex_attributes.is_empty() {
                    mesh
                } else {
                    let batch_mesh = format!("{mesh}/$batch-inputs");
                    drawings
                        .meshes
                        .entry(batch_mesh.clone())
                        .or_insert_with(|| {
                            let mut geometry = (**local_mesh).clone();
                            geometry.vertex_attributes.clear();
                            std::sync::Arc::new(geometry)
                        });
                    batch_mesh
                };
                let poses = poses
                    .iter()
                    .map(|placement| {
                        let posed = placement.then(local);
                        let half_yaw = posed.0[0][1].atan2(posed.0[0][0]) * 0.5;
                        let (sin, cos) = half_yaw.sin_cos();
                        Placement {
                            translation: posed.0[3],
                            rotation: [0., 0., sin, cos],
                            scale: [placement.0[2][2]; 3],
                        }
                    })
                    .collect();
                batches.insert(instance.id.as_str(), id.clone());
                drawings.batches.push(InstanceBatch {
                    id,
                    object_id: owner.into(),
                    source: location.clone(),
                    mesh,
                    template: owners.map(|_| format!("{owner}/{}", instance.id)),
                    material: instance.material.clone(),
                    placements: poses,
                    vertex_scalars: named.scalars,
                    vertex_vectors: named.vectors,
                    ..Default::default()
                });
            } else {
                let mut ids = Vec::with_capacity(poses.len());
                for (i, placement) in poses.iter().enumerate() {
                    let id = format!("{id}/{i}");
                    if let Some(receiver) = self.model.material_receivers.get(&instance.id) {
                        drawings
                            .material_receivers
                            .insert(id.clone(), receiver.clone());
                    }
                    if self.model.decals.contains(&instance.id) {
                        drawings.decals.insert(id.clone());
                    }
                    ids.push(id.clone());
                    drawings
                        .instances
                        .push(superspec_model::instances::Instance {
                            id,
                            object_id: owners.map_or(owner, |owners| owners[i].as_str()).into(),
                            mesh: mesh.clone(),
                            transform: placement.then(local).columns(),
                            source: location.clone(),
                            baked_lighting: Some(BakeReceiver::Probes),
                            dedicated_lightmap: None,
                            ..instance.clone()
                        });
                }
                meshes.insert(instance.id.as_str(), ids);
            }
        }
        for (index, group) in self.model.geometry_lods.iter().enumerate() {
            let levels = group
                .levels
                .iter()
                .map(|level| GeometryLodLevel {
                    distance: level.distance,
                    screen_coverage: level.screen_coverage,
                    meshes: level
                        .meshes
                        .iter()
                        .filter_map(|id| meshes.get(id.as_str()))
                        .flatten()
                        .cloned()
                        .collect(),
                    batches: level
                        .meshes
                        .iter()
                        .filter_map(|id| batches.get(id.as_str()))
                        .cloned()
                        .collect(),
                    reduced_batches: None,
                })
                .collect();
            drawings.geometry_lods.push(GeometryLodGroup {
                id: format!("{prefix}/lod-{index}"),
                use_project_distance: group.use_project_distance,
                batch_group: group.batch_group.clone(),
                levels,
            });
        }
    }
}

impl ItemOutput {
    pub(crate) fn place_catalog(
        mut self,
        physical: &PhysicalBuild<'_>,
        theme: &dyn ThemeAdapter,
        session: &mut Session,
        draft: bool,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Self, Diagnostic> {
        let mut placements = physical
            .visual_placements("visual-item")
            .chain(
                physical
                    .visual_placements("stairs")
                    .filter(|node| node.source.text("src").is_some()),
            )
            .peekable();
        let Some(first) = placements.peek() else {
            return Ok(self);
        };
        let root = &first.source;
        let revision = session.build_epoch();
        let mut designs = BTreeMap::<(&str, Vec<u8>, bool, bool), LocalDesign>::new();
        let mut facade_stacks = BTreeMap::<(String, usize, u64), LocalDesign>::new();
        let mut loaded = BTreeSet::new();
        let mut hosts = BTreeSet::new();
        let mut drawings = Model::default();
        let mut sources = BTreeMap::new();
        let mut batch_owners = BTreeMap::new();
        let mut instance_groups = BTreeMap::<&str, Vec<_>>::new();
        for node in physical.visual_placements("visual-item") {
            if let Some(group) = node.source.text("building-instance-group") {
                instance_groups.entry(group).or_default().push(node);
            }
        }
        for node in placements {
            let fail = |error: String| node.source.fail("AML_ITEM", error);
            physical.check_cancelled()?;
            let replacement = physical.is_assembly_lod_replacement(&node.id);
            let terminal = physical.is_terminal_assembly_replacement(&node.id);
            let key = node
                .source
                .text("src")
                .expect("admitted visual item reference");
            let group = node
                .source
                .text("building-instance-group")
                .and_then(|id| instance_groups.get(id))
                .filter(|members| members.len() > 1);
            if group.is_some_and(|members| members[0].id != node.id) {
                continue;
            }
            if node.source.kind == "visual-item" && facade::is_run(&node.source, key)? {
                hosts.insert(node.id.clone());
                for (section, group) in facade::fit(physical, node)?.into_iter().enumerate() {
                    let item = match sources.entry(group.key) {
                        Entry::Occupied(entry) => entry.into_mut(),
                        Entry::Vacant(entry) => entry.insert(
                            load_design(group.key, &|path| physical.asset(path)).map_err(&fail)?,
                        ),
                    };
                    let mut request = item.base_request(group.key);
                    request.parameters = theme
                        .item_parameters(group.key)
                        .cloned()
                        .unwrap_or_default();
                    request.parameters.extend(group.controls);
                    configure_world_item(&mut request, session.world_material_profile, draft);
                    request.placement_transform = Some(definition::identity());
                    let canonical_only = replacement && !item.definition.lods.is_empty();
                    if canonical_only {
                        item.keep_canonical_rendition(&mut request).map_err(&fail)?;
                    }
                    let parameters = item.prototype_parameters(&request).map_err(&fail)?;
                    let namespace = shared_namespace(group.key, &parameters, true, canonical_only);
                    let design = match designs.entry((group.key, parameters, true, canonical_only))
                    {
                        Entry::Occupied(entry) => entry.into_mut(),
                        Entry::Vacant(entry) => {
                            let mut design = local_design(
                                physical, session, revision, &request, namespace, true, cancelled,
                            )
                            .map_err(&fail)?;
                            facade_batches::prepare(&mut design.model);
                            entry.insert(design)
                        }
                    };
                    let design = if group.courses > 1 {
                        let stack_key = (
                            design.namespace.clone(),
                            group.courses,
                            group.course_height.to_bits(),
                        );
                        facade_stacks.entry(stack_key).or_insert_with(|| {
                            let mut stack = design.clone();
                            stack.namespace = format!(
                                "{}/stack-{}-{:x}",
                                design.namespace,
                                group.courses,
                                group.course_height.to_bits()
                            );
                            facade_batches::stack(
                                &mut stack.model,
                                group.courses,
                                group.course_height,
                            );
                            stack
                        })
                    } else {
                        design
                    };
                    if loaded.insert(design.namespace.clone()) {
                        design.add_resources(&mut drawings);
                    }
                    design.place_facade(
                        &mut drawings,
                        &node.id,
                        &node.source.source,
                        section,
                        FacadePlacements {
                            poses: &group.placements,
                            owners: None,
                        },
                        false,
                    );
                }
                continue;
            }
            let item = match sources.entry(key) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    entry.insert(load_design(key, &|path| physical.asset(path)).map_err(&fail)?)
                }
            };
            let stair = physical.stair_item(node);
            let matrix = stair.map_or(node.matrix, |fitted| fitted.matrix);
            let prefab_model = node.source.boolean("studiospec-model", false);
            let prefab_probes = match node.source.text("baked-lighting") {
                Some(mode) => mode == "probes",
                None => item.definition.baked_lighting == Some(BakeReceiver::Probes),
            };
            // An explicit surface receiver needs UV charts in the placement's frame.
            // The instanced prototype path supplies probe lighting for repeated parts.
            let surface_receiver = node.source.boolean("dedicated-lightmap", false)
                || node.source.text("baked-lighting") == Some("surface");
            let shared = !surface_receiver
                && (node.source.boolean("building-shared-item", false)
                    || (prefab_model
                        && prefab_probes
                        && !node.source.boolean("dynamic", false)
                        && upright_uniform_placement(matrix))
                    || (key == STAIR_ITEM && unit_upright_rotation(matrix)));
            let repeated = node
                .source
                .optional_number("building-repeat-count")
                .map(|count| {
                    let step = node.source.vector("building-repeat-step", [0.; 3]);
                    if step == [0.; 3] || !step.iter().all(|axis| axis.is_finite()) {
                        return Err(fail("A repeated model needs a nonzero local step.".into()));
                    }
                    Ok((0..count as usize)
                        .map(|index| {
                            matrix.then(Matrix::translation(step.map(|axis| index as f64 * axis)))
                        })
                        .collect::<Vec<_>>())
                })
                .transpose()?;
            let grouped = group
                .map(|members| {
                    if !shared
                        || repeated.is_some()
                        || members.iter().any(|member| {
                            member.source.text("src") != Some(key)
                                || member.source.text("parameters") != node.source.text("parameters")
                                || member.source.text("baked-lighting") != Some("probes")
                                || !member.source.boolean("building-shared-item", false)
                                || member.source.boolean("dynamic", false)
                                || !unit_upright_rotation(member.matrix)
                        })
                    {
                        return Err(fail(
                            "An instance group needs identical static, probe-lit model parts at unit scale."
                                .into(),
                        ));
                    }
                    Ok(members.iter().map(|member| member.matrix).collect::<Vec<_>>())
                })
                .transpose()?;
            let is_repeated = repeated.is_some() || grouped.is_some();
            // A shared local part can stay in batch storage even when this host
            // installs it once. This keeps the model from expanding a world mesh
            // for every building before the exporter sees the shared artifact.
            let placements = grouped.or(repeated).or_else(|| {
                (shared && node.source.boolean("building-local-batch", false)).then(|| vec![matrix])
            });
            let mut request = item.request(&node.source, theme, key).map_err(&fail)?;
            if prefab_model && !shared {
                request.get_or_insert_with(|| item.base_request(key));
            }
            let canonical_only = replacement && !item.definition.lods.is_empty();
            if canonical_only && let Some(request) = &mut request {
                item.keep_canonical_rendition(request).map_err(&fail)?;
            }
            if let Some(stair) = stair {
                request
                    .get_or_insert_with(|| item.base_request(key))
                    .parameters
                    .extend(stair.parameters.clone());
            }
            let build = |session: &mut Session, request: &Request| {
                session
                    .build(request, revision, &|path| physical.asset(path), cancelled)
                    .map(|output| output.model)
                    .map_err(|errors| {
                        fail(
                            errors
                                .into_iter()
                                .map(|error| error.message)
                                .collect::<Vec<_>>()
                                .join("\n"),
                        )
                    })
            };
            let mut request = match (shared, request) {
                (false, Some(mut request)) => {
                    configure_world_item(&mut request, session.world_material_profile, draft);
                    let poses = placements
                        .as_deref()
                        .unwrap_or(std::slice::from_ref(&matrix));
                    for (index, pose) in poses.iter().enumerate() {
                        if cancelled() {
                            return Err(fail("Model placement cancelled.".into()));
                        }
                        request.placement_transform = Some(pose.0);
                        let memo = session.item_memo.clone();
                        let open = || {
                            memo.lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner)
                        };
                        // A piece is a function of the kept output, the owner, the pose's
                        // place among the owner's poses and how the owner draws.
                        let placement = self.keeps(&node.id).map(|world| {
                            format!("{}\0{index}/{}\0{}", node.id, poses.len(), u8::from(world))
                        });
                        let kept = placement.as_ref().and_then(|placement| {
                            match session.kept_item(&request, revision, &|path| {
                                physical.asset(path)
                            }) {
                                Some(stamp) => open().placed(stamp, placement),
                                None => {
                                    open().placed_found(false);
                                    None
                                }
                            }
                        });
                        if let Some(kept) = kept {
                            self = self
                                .append_kept(&node.id, &node.source.source, &kept)
                                .map_err(&fail)?;
                            continue;
                        }
                        let mut model = build(session, &request)?;
                        let stamp = open().stamp(&request);
                        // The AML host owns canonical collision, including any optional native proxy.
                        model.instances.retain(|instance| instance.visible);
                        if poses.len() == 1 {
                            model.place_under(&node.id);
                        } else {
                            model.place_under(&format!("{}/repeat-{index}", node.id));
                        }
                        for instance in &mut model.instances {
                            instance.object_id.clone_from(&node.id);
                            instance.collidable = false;
                            instance.source = node.source.source.clone();
                        }
                        self = match (stamp, placement) {
                            (Some(stamp), Some(placement)) => {
                                self.attach_keeping(&node.id, model, |scene, receiver| {
                                    open().keep_placed(
                                        stamp,
                                        &placement,
                                        scene,
                                        receiver,
                                        node.source.source.clone(),
                                    )
                                })
                            }
                            _ => self.attach_visual(&node.id, model),
                        }
                        .map_err(&fail)?;
                    }
                    continue;
                }
                (_, request) => request.unwrap_or_else(|| item.base_request(key)),
            };
            let parameters = if shared {
                if !upright_uniform_placement(matrix) {
                    return Err(fail(
                        "Shared building items require positive uniform scale and rotation about Z.".into(),
                    ));
                }
                configure_world_item(
                    &mut request,
                    session.world_material_profile,
                    draft && !terminal,
                );
                // A posed fallback keeps draft glass slots separate from opaque slots without
                // moving the bake out of the prototype frame.
                request.placement_transform = Some(definition::identity());
                item.prototype_parameters(&request).map_err(&fail)?
            } else {
                Vec::new()
            };
            let namespace = if shared {
                shared_namespace(key, &parameters, is_repeated || terminal, canonical_only)
            } else {
                key.to_owned()
            };
            let design =
                match designs.entry((key, parameters, is_repeated || terminal, canonical_only)) {
                    Entry::Occupied(design) => design.into_mut(),
                    Entry::Vacant(entry) => {
                        let mut design = local_design(
                            physical, session, revision, &request, namespace, shared, cancelled,
                        )
                        .map_err(&fail)?;
                        if is_repeated {
                            facade_batches::prepare(&mut design.model);
                        } else if terminal {
                            facade_batches::prepare_terminal(&mut design.model);
                        }
                        entry.insert(design)
                    }
                };
            if design.world_surface_seams {
                if is_repeated {
                    return Err(fail(
                        "Repeated facade parts need local-space surface seams.".into(),
                    ));
                }
                request.placement_transform = Some(matrix.0);
                let mut placed = local_design(
                    physical,
                    session,
                    revision,
                    &request,
                    node.id.clone(),
                    false,
                    cancelled,
                )
                .map_err(&fail)?
                .model;
                placed.place_under(&node.id);
                for instance in &mut placed.instances {
                    instance.source = node.source.source.clone();
                }
                self = self.attach_visual(&node.id, placed).map_err(&fail)?;
                continue;
            }
            // Blended panes and decals can remain separate objects inside a repeated run.
            let max_records =
                design.model.instances.len() * placements.as_ref().map_or(1, Vec::len);
            if drawings.instances.len() + max_records > MAX_MODEL_RECORDS_PER_KIND
                || drawings.batches.len() + max_records > MAX_MODEL_RECORDS_PER_KIND
            {
                self = self
                    .attach_visuals(
                        &hosts,
                        std::mem::take(&mut drawings),
                        std::mem::take(&mut batch_owners),
                    )
                    .map_err(&fail)?;
                hosts.clear();
                loaded.clear();
            }
            if loaded.insert(design.namespace.clone()) {
                design.add_resources(&mut drawings);
            }
            hosts.insert(node.id.clone());
            if let Some(placements) = placements {
                let owners = group.map(|members| {
                    members
                        .iter()
                        .map(|member| member.id.clone())
                        .collect::<Vec<_>>()
                });
                if let Some(owners) = &owners {
                    hosts.extend(owners.iter().cloned());
                }
                let before = drawings.batches.len();
                design.place_facade(
                    &mut drawings,
                    &node.id,
                    &node.source.source,
                    0,
                    FacadePlacements {
                        poses: &placements,
                        owners: owners.as_deref(),
                    },
                    true,
                );
                if let Some(owners) = owners.filter(|_| drawings.batches.len() > before) {
                    batch_owners.insert(node.id.clone(), owners);
                }
            } else {
                design.place(
                    &mut drawings,
                    &node.id,
                    &node.source.source,
                    matrix,
                    key == STAIR_ITEM,
                );
            }
        }
        self.attach_visuals(&hosts, drawings, batch_owners)
            .map_err(|error| root.fail("AML_ITEM", error))
    }
}

/// Names a shared design by what it is made of, so the name does not follow how many designs
/// the scene placed before it.
fn shared_namespace(key: &str, parameters: &[u8], repeated: bool, canonical_only: bool) -> String {
    let mut identity = Vec::with_capacity(key.len() + parameters.len() + 3);
    identity.extend_from_slice(key.as_bytes());
    identity.extend_from_slice(&[0, u8::from(repeated), u8::from(canonical_only)]);
    identity.extend_from_slice(parameters);
    format!(
        "@building-item/{:016x}",
        superspec_types::hash::fnv1a64(&identity)
    )
}

fn local_design(
    physical: &PhysicalBuild<'_>,
    session: &mut Session,
    revision: u64,
    request: &Request,
    namespace: String,
    shared: bool,
    cancelled: &dyn Fn() -> bool,
) -> Result<LocalDesign, String> {
    let output = session
        .build(request, revision, &|path| physical.asset(path), cancelled)
        .map_err(|errors| {
            errors
                .into_iter()
                .map(|error| error.message)
                .collect::<Vec<_>>()
                .join("\n")
        })?;
    let world_surface_seams = output.metadata["worldSurfaceSeams"]
        .as_bool()
        .unwrap_or(false);
    let mut model = output.model;
    if !model.batches.is_empty() {
        return Err("A reusable visual item needs independently placeable meshes.".into());
    }
    model.instances.retain(|instance| instance.visible);
    for instance in &mut model.instances {
        instance.collidable = false;
    }
    Ok(LocalDesign {
        namespace,
        model,
        shared,
        world_surface_seams,
    })
}
