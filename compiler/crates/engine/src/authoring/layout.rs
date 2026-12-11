//! Atlas layouts of a scene project's receivers, for a renderer that bakes materials in UV space
//! itself (the Studio's GPU preview). The layout is the one a CPU bake of the same project uses:
//! the same [`Atlas`], sized by the same rule, so a texel of a GPU bake samples the point the CPU
//! bake samples there and CPU-baked fields ([`Session::bake_project_fields`]) land on its grid.

use super::{
    ColorBakeUpload, ComputeBakeUpload, Diagnostic, FieldBake, MAX_ASSIGNMENTS, MaterialAssignment,
    MaterialSampleCheck, Project, PropertySampleCheck, Request, Session,
    project::{ContactScene, layout_settings, receiver_request, receivers},
    receiver::{Atlas, GUTTER},
};
use crate::{runtime::store::Retention, session::Artifact};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_types::material::shader::{MaterialBakeOutput, MaterialBakeRows};

/// Numbers per triangle in [`ProjectLayouts::records`], laid out as [`superspec_types::layout`]
/// describes (the turn is [`Atlas::turn`]).
pub const LAYOUT_RECORD: usize = superspec_types::layout::RECORD;

/// One receiver's atlas: its size and where its triangle records start.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiverLayout {
    /// The mesh identity in the composed scene.
    pub id: String,
    /// The material assignment that covers it.
    pub material: String,
    pub width: usize,
    pub height: usize,
    /// Texels per meter along every chart.
    pub density: f64,
    pub triangles: usize,
    /// Index of the receiver's first number in [`ProjectLayouts::records`].
    pub offset: usize,
    /// How each chart maps atlas texels to the material's surface domain, ten numbers a chart
    /// in chart order: the chart rectangle's x and y in atlas texels; the surface position (in
    /// meters, the `surface` a program reads) of the first inner texel's center, at
    /// (x + gutter, y + gutter); the change of that position one texel along atlas +x and one
    /// along +y (rows down), which also says how the chart's frame is turned; the sample
    /// footprint in meters; and 1 where the first inner texel is exactly on the lattice of its
    /// footprint (surface = (whole numbers + 0.5) * footprint), 0 otherwise. Intrinsic values
    /// (see `Shader::reads`) are shared between receivers only at lattice points with equal
    /// footprints, so a chart with a 0 here shares nothing with the CPU bake's rasters.
    pub surface: Vec<f64>,
    /// Source vertices for the chart corners when the mesh carries application-defined inputs.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub source_vertices: Vec<u32>,
}

/// A scene project prepared for describing, laying out and field-baking
/// ([`Session::prepare_project`]).
pub struct PreparedProject {
    /// The project with its item models resolved.
    pub(super) project: Project,
    /// What each item reports about itself, by model identity; `None` without item models.
    pub(super) items: Option<serde_json::Map<String, serde_json::Value>>,
    /// The composed models.
    pub model: superspec_model::composition::WorldModel,
    /// The models' delivery view for the revision the project was prepared at.
    pub scene: superspec_model::Scene,
    /// Object-to-world transforms of imported and placed receivers.
    pub(super) transforms: BTreeMap<String, [f64; 16]>,
    /// The scene's triangles as contacts are found among them, made when first asked for.
    pub(super) touching: std::cell::OnceCell<ContactScene>,
    pub(super) part_receivers: super::receiver::PartReceivers,
    pub(super) part_edges: std::cell::OnceCell<BTreeMap<String, super::receiver::PartEdges>>,
}

impl PreparedProject {
    pub(super) fn part_edges(&self) -> &BTreeMap<String, super::receiver::PartEdges> {
        self.part_edges
            .get_or_init(|| super::receiver::shared_part_edges(&self.scene, &self.part_receivers))
    }

    /// What each item model reports about itself, by model identity: the `items` of the
    /// project's shading metadata. `None` without item models.
    pub fn items(&self) -> Option<&serde_json::Map<String, serde_json::Value>> {
        self.items.as_ref()
    }

    fn sampling_request(
        &self,
        mesh: &str,
    ) -> Result<(&MaterialAssignment, Request), Vec<Diagnostic>> {
        let Self {
            project,
            scene,
            transforms,
            ..
        } = self;
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        let assignment = project
            .materials
            .iter()
            .find(|assignment| assignment.meshes.iter().any(|id| id == mesh))
            .ok_or_else(|| fail(format!("Mesh {mesh} has no material.")))?;
        let source = project.modules.get(&assignment.entry).ok_or_else(|| {
            fail(format!(
                "Material {} uses missing module {}.",
                assignment.id, assignment.entry
            ))
        })?;
        let ids = BTreeSet::from([mesh.to_owned()]);
        let Some(mut receiver) = receivers(scene, &ids, transforms).pop() else {
            return Err(fail(format!(
                "Mesh {mesh} is not a visible mesh of the project's models."
            )));
        };
        let part = self.part_edges().get(&receiver.id);
        receiver.contacts = self
            .touching
            .get_or_init(|| ContactScene::new(scene))
            .contacts_with_part(scene, &receiver, part);
        let id = receiver.id.clone();
        let mut request = receiver_request(project, assignment, source, receiver);
        if let Some(part) = part {
            request.part_edges.insert(id, part.edges.clone());
        }
        Ok((assignment, request))
    }
}

/// The name [`PreparedProject`] had while only field bakes used it.
pub type ProjectFields = PreparedProject;

/// One chart's entry of [`ReceiverLayout::surface`].
fn chart_surface(atlas: &Atlas, chart: &super::receiver::Chart) -> [f64; 10] {
    let at = |x: usize, y: usize| {
        let (triangle, u, v) = atlas.texel(chart, x, y);
        atlas.sample(triangle, u, v).ok()
    };
    let inner = GUTTER.min(chart.width - 1).min(chart.height - 1);
    let (Some(first), Some(along), Some(down)) = (
        at(inner, inner),
        at((inner + 1).min(chart.width - 1), inner),
        at(inner, (inner + 1).min(chart.height - 1)),
    ) else {
        return [
            chart.x as f64,
            chart.y as f64,
            0.,
            0.,
            0.,
            0.,
            0.,
            0.,
            0.,
            0.,
        ];
    };
    let step = first.footprint;
    let on = |position: f64| {
        let index = (position / step - 0.5).round();
        step > 0. && (index + 0.5) * step == position
    };
    [
        chart.x as f64,
        chart.y as f64,
        first.surface[0],
        first.surface[1],
        along.surface[0] - first.surface[0],
        along.surface[1] - first.surface[1],
        down.surface[0] - first.surface[0],
        down.surface[1] - first.surface[1],
        step,
        f64::from(u8::from(on(first.surface[0]) && on(first.surface[1]))),
    ]
}

/// The atlases of every assigned receiver of a scene project.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectLayouts {
    /// Texels of chart margin on every side ([`GUTTER`]).
    pub gutter: usize,
    /// Numbers per triangle record ([`LAYOUT_RECORD`]).
    pub record: usize,
    pub receivers: Vec<ReceiverLayout>,
    /// Triangle records of every receiver, end to end.
    #[serde(skip)]
    pub records: Vec<f32>,
}

// Keep only the transferable atlas data between edits. Full CPU atlases also own
// source vertices and, on anchored faces, a triangle owner for every texture pixel.
const PREVIEW_LAYOUTS: Retention = Retention {
    name: "authoring-preview-layouts",
    bytes: 64 * 1024 * 1024,
    entries: 2048,
};

pub(crate) struct ChartRecords {
    width: usize,
    height: usize,
    density: f64,
    records: Vec<f32>,
    surface: Vec<f64>,
    source_vertices: Vec<u32>,
    content_key: std::sync::OnceLock<[u8; 32]>,
}

impl ChartRecords {
    fn new(mut atlas: Atlas, lattice_maps_only: bool) -> Self {
        let mut records = Vec::new();
        write_records(&atlas, &mut records);
        let source_vertices = if atlas.receiver.vertex_attributes.is_empty() {
            Vec::new()
        } else {
            (0..atlas.receiver.indices.len() / 3)
                .flat_map(|triangle| atlas.corners(triangle))
                .collect()
        };
        // A GPU chart carries three samples of the lattice plane. When every triangle
        // supplies the same bits at those three points, its owner cannot affect the
        // result. Skip the CPU rasterization of potentially millions of owner texels.
        for index in 0..atlas.charts.len() {
            let chart = &atlas.charts[index];
            if chart.lattice.is_none() || chart.others.is_empty() {
                continue;
            }
            let probes = [(GUTTER, GUTTER), (GUTTER + 1, GUTTER), (GUTTER, GUTTER + 1)]
                .map(|(x, y)| atlas.texel(chart, x, y));
            let values = |triangle, (_, u, v)| {
                atlas
                    .sample(triangle, u, v)
                    .ok()
                    .map(|p| (p.surface.map(f64::to_bits), p.footprint.to_bits()))
            };
            let same = probes.iter().all(|probe| {
                let first = values(chart.first, *probe);
                chart
                    .others
                    .iter()
                    .all(|&other| values(other, *probe) == first)
            });
            if !same {
                atlas.fill_chart_owners(index);
            }
        }
        Self {
            width: atlas.width,
            height: atlas.height,
            density: atlas.density,
            records,
            source_vertices,
            content_key: Default::default(),
            surface: atlas
                .charts
                .iter()
                .filter(|chart| !lattice_maps_only || chart.lattice.is_some())
                .flat_map(|chart| chart_surface(&atlas, chart))
                .collect(),
        }
    }

    fn content_key(&self) -> &[u8; 32] {
        self.content_key.get_or_init(|| {
            let mut hash = Sha256::new();
            hash.update(b"receiver-chart-records-v1");
            for value in [
                self.width,
                self.height,
                self.records.len(),
                self.surface.len(),
            ] {
                hash.update((value as u64).to_le_bytes());
            }
            hash.update(self.density.to_le_bytes());
            let mut bytes = Vec::with_capacity(4096);
            for chunk in self.records.chunks(1024) {
                bytes.clear();
                bytes.extend(chunk.iter().flat_map(|v| v.to_le_bytes()));
                hash.update(&bytes);
            }
            for value in &self.surface {
                hash.update(value.to_le_bytes());
            }
            if !self.source_vertices.is_empty() {
                hash.update((self.source_vertices.len() as u64).to_le_bytes());
                for chunk in self.source_vertices.chunks(1024) {
                    bytes.clear();
                    bytes.extend(chunk.iter().flat_map(|vertex| vertex.to_le_bytes()));
                    hash.update(&bytes);
                }
            }
            hash.finalize().into()
        })
    }
}

/// Hash the GPU layout's admitted inputs before allocating another atlas. Unlike a
/// CPU material bake it does not sample contact fields. Named features are
/// admitted even on hits, and do not affect chart coordinates or texel density.
fn chart_key(receiver: &super::Receiver, request: &Request, lattice_maps_only: bool) -> [u8; 32] {
    let id = &receiver.id;
    let mut digest = Sha256::new();
    digest.update(b"preview-chart-records-v6");
    digest.update([u8::from(lattice_maps_only)]);
    if let Some(context) = request.page_contexts.get(id) {
        digest.update(b"material-page-layout-v2");
        digest.update(serde_json::to_vec(context.as_ref()).expect("receiver page context"));
    }
    if !receiver.vertex_attributes.is_empty() {
        digest.update(b"source-vertices");
    }
    if request.grows_production_atlas(id) {
        digest.update(b"production-authored-density");
    }
    let (_, chart_density, _) = request.chart_sizing(id);
    if request.density_of(id) != chart_density {
        digest.update(b"metric-default-v1");
        digest.update(serde_json::to_vec(&request.chart_sizing(id)).expect("chart sizing inputs"));
    }
    digest.update(
        serde_json::to_vec(&(
            request.resolution,
            request.profile,
            request.mapping,
            request.domain,
            request.gravity,
            request.density_of(id).map(f64::to_bits),
            request.fit_density_of(id),
            receiver.object_to_world,
            request
                .anchors
                .get(id)
                .filter(|_| request.mapping == super::Mapping::Anchored),
        ))
        .expect("admitted receiver layout inputs"),
    );
    // Batch the bytes of the admitted arrays. Formatting every vertex as a decimal
    // string or cloning a Receiver to blank its identity makes cache hits costly.
    let mut words = Vec::<u8>::with_capacity(4096);
    for values in [&receiver.positions, &receiver.normals, &receiver.uvs] {
        digest.update((values.len() as u64).to_le_bytes());
        for chunk in values.chunks(512) {
            words.clear();
            words.extend(chunk.iter().flat_map(|value| value.to_le_bytes()));
            digest.update(&words);
        }
    }
    digest.update((receiver.indices.len() as u64).to_le_bytes());
    for chunk in receiver.indices.chunks(1024) {
        words.clear();
        words.extend(chunk.iter().flat_map(|value| value.to_le_bytes()));
        digest.update(&words);
    }
    digest.finalize().into()
}

/// Appends an atlas's triangle records (see [`LAYOUT_RECORD`]) in triangle order.
fn write_records(atlas: &Atlas, records: &mut Vec<f32>) {
    let receiver = &atlas.receiver;
    let triangles = receiver.indices.len() / 3;
    let mut owner = vec![(0usize, 0f32); triangles];
    for (index, chart) in atlas.charts.iter().enumerate() {
        owner[chart.first] = (index, if chart.second.is_some() { 1. } else { 0. });
        if let Some(second) = chart.second {
            owner[second] = (index, 2.);
        }
        // A whole flat face on a pattern anchor's lattice (role 3): each triangle draws in the
        // chart where its atlas UVs put it, not along its own legs.
        if chart.lattice.is_some() {
            for triangle in chart.triangles() {
                owner[triangle] = (index, f32::from(superspec_types::layout::LATTICE_ROLE));
            }
        }
    }
    records.reserve(triangles * LAYOUT_RECORD);
    for triangle in 0..triangles {
        let (chart, role) = owner[triangle];
        let chart = &atlas.charts[chart];
        records.extend([chart.x, chart.y, chart.width, chart.height].map(|texels| texels as f32));
        records.extend([
            f32::from(atlas.turn(triangle)),
            chart.samples[0] as f32,
            chart.samples[1] as f32,
            role,
        ]);
        let corners = atlas.corners(triangle).map(|index| index as usize);
        // The atlas mesh holds each triangle's corners in this order, with unit normals.
        for position in &atlas.mesh.positions[triangle * 3..triangle * 3 + 3] {
            records.extend(position.map(|v| v as f32));
        }
        for normal in &atlas.mesh.normals[triangle * 3..triangle * 3 + 3] {
            records.extend(normal.map(|v| v as f32));
        }
        for corner in corners {
            records.extend(
                receiver.uvs[corner * 2..corner * 2 + 2]
                    .iter()
                    .map(|v| *v as f32),
            );
        }
        for uv in &atlas.mesh.uvs[triangle * 3..triangle * 3 + 3] {
            records.extend(uv.map(|v| v as f32));
        }
    }
}

impl Session {
    /// The atlas of every assigned receiver of a composed project, as the CPU bake of
    /// that project lays it out. Nothing is compiled or baked.
    pub fn project_layouts(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectLayouts, Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        if !project.is_composed() {
            return Err(fail("Only composed projects have receiver layouts.".into()));
        }
        let prepared = self.prepare_project(project, revision, assets, cancelled)?;
        self.layouts_prepared(&prepared, cancelled)
    }

    /// [`Session::project_layouts`] of a prepared project ([`Session::prepare_project`]).
    pub fn layouts_prepared(
        &mut self,
        prepared: &PreparedProject,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectLayouts, Vec<Diagnostic>> {
        self.layouts_prepared_with_surface_maps(prepared, false, cancelled)
    }

    /// A real-time GPU baker interpolates ordinary triangle charts from their vertex records.
    /// It only samples the extra texel-to-surface map on a flat face snapped to a pattern lattice.
    /// Other consumers can still request every chart's map with [`Self::layouts_prepared`].
    pub fn layouts_prepared_with_surface_maps(
        &mut self,
        prepared: &PreparedProject,
        lattice_maps_only: bool,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectLayouts, Vec<Diagnostic>> {
        self.collect_layouts(prepared, lattice_maps_only, None, cancelled)
    }

    /// Visit the content key of every admitted chart in binding order. Two different
    /// input receivers can give the same layout. A caller holding its exact records
    /// and surface maps needs only the new material and placement binding.
    pub fn changed_layouts_prepared(
        &mut self,
        prepared: &PreparedProject,
        lattice_maps_only: bool,
        retained: &mut dyn FnMut(&str, &str, &[u8; 32]) -> bool,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectLayouts, Vec<Diagnostic>> {
        self.collect_layouts(prepared, lattice_maps_only, Some(retained), cancelled)
    }

    fn collect_layouts(
        &mut self,
        prepared: &PreparedProject,
        lattice_maps_only: bool,
        mut retained: Option<&mut dyn FnMut(&str, &str, &[u8; 32]) -> bool>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ProjectLayouts, Vec<Diagnostic>> {
        let PreparedProject {
            project,
            scene,
            transforms,
            ..
        } = prepared;
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        if !project.is_composed() {
            return Err(fail("Only composed projects have receiver layouts.".into()));
        }
        let mut layouts = ProjectLayouts {
            gutter: GUTTER,
            record: LAYOUT_RECORD,
            ..Default::default()
        };
        for assignment in &project.materials {
            // The live shader evaluates the period directly. The settled portable bake binds a
            // shared tile, so neither route needs a full-surface GPU atlas for this assignment.
            if lattice_maps_only
                && project.inspection == "final"
                && assignment.layers.is_empty()
                && !project
                    .material_lods
                    .get(&assignment.entry)
                    .is_some_and(|levels| !levels.is_empty())
                && let Some(source) = project.modules.get(&assignment.entry)
                && self
                    .program(&super::project::material_request(
                        project,
                        assignment,
                        source,
                        Vec::new(),
                    ))?
                    .surface_repeat(&assignment.parameters)
                    .is_some()
            {
                continue;
            }
            let ids: BTreeSet<String> = assignment.meshes.iter().cloned().collect();
            let mut request = layout_settings(project, assignment);
            for id in &ids {
                if let Some(density) = project.texel_densities.get(id) {
                    request.texel_densities.insert(id.clone(), *density);
                }
                if request.mapping == super::Mapping::Anchored
                    && let Some(anchor) = project.anchors.get(id)
                {
                    request.anchors.insert(id.clone(), *anchor);
                }
            }
            for receiver in receivers(scene, &ids, transforms) {
                if cancelled() {
                    return Err(fail("Project authoring cancelled.".into()));
                }
                let id = receiver.id.clone();
                let key = chart_key(&receiver, &request, lattice_maps_only);
                let cached = self
                    .runtime
                    .lookup(PREVIEW_LAYOUTS, &key)
                    .map_err(|error| fail(format!("{id}: {error}")))?;
                let named = project
                    .features
                    .get(&id)
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                let check_named = || {
                    crate::materialspec::program::NamedFeatures::validate(named)
                        .map_err(|message| fail(format!("{id}: {message}")))
                };
                let charts = match cached.as_deref() {
                    Some(Artifact::Layout(charts)) => {
                        check_named()?;
                        Arc::clone(charts)
                    }
                    _ => {
                        let atlas = Atlas::layout_for_request(receiver, &request)
                            .map_err(|message| fail(format!("{id}: {message}")))?;
                        check_named()?;
                        let charts = Arc::new(ChartRecords::new(atlas, lattice_maps_only));
                        let bytes = charts.records.capacity() * 4
                            + charts.surface.capacity() * 8
                            + charts.source_vertices.capacity() * 4
                            + size_of::<ChartRecords>()
                            + 128;
                        self.runtime
                            .retain(
                                PREVIEW_LAYOUTS,
                                key,
                                Artifact::Layout(Arc::clone(&charts)),
                                bytes,
                                false,
                            )
                            .map_err(|error| fail(format!("{id}: {error}")))?;
                        charts
                    }
                };
                // A fresh or evicted native session still validates the receiver even
                // when the client advertises a key that it acquired on another session.
                if retained
                    .as_mut()
                    .is_some_and(|held| held(&id, &assignment.id, charts.content_key()))
                {
                    continue;
                }
                let offset = layouts.records.len();
                layouts.records.extend_from_slice(&charts.records);
                layouts.receivers.push(ReceiverLayout {
                    id,
                    material: assignment.id.clone(),
                    width: charts.width,
                    height: charts.height,
                    density: charts.density,
                    triangles: charts.records.len() / LAYOUT_RECORD,
                    offset,
                    surface: charts.surface.clone(),
                    source_vertices: charts.source_vertices.clone(),
                });
            }
        }
        Ok(layouts)
    }

    /// Evaluates `names` (fields of the material assigned to `mesh`) at every texel of that
    /// receiver's atlas, as [`Session::bake_fields`] does for a single request: the receiver, its
    /// contacts and the request are the ones `build_project` bakes that mesh with. A name
    /// `stack.<k>/<field>` is a field of the slot's `k`-th layer (from 1), baked with that layer's
    /// module, parameters and seed, and the receiver's named features as the layer follows them
    /// (a GPU host composing the layers itself asks for the fields of a layer's plan this way).
    pub fn bake_project_fields(
        &mut self,
        project: &Project,
        mesh: &str,
        names: &[String],
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<FieldBake, Vec<Diagnostic>> {
        let prepared = self.prepare_project_fields(project, revision, assets, cancelled)?;
        self.bake_prepared_fields(&prepared, mesh, names, revision, assets, cancelled)
    }

    /// What describing, laying out and field-baking a scene project share: the project with its
    /// item models resolved (and what they report), the composed models and their scene. A host
    /// that wants several of those for one project prepares it once
    /// ([`Session::shade_prepared`], [`Session::layouts_prepared`],
    /// [`Session::bake_prepared_fields`]) instead of placing every item and composing every
    /// model again for each. It describes the project and the assets as they were when it was
    /// made.
    pub fn prepare_project(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PreparedProject, Vec<Diagnostic>> {
        self.begin_authoring(revision, &project.entry)?;
        self.prepare_project_model(project, revision, assets, cancelled)
    }

    /// Resolve a project after its host has started the authoring revision.
    pub(super) fn prepare_project_model(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PreparedProject, Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        // Item models bind their slots' meshes to materials (`Session::resolve_items`).
        let (resolved, placements) = self.resolve_items(project, assets, cancelled)?;
        let (mut project, items, groups) = match resolved {
            Some(items) => (items.project, Some(items.metadata), items.face_groups),
            None => (project.clone(), None, BTreeMap::new()),
        };
        if project.materials.len() > MAX_ASSIGNMENTS {
            return Err(fail(format!(
                "At most {MAX_ASSIGNMENTS} materials apply to one project."
            )));
        }
        super::material::precomputed::prepare_project(&mut project, assets)?;
        let (model, transforms) =
            self.compose_models(&project, placements, revision, assets, cancelled)?;
        let scene = model
            .scene_cancellable(revision as u32, cancelled)
            .map_err(&fail)?;
        if !project.surface_seams.is_empty() {
            let overlays = std::mem::take(&mut project.surface_seams);
            for mesh in &scene.manifest.meshes {
                if !overlays.contains_key(&mesh.id) {
                    continue;
                }
                let receiver =
                    super::Receiver::from_mesh(&scene, mesh, transforms.get(&mesh.id).copied());
                if let Some(seams) =
                    super::surface_seams::for_receiver(&overlays, &scene, mesh, &receiver)
                {
                    project.surface_seams.insert(mesh.id.clone(), seams);
                }
            }
        }
        Ok(PreparedProject {
            project,
            items,
            model,
            scene,
            transforms,
            touching: std::cell::OnceCell::new(),
            part_receivers: groups,
            part_edges: std::cell::OnceCell::new(),
        })
    }

    /// [`Session::prepare_project`] for field bakes, which only composed projects have.
    pub fn prepare_project_fields(
        &mut self,
        project: &Project,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PreparedProject, Vec<Diagnostic>> {
        if !project.is_composed() {
            return Err(vec![Diagnostic::message(
                &project.entry,
                "Only composed projects bake fields per mesh.",
            )]);
        }
        self.prepare_project(project, revision, assets, cancelled)
    }

    /// [`Session::bake_project_fields`] for one mesh of a prepared project.
    pub fn bake_prepared_fields(
        &mut self,
        prepared: &PreparedProject,
        mesh: &str,
        names: &[String],
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<FieldBake, Vec<Diagnostic>> {
        let project = &prepared.project;
        let fail = |message: String| vec![Diagnostic::message(&project.entry, message)];
        let (assignment, request) = prepared.sampling_request(mesh)?;
        // The names by the stack's material they are fields of: 0 the slot's own, k its k-th layer.
        let mut groups: BTreeMap<usize, Vec<(usize, String)>> = BTreeMap::new();
        for (at, name) in names.iter().enumerate() {
            let (material, field) = match name
                .strip_prefix("stack.")
                .and_then(|rest| rest.split_once('/'))
                .and_then(|(k, field)| Some((k.parse::<usize>().ok()?, field)))
            {
                Some((k, field)) if k >= 1 => (k, field.to_owned()),
                _ => (0, name.clone()),
            };
            groups.entry(material).or_default().push((at, field));
        }
        if groups.len() == 1 && groups.contains_key(&0) {
            return self.bake_fields(&request, revision, names, assets, cancelled);
        }
        let mut fields: Vec<Vec<f32>> = vec![Vec::new(); names.len()];
        let (mut width, mut height) = (0, 0);
        for (material, wanted) in groups {
            let request = if material == 0 {
                request.clone()
            } else {
                let layer = assignment.layers.get(material - 1).ok_or_else(|| {
                    fail(format!(
                        "Material {} has no layer stack.{material}.",
                        assignment.id
                    ))
                })?;
                let text = project.modules.get(&layer.entry).ok_or_else(|| {
                    fail(format!(
                        "Material {} uses missing module {}.",
                        assignment.id, layer.entry
                    ))
                })?;
                let mut features = request.features.clone();
                if let Some(own) = features.get_mut(mesh) {
                    *own = crate::materialspec::program::followed_features(own, &layer.follow);
                }
                Request {
                    entry: layer.entry.clone(),
                    source: text.clone(),
                    parameters: layer.parameters.clone(),
                    seed: layer.seed,
                    layers: Vec::new(),
                    features,
                    ..request.clone()
                }
            };
            let field_names: Vec<String> = wanted.iter().map(|(_, field)| field.clone()).collect();
            let baked = self.bake_fields(&request, revision, &field_names, assets, cancelled)?;
            (width, height) = (baked.width, baked.height);
            for ((at, _), texels) in wanted.iter().zip(baked.fields) {
                fields[*at] = texels;
            }
        }
        Ok(FieldBake {
            width,
            height,
            fields,
        })
    }

    /// Bakes the canonical normal map of a prepared receiver, including the samples beyond its charts.
    pub fn bake_prepared_normal(
        &mut self,
        prepared: &PreparedProject,
        mesh: &str,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<superspec_model::instances::ImageResource, Vec<Diagnostic>> {
        let (_, request) = prepared.sampling_request(mesh)?;
        self.bake_normal_map(&request, revision, assets, cancelled)
    }

    /// Stages the color pass for a receiver of the ordinary composed project.
    pub fn prepare_project_color_bake(
        &mut self,
        prepared: &PreparedProject,
        mesh: &str,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ColorBakeUpload, Vec<Diagnostic>> {
        let (_, request) = prepared.sampling_request(mesh)?;
        self.prepare_color_bake(&request, revision, assets, cancelled)
    }

    /// Stages a checked map for a receiver of the ordinary composed project.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_project_compute_bake(
        &mut self,
        prepared: &PreparedProject,
        mesh: &str,
        output: MaterialBakeOutput,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ComputeBakeUpload, Vec<Diagnostic>> {
        let (_, request) = prepared.sampling_request(mesh)?;
        self.prepare_compute_bake(&request, output, revision, assets, cancelled)
    }

    /// Stages a checked row interval of one prepared receiver.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_project_compute_bake_rows(
        &mut self,
        prepared: &PreparedProject,
        mesh: &str,
        output: MaterialBakeOutput,
        rows: MaterialBakeRows,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ComputeBakeUpload, Vec<Diagnostic>> {
        let (_, request) = prepared.sampling_request(mesh)?;
        self.prepare_compute_bake_rows(&request, output, rows, revision, assets, cancelled)
    }

    /// Reads reviewed texels through the exact property evaluator of a prepared receiver.
    pub fn read_project_property_samples(
        &mut self,
        prepared: &PreparedProject,
        mesh: &str,
        check: PropertySampleCheck<'_>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<[u8; 2]>, Vec<Diagnostic>> {
        let (_, request) = prepared.sampling_request(mesh)?;
        self.read_property_samples(&request, check, revision, assets, cancelled)
    }

    /// Reads canonical sRGB or roughness/metalness bytes at the checked source's atlas texels.
    pub fn read_project_sample_bytes(
        &mut self,
        prepared: &PreparedProject,
        mesh: &str,
        check: MaterialSampleCheck<'_>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<u8>, Vec<Diagnostic>> {
        let (_, request) = prepared.sampling_request(mesh)?;
        self.read_sample_bytes(&request, check, revision, assets, cancelled)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authoring::{Mapping, receiver};

    fn atlas(domain: [f64; 2], density: Option<f64>) -> Atlas {
        Atlas::new(
            receiver::swatch(domain),
            64,
            Mapping::Object,
            domain,
            [0., 0., -1.],
            super::super::Profile::Preview,
            density,
        )
        .unwrap()
    }

    #[test]
    fn metric_atlases_use_square_texels_on_skewed_receivers() {
        let density = 12.;
        for domain in [[1., 1.], [3., 2.], [1., 3.]] {
            let mut receiver = receiver::swatch(domain);
            for position in receiver.positions.chunks_exact_mut(3) {
                position[0] += 0.4 * position[1];
            }
            let atlas = Atlas::new(
                receiver,
                128,
                Mapping::Metric,
                domain,
                [0., 0., -1.],
                super::super::Profile::Preview,
                Some(density),
            )
            .unwrap();
            for triangle in atlas.mesh.indices.chunks_exact(3) {
                for edge in 0..3 {
                    let a = triangle[edge] as usize;
                    let b = triangle[(edge + 1) % 3] as usize;
                    let [ax, ay, az] = atlas.mesh.positions[a];
                    let [bx, by, bz] = atlas.mesh.positions[b];
                    let [au, av] = atlas.mesh.uvs[a];
                    let [bu, bv] = atlas.mesh.uvs[b];
                    let meters = (ax - bx).hypot(ay - by).hypot(az - bz);
                    let texels =
                        ((au - bu) * atlas.width as f64).hypot((av - bv) * atlas.height as f64);
                    assert!((texels - meters * density).abs() < 1e-8);
                }
            }
        }
    }

    #[test]
    fn fragmented_metric_walls_retain_density_and_world_projection() {
        // Cuts on adjacent slabs create a fan of long slivers. The wall's true
        // 16 × 8 m face fits comfortably at 128 texels/m. Rotate it in plan
        // so grouping cannot depend on an axis-aligned building.
        let angle = 0.42f64;
        let mut wall = receiver::swatch([16., 8.]);
        wall.positions.clear();
        wall.normals.clear();
        wall.uvs.clear();
        wall.indices.clear();
        let mut vertices = vec![[8., 4.]];
        let rim = [[0., 0.], [16., 0.], [16., 8.], [0., 8.]];
        for i in 0..4 {
            for k in 0..16 {
                let [a, b] = [rim[i], rim[(i + 1) % 4]];
                vertices.push(std::array::from_fn(|j| {
                    a[j] + (b[j] - a[j]) * f64::from(k) / 16.
                }));
            }
        }
        for [x, z] in vertices {
            wall.positions
                .extend([3. + x * angle.cos(), -2. + x * angle.sin(), z]);
            wall.normals.extend([angle.sin(), -angle.cos(), 0.]);
            wall.uvs.extend([x / 16., z / 8.]);
        }
        for i in 0..64 {
            wall.indices.extend([0, i + 1, (i + 1) % 64 + 1]);
        }
        let request = Request {
            mapping: Mapping::Metric,
            profile: super::super::Profile::Ultra,
            texel_density: Some(128.),
            ..Default::default()
        };
        let atlas = Atlas::layout_for_request(wall.clone(), &request).unwrap();
        assert_eq!(atlas.charts.len(), 1);
        assert!(atlas.width * atlas.height < 5_000_000);
        for triangle in atlas.mesh.indices.chunks_exact(3) {
            for (&a, &b) in triangle.iter().zip(triangle.iter().cycle().skip(1)) {
                let (a, b) = (a as usize, b as usize);
                let [ax, ay, az] = atlas.mesh.positions[a];
                let [bx, by, bz] = atlas.mesh.positions[b];
                let [au, av] = atlas.mesh.uvs[a];
                let [bu, bv] = atlas.mesh.uvs[b];
                let metres = (ax - bx).hypot(ay - by).hypot(az - bz);
                let texels =
                    ((au - bu) * atlas.width as f64).hypot((av - bv) * atlas.height as f64);
                assert!((texels - 128. * metres).abs() < 1e-8);
            }
        }
        let sample = atlas.sample(0, 0.3, 0.6).unwrap();
        let [x, y, z] = sample.world;
        let expected = [x * angle.cos() + y * angle.sin(), z];
        for (actual, expected) in sample.surface.into_iter().zip(expected) {
            assert!((expected - actual).abs() <= 0.5 / 128. + 1e-9);
        }
        // Give alternating sectors a different authored UV or a smooth normal at
        // their shared geometric center. Both seams retain independent chart gutters.
        for uv_seam in [true, false] {
            let mut seamed = wall.clone();
            let extra = (wall.positions.len() / 3) as u32;
            seamed.positions.extend_from_slice(&wall.positions[..3]);
            if uv_seam {
                seamed.uvs.extend([0.8, 0.8]);
                seamed.normals.extend_from_slice(&wall.normals[..3]);
            } else {
                seamed.uvs.extend_from_slice(&wall.uvs[..2]);
                seamed.normals.extend([0., -0.8, 0.6]);
            }
            for triangle in seamed.indices.chunks_exact_mut(3).step_by(2) {
                triangle[0] = extra;
            }
            let compact = Atlas::layout_for_request(seamed, &request).unwrap();
            assert_eq!(compact.density, 128.);
            assert_eq!(compact.charts.len(), 64);
            assert!(compact.charts.iter().all(|chart| chart.lattice.is_none()));
            for tri in 0..64 {
                let sample = compact.sample(tri, 0.4, 0.2).unwrap();
                let [x, y, z] = sample.world;
                assert!((sample.surface[0] - (x * angle.cos() + y * angle.sin())).abs() < 1e-8);
                assert!((sample.surface[1] - z).abs() < 1e-8);
            }
        }
    }

    #[test]
    fn implicit_metric_density_protects_near_detail_within_a_bounded_atlas() {
        use super::super::Profile;

        let mut receiver = receiver::swatch([4., 1.]);
        receiver.id = "threshold-top".into();
        let mut request = Request {
            resolution: 1024,
            profile: Profile::Production,
            mapping: Mapping::Metric,
            ..Request::default()
        };
        let production = Atlas::layout_for_request(receiver.clone(), &request).unwrap();
        assert_eq!(production.density, 128.);
        assert!(production.width <= request.resolution);
        assert!(production.height < production.width);

        request.profile = Profile::Ultra;
        let ultra = Atlas::layout_for_request(receiver.clone(), &request).unwrap();
        assert_eq!(ultra.density, 128.);
        request.texel_densities.insert(receiver.id.clone(), 20.);
        let coarse = Atlas::layout_for_request(receiver, &request).unwrap();
        assert_eq!(coarse.density, 20.);

        let mut long = receiver::swatch([48., 2.]);
        long.id = "wall".into();
        let atlas = Atlas::layout_for_request(long, &request).unwrap();
        assert_eq!(atlas.width, 1024);
        assert!(atlas.density > 20. && atlas.density < 22.);
        let swatch = Atlas::layout_for_request(receiver::swatch([4., 1.]), &request).unwrap();
        assert_eq!(swatch.width, request.resolution);
    }

    #[test]
    fn ultra_grows_receiver_atlases_without_reducing_requested_density() {
        use super::super::Profile;

        let domain = [3.2, 0.08];
        let mut request = Request {
            resolution: 2048,
            profile: Profile::Production,
            texel_density: Some(1024.),
            fit_texel_density: true,
            ..Request::default()
        };
        let fit = Atlas::layout_for_request(receiver::swatch(domain), &request).unwrap();
        assert_eq!(fit.width, 2048);
        assert!(fit.density < 1024.);

        request.fit_texel_density = false;
        request.profile = Profile::Ultra;
        let ultra = Atlas::layout_for_request(receiver::swatch(domain), &request).unwrap();
        assert_eq!(ultra.width, 4096);
        assert_eq!(ultra.density, 1024.);

        request.texel_density = Some(100_000.);
        let error = Atlas::layout_for_request(receiver::swatch([20., 20.]), &request)
            .err()
            .expect("oversized Ultra atlas must fail instead of dropping density");
        assert!(error.contains("multiple texture pages"), "{error}");
        request.fit_texel_density = true;
        let fitted = Atlas::layout_for_request(receiver::swatch([20., 20.]), &request).unwrap();
        assert_eq!(fitted.width, 2048);
        assert!(fitted.density > 90. && fitted.density < 103.);
    }

    #[test]
    fn production_authored_density_obeys_the_delivery_texture_edge() {
        let request = Request {
            texel_density: Some(256.),
            profile: super::super::Profile::Production,
            mapping: Mapping::Metric,
            ..Default::default()
        };
        // A tall chart near the edge fits its pixel allowance in a rectangular image.
        let exact = Atlas::layout_for_request(receiver::swatch([0.35, 48.]), &request).unwrap();
        assert_eq!(exact.density, 256.);
        assert!(exact.width.max(exact.height) > 12_000);
        assert!(exact.width.min(exact.height) < 128);
        for triangle in exact.mesh.indices.chunks_exact(3) {
            for (&a, &b) in triangle.iter().zip(triangle.iter().cycle().skip(1)) {
                let [a, b] = [a as usize, b as usize];
                let [ax, ay, az] = exact.mesh.positions[a];
                let [bx, by, bz] = exact.mesh.positions[b];
                let [au, av] = exact.mesh.uvs[a];
                let [bu, bv] = exact.mesh.uvs[b];
                let metres = (ax - bx).hypot(ay - by).hypot(az - bz);
                let texels =
                    ((au - bu) * exact.width as f64).hypot((av - bv) * exact.height as f64);
                assert!((texels - metres * exact.density).abs() < 1e-8);
            }
        }
        let oversized = Atlas::layout_for_request(receiver::swatch([100., 0.05]), &request);
        assert!(oversized.err().unwrap().contains("256 texels/m"));
    }

    #[test]
    fn anchored_face_resizes_crop_the_existing_pattern_block() {
        let density = 16.;
        let prepare = |low: f64, high: f64| {
            let mut wall = receiver::swatch([(high - low) / density, 1.]);
            for vertex in wall.positions.chunks_exact_mut(3) {
                vertex[0] += low / density;
            }
            let request = Request {
                resolution: 256,
                texel_density: Some(density),
                mapping: Mapping::Anchored,
                ..Default::default()
            };
            let atlas = Atlas::for_request(wall, &request).unwrap();
            assert_eq!(
                (atlas.width, atlas.height, atlas.density),
                (128, 20, density)
            );
            for (xyz, uv) in atlas.mesh.positions.iter().zip(&atlas.mesh.uvs) {
                assert!(
                    (xyz[0] - low / density).abs() < 1e-12
                        || (xyz[0] - high / density).abs() < 1e-12
                );
                // One more meter still covers exactly 16 more texels, including a subpixel crop.
                let origin = chart_surface(&atlas, &atlas.charts[0])[2] * density - 0.5;
                assert!(
                    (uv[0] * atlas.width as f64 - (xyz[0] * density - origin + GUTTER as f64))
                        .abs()
                        < 1e-10
                );
            }
            atlas
        };
        let original = prepare(-14.1, 63.2);
        let grown = prepare(-15.5, 63.9);
        let shrunk = prepare(-13.4, 62.2);
        for wall in [&original, &grown, &shrunk] {
            let chart = &wall.charts[0];
            assert_eq!(chart.width, 80 + 2 * GUTTER);
            for x in 0..chart.width {
                let (tri, u, v) = wall.texel(chart, x, GUTTER);
                let sample = wall.sample(tri, u, v).unwrap();
                // Check the unused reserve and both filter gutters against physical lattice coordinates.
                assert_eq!(
                    sample.surface[0],
                    (x as f64 - GUTTER as f64 - 16. + 0.5) / density
                );
                assert_eq!(sample.footprint, 1. / density);
            }
        }
        // Growth past cell 64 needs new space. Filling the entire next block speculatively
        // would exceed the work budget, so the chart takes its tight 81 cells.
        assert_eq!(prepare(-15.5, 64.1).charts[0].width, 81 + 2 * GUTTER);
        // Completing the block ending at cell 128 would exceed the existing texture.
        let tight = prepare(0., 121.5);
        assert_eq!(tight.charts[0].width, 122 + 2 * GUTTER);
    }

    #[test]
    fn seams_and_different_uv_gradients_keep_the_tight_lattice_chart() {
        let request = Request {
            resolution: 256,
            texel_density: Some(16.),
            mapping: Mapping::Anchored,
            ..Default::default()
        };
        let wall = receiver::swatch([4.8125, 1.]);
        let chart_width = |wall| {
            let atlas = Atlas::for_request(wall, &request).unwrap();
            assert_eq!(atlas.charts.len(), 1);
            atlas.charts[0].width
        };
        assert_eq!(chart_width(wall.clone()), 80 + 2 * GUTTER);
        // A continuous diagonal can join triangles with different rates of UV change.
        let mut bent = wall.clone();
        bent.uvs[6] = 0.5;
        assert_eq!(chart_width(bent), 77 + 2 * GUTTER);
        // Split vertices on that same diagonal and move the second island.
        let mut split = wall;
        split.positions.extend_from_within(0..3);
        split.positions.extend_from_within(6..9);
        split.normals.extend([0., -1., 0.].repeat(2));
        split.uvs.extend([1., 0., 2., 1.]);
        split.indices[3..].copy_from_slice(&[4, 5, 3]);
        assert_eq!(chart_width(split), 77 + 2 * GUTTER);
    }

    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    #[test]
    fn compact_chart_sites_reproduce_physical_coordinates_including_gutters() {
        let wall = receiver::swatch([2.1, 1.3]);
        for mapping in [Mapping::Uv, Mapping::Metric, Mapping::Anchored] {
            let request = Request {
                mapping,
                resolution: 64,
                texel_density: Some(16.),
                anchors: BTreeMap::from([(
                    wall.id.clone(),
                    crate::authoring::Anchor {
                        origin: [0.; 3],
                        u: [1., 0., 0.],
                        v: [0., 0., 1.],
                    },
                )]),
                ..Default::default()
            };
            let atlas = Atlas::for_request(wall.clone(), &request).unwrap();
            for chart in &atlas.charts {
                for y in 0..chart.height {
                    for x in 0..chart.width {
                        let (tri, u, v) = atlas.texel(chart, x, y);
                        let expected = atlas.sample(tri, u, v).unwrap();
                        let [a, b, c, _] = atlas.sample_basis(chart, tri).unwrap();
                        let (u, v) = if chart.rectangular_sites() {
                            (
                                x as f64 / (chart.width - 1) as f64,
                                y as f64 / (chart.height - 1) as f64,
                            )
                        } else {
                            (u, v)
                        };
                        for (a, b, c, expected) in [
                            (
                                a.surface.as_slice(),
                                b.surface.as_slice(),
                                c.surface.as_slice(),
                                expected.surface.as_slice(),
                            ),
                            (&a.uv, &b.uv, &c.uv, &expected.uv),
                            (&a.world, &b.world, &c.world, &expected.world),
                        ] {
                            for lane in 0..a.len() {
                                let [a, b, c] = [a[lane], b[lane], c[lane]].map(|n| n as f32);
                                let actual = a + (u as f32) * (b - a) + (v as f32) * (c - a);
                                assert!((f64::from(actual) - expected[lane]).abs() < 1e-5);
                            }
                        }
                    }
                }
            }
            let mut curved = wall.clone();
            curved.normals[..3].copy_from_slice(&[0., 0., 1.]);
            let atlas = Atlas::for_request(curved, &request).unwrap();
            assert!(
                atlas
                    .charts
                    .iter()
                    .any(|c| c.triangles().any(|t| atlas.sample_basis(c, t).is_none()))
            );
        }
    }

    #[test]
    fn gpu_lattice_surface_matches_cpu_pixel_owners_with_varying_normals() {
        for smooth in [false, true] {
            let mut wall = receiver::swatch([1., 1.]);
            if smooth {
                // Split the diagonal's two vertices so the triangles can carry
                // independent normals and project the same point along different axes.
                wall.positions.extend_from_within(0..3);
                wall.positions.extend_from_within(6..9);
                wall.uvs.extend_from_within(0..2);
                wall.uvs.extend_from_within(4..6);
                wall.normals.truncate(9);
                wall.normals.extend([1., 0., 0.].repeat(3));
                wall.indices[3..].copy_from_slice(&[4, 5, 3]);
            }
            let request = Request {
                resolution: 64,
                texel_density: Some(32.),
                mapping: Mapping::Anchored,
                anchors: BTreeMap::from([(
                    wall.id.clone(),
                    crate::authoring::Anchor {
                        origin: [0.; 3],
                        u: [1., 0., 0.],
                        v: [0., 0., 1.],
                    },
                )]),
                ..Default::default()
            };
            let cpu = Atlas::for_request(wall.clone(), &request).unwrap();
            assert!(cpu.charts.iter().any(|c| !c.owners.is_empty()));
            let expected: Vec<_> = cpu
                .charts
                .iter()
                .flat_map(|chart| chart_surface(&cpu, chart))
                .collect();
            let unowned = Atlas::layout_for_request(wall, &request).unwrap();
            let first_triangle: Vec<_> = unowned
                .charts
                .iter()
                .flat_map(|chart| chart_surface(&unowned, chart))
                .collect();
            assert_eq!(first_triangle != expected, smooth);
            let gpu = ChartRecords::new(unowned, true);
            assert_eq!(gpu.surface, expected);
        }
    }

    /// A layer that follows `base` as its `follow` measures to the receiver's base by its own
    /// name; the receiver's other names stay, and a name the layer takes as its own is not also
    /// the receiver's.
    #[test]
    fn a_layer_sees_the_features_it_follows_by_its_own_names() {
        let feature = |name: &str| crate::materialspec::program::NamedFeature {
            name: name.into(),
            points: vec![[0., 0., 0.], [1., 0., 0.]],
            closed: false,
            zone: None,
        };
        let features = [feature("base"), feature("sill"), feature("follow")];
        use crate::materialspec::program::{Follow, followed_features};
        let follow = BTreeMap::from([("follow".to_owned(), Follow::from("base"))]);
        let names: Vec<String> = followed_features(&features, &follow)
            .into_iter()
            .map(|feature| feature.name)
            .collect();
        assert_eq!(names, ["base", "follow", "sill"]);
        assert_eq!(followed_features(&features, &BTreeMap::new()).len(), 3);
        // A list follows several: the layer's one name holds the polylines of all of them.
        let both = BTreeMap::from([(
            "follow".to_owned(),
            Follow::Many(vec!["sill".into(), "base".into()]),
        )]);
        let names: Vec<String> = followed_features(&features, &both)
            .into_iter()
            .map(|feature| feature.name)
            .collect();
        assert_eq!(names, ["base", "follow", "sill", "follow"]);
        // One name in a list is the name itself, and a list's order and repeats say nothing.
        assert_eq!(
            Follow::Many(vec!["base".into()]).normalized(),
            Follow::from("base")
        );
        assert_eq!(
            Follow::Many(vec!["sill".into(), "base".into(), "sill".into()]).normalized(),
            Follow::Many(vec!["base".into(), "sill".into()])
        );
        assert_eq!(
            serde_json::to_string(&follow).unwrap(),
            r#"{"follow":"base"}"#
        );
    }

    /// Reads a record the way a renderer does and checks it against the atlas's own sampling.
    #[test]
    fn records_reproduce_the_atlas_texels() {
        for (domain, density) in [
            ([1., 1.], None),
            ([2., 0.5], None),
            ([0.25, 0.25], Some(64.)),
        ] {
            let atlas = atlas(domain, density);
            let mut records = Vec::new();
            write_records(&atlas, &mut records);
            assert_eq!(records.len(), 2 * LAYOUT_RECORD);
            for chart in &atlas.charts {
                for y in 0..chart.height {
                    for x in 0..chart.width {
                        let (triangle, u, v) = atlas.texel(chart, x, y);
                        let expected = atlas.sample(triangle, u, v).unwrap();
                        let record = &records[triangle * LAYOUT_RECORD..][..LAYOUT_RECORD];
                        assert_eq!(
                            &record[..4],
                            &[chart.x, chart.y, chart.width, chart.height].map(|n| n as f32)
                        );
                        // The renderer's texel-to-leg mapping (see atlas.ts), independent of `Atlas::texel`.
                        let inner = [record[2] - 4., record[3] - 4.];
                        let place = |texel: usize, axis: usize| {
                            let at = ((texel as f32 + 0.5 - 2.) / inner[axis]).clamp(0., 1.);
                            let count = record[5 + axis];
                            if count < inner[axis] {
                                ((at * count).floor().min(count - 1.) + 0.5) / count
                            } else {
                                at
                            }
                        };
                        let (s, t) = (place(x, 0), place(y, 1));
                        let turn = record[4] as u8;
                        let (mut a, mut b) = if turn & 1 == 1 { (t, 1. - s) } else { (s, t) };
                        // A texel on the diagonal belongs to either triangle of the pair.
                        let second = a + b > 1.;
                        if (a + b - 1.).abs() > 1e-5 {
                            assert_eq!(second, record[7] == 2., "role at {x},{y}");
                        }
                        if turn >= 2 {
                            (a, b) = (1. - a, 1. - b);
                        }
                        for axis in 0..3 {
                            let world = record[8 + axis] * (1. - a - b)
                                + record[11 + axis] * a
                                + record[14 + axis] * b;
                            assert!(
                                (f64::from(world) - expected.world[axis]).abs() < 1e-4,
                                "world at {x},{y}"
                            );
                        }
                    }
                }
            }
            // Atlas UVs are the baked mesh's own.
            for (triangle, uvs) in atlas.mesh.uvs.chunks_exact(3).enumerate() {
                let record = &records[triangle * LAYOUT_RECORD..][..LAYOUT_RECORD];
                for (corner, uv) in uvs.iter().enumerate() {
                    assert_eq!(record[32 + corner * 2], uv[0] as f32);
                    assert_eq!(record[33 + corner * 2], uv[1] as f32);
                }
            }
        }
    }
}
