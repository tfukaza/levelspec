pub(crate) mod artifacts;
mod bake;
pub(crate) mod crease_signal;
mod tint_factor;
mod encode;
mod field_inputs;
mod gpu;
#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_env = "msvc",
    target_arch = "x86_64"
))]
mod gpu_normals;
mod layer_compute;
pub(super) mod layer_preview;
mod lods;
#[cfg(feature = "authoring")]
mod planar;
mod planes;
pub(super) mod precomputed;
mod property_samples;
mod receiver_batch;
mod receiver_plans;
pub(crate) mod repeated;
mod session;
mod share;
#[cfg(test)]
mod tests;

use super::{
    Artifact, Diagnostic, Output, Request, Session,
    receiver::{self, Atlas, Chart},
};
use crate::{
    materialspec::program::{self, Inputs, Program},
    runtime::{
        dependencies::Node,
        store::{ContentKey, Retention},
    },
};
use bake::{BLOCK_ROWS, Row, atlas_rows, neighbor_texel, queries_features, receiver_evaluator};
use encode::BakedImage;
#[cfg(feature = "authoring")]
pub use planar::{PlanarMaterialChart, PlanarMaterialMaps, PreparedPlanarMaterials};
pub use planes::{ColorBakeUpload, ComputeBakeUpload, FieldBake};
pub(crate) use precomputed::precomputed_images;
pub use property_samples::{MAX_PROPERTY_SAMPLE_CHECK, MaterialSampleCheck, PropertySampleCheck};
use session::{dependency, image_digest, json, node, source_nodes};
use sha2::{Digest, Sha256};
pub(crate) use share::Distribution;
pub use share::PendingBake;
use std::{collections::BTreeMap, sync::Arc};
use superspec_model::instances::ImageResource;
use superspec_types::material::{
    AlphaMode, LiveOperation as LiveDescriptor, Material,
    shader::PublishedWgsl,
};
#[cfg(test)]
use tests::{BAKED, FIELDS_BAKED, INTRINSIC, LAYER_BAKES, PLANE_BAKES, PLANES};

/// The baked maps of a receiver. Each is baked from only the outputs it reads, so an edit that
/// cannot change an output keeps the map baked from it, and a bake after a small edit evaluates
/// only the outputs that edit can reach.
///
/// Errors are deterministic. A request whose parameters are invalid, or whose maps' fingerprints
/// cannot be formed, matches no retained map, so building it bakes (and fails with the parameter
/// diagnostic) whatever is retained. A map that fails to bake is never retained, and a retained
/// map was baked from the same inputs its outputs read, so no error can hide in it; when several
/// maps being baked would fail, the one evaluation pass reports its first failing sample (texel
/// order) and, within it, its first failing output (alphabetical order), exactly as a bake of
/// those outputs alone would. The limits on a sample's steps and a row's operations apply to the
/// outputs a build evaluates: a rebake that evaluates fewer outputs than a full bake can finish
/// where evaluating them all would exceed a limit.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Group {
    /// Base color, with opacity as alpha.
    Color,
    /// The relief normal: height, receiver normal and normal offset.
    Normal,
    /// Roughness and metalness.
    Properties,
    /// Emission.
    Emissive,
    /// Fields that live renderer operations read.
    Live,
    /// A preview of one field or channel: always every output, one map.
    Inspection,
}

impl Group {
    const MAPS: [Group; 5] = [
        Group::Color,
        Group::Normal,
        Group::Properties,
        Group::Emissive,
        Group::Live,
    ];

    fn name(self) -> &'static str {
        match self {
            Group::Color => "color",
            Group::Normal => "normal",
            Group::Properties => "properties",
            Group::Emissive => "emissive",
            Group::Live => "live",
            Group::Inspection => "inspection",
        }
    }

    /// The program outputs this group's map is baked from.
    fn outputs(self) -> program::OutputSet {
        use program::OutputSet as O;
        match self {
            Group::Color => O::BASE_COLOR.union(O::OPACITY),
            Group::Normal => O::HEIGHT.union(O::RECEIVER_NORMAL).union(O::NORMAL_OFFSET),
            Group::Properties => O::ROUGHNESS.union(O::METALNESS),
            Group::Emissive => O::EMISSIVE,
            Group::Live => O::NONE,
            Group::Inspection => O::ALL,
        }
    }
}

/// A set of groups.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Groups(u8);

impl Groups {
    const NONE: Self = Self(0);
    const MAPS: Self = Self(31);

    fn of(group: Group) -> Self {
        Self(1 << group as u8)
    }
    fn contains(self, group: Group) -> bool {
        self.0 & Self::of(group).0 != 0
    }
    fn with(self, group: Group) -> Self {
        Self(self.0 | Self::of(group).0)
    }
    fn without(self, group: Group) -> Self {
        Self(self.0 & !Self::of(group).0)
    }
    fn is_empty(self) -> bool {
        self.0 == 0
    }
    fn contains_all(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }
    fn iter(self) -> impl Iterator<Item = Group> {
        [
            Group::Color,
            Group::Normal,
            Group::Properties,
            Group::Emissive,
            Group::Live,
            Group::Inspection,
        ]
        .into_iter()
        .filter(move |group| self.contains(*group))
    }
    /// The groups whose per-texel data a bake of these groups evaluates. A preview of a field
    /// evaluates every output.
    fn rows(self) -> Self {
        if self.contains(Group::Inspection) {
            Self::MAPS
        } else {
            Self(self.0 & Self::MAPS.0)
        }
    }
    fn outputs(self) -> program::OutputSet {
        self.iter().fold(program::OutputSet::NONE, |set, group| {
            set.union(group.outputs())
        })
    }
}

/// Retention of kept field planes: a partition of its own, bounded apart from the build graph's
/// (which is the Session's one 128 MiB store), and dropped by `Session::clear` with the rest.
const FIELD_PLANES: Retention = Retention {
    name: "material-fields",
    bytes: 48 * 1024 * 1024,
    entries: 64,
};
/// Fields cheaper than this are recomputed rather than kept.
const MIN_FIELD_STEPS: usize = 24;
/// Most a single bake adds to the plane partition (it evicts the least recently used beyond it).
const FIELD_CAPTURE_BYTES: usize = 24 * 1024 * 1024;

/// The fields one receiver's bake reads from earlier bakes and keeps for later ones.
#[derive(Default)]
struct FieldPlan {
    injected: Vec<Arc<BakedReceiver>>,
    /// Fields with no plane yet, costliest first: field index, components of its value (0 for a
    /// boolean) and the key its plane is kept under. A bake keeps as many as the run's budget allows.
    capture: Vec<(usize, usize, ContentKey)>,
    /// Kept planes that lack texels some earlier sample did not fill, with their keys: a bake that
    /// computes the field there completes a copy, which replaces the plane.
    completing: Vec<(ContentKey, Arc<BakedReceiver>)>,
    /// The intrinsic fields among `capture`, by field index, with the key of the field's
    /// raster, which no receiver's layout enters.
    intrinsic: BTreeMap<usize, ContentKey>,
}

/// The intrinsic rasters a build reads and adds to, by key. They start as copies of the kept
/// ones, every receiver of the build reads and fills the same copies, and a build that finishes
/// keeps the ones that changed.
type Rasters = BTreeMap<ContentKey, WorkingRaster>;

#[derive(Default)]
struct WorkingRaster {
    raster: IntrinsicRaster,
    /// Whether a second layout has asked for the field's values. Mapping a receiver onto the
    /// lattice costs a pass over its samples, and most fields are only ever baked for one
    /// layout, so the first layout leaves just this mark (an empty raster) and the raster is
    /// filled from the second on.
    shared: bool,
    /// Whether the build changed what is kept: values, or the mark.
    changed: bool,
}

/// Retention of intrinsic rasters (see [IntrinsicRaster]).
const INTRINSIC_RASTERS: Retention = Retention {
    name: "material-intrinsic",
    bytes: 64 * 1024 * 1024,
    // Most entries are the marks of fields one layout has baked, which hold nothing.
    entries: 512,
};
/// Bytes one intrinsic raster holds at most; values beyond are simply not kept.
const INTRINSIC_RASTER_BYTES: usize = 24 * 1024 * 1024;
/// Lattice points along a raster tile's edge.
const RASTER_TILE: i64 = 64;

/// A point of the lattice an intrinsic raster is indexed by: the bits of the sample's footprint
/// (the lattice step), and the whole numbers `i`, `j` with `surface = ((i, j) + 0.5) * step`
/// exactly.
type LatticePoint = (u64, i64, i64);

/// The values an intrinsic field takes at positions of the material's own domain, kept apart
/// from any receiver: the field reads nothing of a sample but its surface position and
/// footprint, so two samples with the same bits of both have the same value, on whatever
/// receiver and at whatever texel they fall. The raster is keyed by the program, the decoded
/// images, the field and the parameters and seed it reads; inside, values are found by lattice
/// point, in tiles. A sample that is not exactly on its footprint's lattice is never looked up or
/// kept, so reading the raster cannot change a baked value.
#[derive(Clone, Default)]
pub(crate) struct IntrinsicRaster {
    /// By footprint bits and tile; each tile holds the four numbers of a plane texel for
    /// `RASTER_TILE` squared points, NaN in the fourth where it holds none.
    tiles: BTreeMap<LatticePoint, Box<[f64]>>,
    /// Bytes this raster holds at most; [`INTRINSIC_RASTER_BYTES`] where zero.
    cap: usize,
    /// Points given a value.
    points: usize,
}

/// Retention of the rasters of intrinsic outputs of a layered stack's materials (see
/// [IntrinsicRaster]): the base's values by position of its own domain, which a resized
/// receiver, another receiver and another stack over the same base read instead of evaluating.
const INTRINSIC_OUTPUTS: Retention = Retention {
    name: "material-intrinsic-outputs",
    bytes: if cfg!(target_arch = "wasm32") {
        96 * 1024 * 1024
    } else {
        512 * 1024 * 1024
    },
    entries: 256,
};
/// Bytes one raster of an intrinsic output holds at most: the lattice points of a 1024 px
/// atlas, or a quarter of a 2048 px one, natively; a third of that in Wasm.
const INTRINSIC_OUTPUT_BYTES: usize = if cfg!(target_arch = "wasm32") {
    40 * 1024 * 1024
} else {
    128 * 1024 * 1024
};
/// Retention of the planes of layered stacks, apart from the build graph's store (a 2048 px
/// atlas's base color alone is 96 MiB): a layer or base edit, or a layer added or removed, finds
/// the planes it cannot change here.
const LAYER_PLANES: Retention = Retention {
    name: "material-layer-planes",
    bytes: if cfg!(target_arch = "wasm32") {
        192 * 1024 * 1024
    } else {
        1536 * 1024 * 1024
    },
    entries: 1024,
};

impl IntrinsicRaster {
    /// The lattice point `sample` is exactly on, if it is on one.
    fn point(sample: &program::Sample) -> Option<LatticePoint> {
        let step = sample.footprint;
        if !(step.is_finite() && step > 0.) {
            return None;
        }
        let along = |position: f64| {
            let index = (position / step - 0.5).round();
            ((index + 0.5) * step == position && index.abs() < 1e12).then_some(index as i64)
        };
        Some((
            step.to_bits(),
            along(sample.surface[0])?,
            along(sample.surface[1])?,
        ))
    }
    fn slot((step, i, j): LatticePoint) -> (LatticePoint, usize) {
        let tile = (step, i.div_euclid(RASTER_TILE), j.div_euclid(RASTER_TILE));
        let within = j.rem_euclid(RASTER_TILE) * RASTER_TILE + i.rem_euclid(RASTER_TILE);
        (tile, within as usize * 4)
    }
    fn get(&self, point: LatticePoint) -> Option<[f64; 4]> {
        let (tile, at) = Self::slot(point);
        let values = &self.tiles.get(&tile)?[at..at + 4];
        (!values[3].is_nan()).then(|| [values[0], values[1], values[2], values[3]])
    }
    fn put(&mut self, point: LatticePoint, value: [f64; 4]) {
        let (tile, at) = Self::slot(point);
        let cap = if self.cap == 0 {
            INTRINSIC_RASTER_BYTES
        } else {
            self.cap
        };
        if !self.tiles.contains_key(&tile) && self.bytes() >= cap {
            return;
        }
        let values = self.tiles.entry(tile).or_insert_with(|| {
            [0., 0., 0., f64::NAN]
                .repeat((RASTER_TILE * RASTER_TILE) as usize)
                .into()
        });
        if values[at + 3].is_nan() {
            self.points += 1;
        }
        values[at..at + 4].copy_from_slice(&value);
    }
    fn bytes(&self) -> usize {
        self.tiles.len() * ((RASTER_TILE * RASTER_TILE) as usize * 32 + 64) + 64
    }
}

/// The texels of an atlas whose samples are exactly on their footprint's lattice, with their
/// lattice points. A chart whose first inner texel is not is skipped whole, so a receiver that
/// does not qualify costs a sample a chart.
fn lattice_points(atlas: &Atlas) -> Vec<(usize, LatticePoint)> {
    let mut points = Vec::new();
    let point = |chart: &Chart, x: usize, y: usize| {
        let (triangle, u, v) = atlas.texel(chart, x, y);
        IntrinsicRaster::point(&atlas.sample(triangle, u, v).ok()?)
    };
    for chart in &atlas.charts {
        let inner = receiver::GUTTER.min(chart.width - 1).min(chart.height - 1);
        if point(chart, inner, inner).is_none() {
            continue;
        }
        for y in 0..chart.height {
            for x in 0..chart.width {
                if let Some(found) = point(chart, x, y) {
                    points.push(((chart.y + y) * atlas.width + chart.x + x, found));
                }
            }
        }
    }
    points
}

/// The part of a field identity shared by every receiver of this request.
fn field_input_key(
    program: &Program,
    dependencies: &program::Dependencies,
    inputs: &Inputs,
    image_key: impl Fn(&str) -> ContentKey,
    field: usize,
) -> ContentKey {
    let fingerprint = program
        .input_fingerprint(inputs, dependencies)
        .unwrap_or_else(|error| error.to_string().into_bytes());
    let mut digest = Sha256::new();
    for part in [
        b"material-field-inputs-v2".as_slice(),
        session::MATERIAL_LANGUAGE.as_bytes(),
        &program.expression_keys().fields[&program.metadata().fields[field].name],
        &(field as u32).to_le_bytes(),
        &fingerprint,
    ] {
        digest.update((part.len() as u64).to_le_bytes());
        digest.update(part);
    }
    for name in &dependencies.images {
        digest.update((name.len() as u64).to_le_bytes());
        digest.update(name.as_bytes());
        digest.update(image_key(name));
    }
    digest.finalize().into()
}

/// Complete the identity with the sampling layout and the bound planes the field reads.
fn field_plane_key(
    input_key: &ContentKey,
    layout: &ContentKey,
    dependencies: &program::Dependencies,
    planes: &[(String, ContentKey)],
) -> ContentKey {
    let mut digest = Sha256::new();
    digest.update(b"material-field-plane-v2");
    digest.update(input_key);
    digest.update(layout);
    for (name, key) in planes {
        if dependencies.externals.contains(name) {
            digest.update((name.len() as u64).to_le_bytes());
            digest.update(name.as_bytes());
            digest.update(key);
        }
    }
    digest.finalize().into()
}

/// The planes a request binds to the external inputs `program` reads, for each receiver: input
/// name, and the node of the plane. Inputs the request binds nothing to read their fallback. A
/// request that binds none holds nothing here, so builds without planes allocate as they always
/// did.
#[derive(Default)]
struct BoundPlanes {
    receivers: Vec<Vec<(String, String)>>,
    /// The request's other materials that planes are baked from, by their name in the request.
    sources: BTreeMap<String, Source>,
    /// Every plane node of the build, by id: the entry's and, in a layered build, the ones the
    /// materials of the stack read from each other.
    nodes: BTreeMap<String, PlaneNode>,
}

/// One plane node: the receiver it covers, the input name it is read as, and its source.
struct PlaneNode {
    index: usize,
    name: String,
    bound: Bound,
    /// A layered stack's plane: the planes its value reads, by input name and node id.
    reads: Vec<(String, String)>,
}

impl PlaneNode {
    /// Whether this is a plane of a layered stack, which no entry program's key enters.
    fn layered(id: &str) -> bool {
        id.contains('@')
    }
}

/// Where a bound plane's values come from.
enum Bound {
    Seams {
        channel: super::surface_seams::Channel,
        overlays: Arc<[crate::geometry_recipes::definition::ResolvedSurfaceSeam]>,
    },
    /// An encoded plane a host supplied.
    Asset(Arc<[u8]>),
    /// A value (field or output) of one of the request's other materials, baked in this build.
    Material { material: String, value: String },
}

/// Another material of the request, evaluated over the same receivers to make planes.
struct Source {
    program: Arc<Program>,
    /// The request as that material's own: its entry, source, parameters and seed.
    request: Request,
    table: program::DependencyTable,
    /// In a layered build, the material of the stack and the value whose plane each input of
    /// this one reads (`base.<channel>`: the channel of the one beneath that last changed it).
    /// Its other inputs read the request's planes of the receiver by name.
    bindings: BTreeMap<String, (String, String)>,
    /// The receiver feature each named feature it measures to follows (see `Layer::follow`).
    follow: BTreeMap<String, program::Follow>,
}

impl std::ops::Index<usize> for BoundPlanes {
    type Output = [(String, String)];
    fn index(&self, receiver: usize) -> &Self::Output {
        self.receivers.get(receiver).map_or(&[], Vec::as_slice)
    }
}

/// The id of the node of a plane of receiver `index` read as input `name`: from an asset or a
/// value the entry binds by name, or (`producer`) a value of a material of a layered stack, which
/// several materials of the stack read under one name.
fn plane_id(index: usize, name: &str, producer: Option<&str>) -> String {
    match producer {
        None => format!("plane/{index}/{name}"),
        Some(material) => format!("plane/{index}/{name}@{material}"),
    }
}

/// A layered request's stack: the materials it bakes planes of and which plane each input reads.
#[derive(Default)]
struct Chain {
    /// The base and then the layers, lowest first, by their material name in the build, with
    /// their requests and the features they follow.
    materials: Vec<(
        String,
        program::MaterialRequest,
        BTreeMap<String, program::Follow>,
    )>,
    /// For the composite entry, the material and value each input reads: `base.<channel>` the
    /// channel of the material that last changed it, `live.<k>` a field of the base that its
    /// live operations read.
    entry: BTreeMap<String, (String, String)>,
    /// For each material of the stack, the material and channel each of its `base.<channel>`
    /// inputs reads.
    reads: BTreeMap<String, BTreeMap<String, (String, String)>>,
    /// The last producer of every channel before adapting it for the public surface.
    channels: BTreeMap<String, String>,
    /// The base's live operations, their inputs renamed to the composite's fields that read the
    /// base's fields through planes.
    live: Vec<program::LiveOperation>,
}

pub(super) struct CheckedLayerStack {
    pub(super) programs: Vec<Arc<Program>>,
    pub(super) reads: BTreeMap<String, BTreeMap<String, (String, String)>>,
    pub(super) channels: BTreeMap<String, String>,
}

/// Values of one material a plane bake holds at most: a plane of exact values is 32 bytes a
/// texel, so one receiver's planes of one material stay within 16 times that.
const MAX_SOURCE_VALUES: usize = 16;
/// Bytes for a full-precision plane over the largest admitted RGBA image.
const PLANE_NODE_BYTES: usize = superspec_types::limits::MAX_IMAGE_BYTES * 8 + 64;

impl Session {
    fn bound_planes(
        &mut self,
        program: &Program,
        request: &Request,
        receivers: &[super::Receiver],
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        chain: Option<&Chain>,
        selected: Option<&std::collections::BTreeSet<String>>,
    ) -> Result<BoundPlanes, Vec<Diagnostic>> {
        let externals = &program.metadata().externals;
        if externals.is_empty()
            || (request.planes.is_empty() && request.surface_seams.is_empty() && chain.is_none())
        {
            return Ok(BoundPlanes::default());
        }
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        let mut bound = BoundPlanes::default();
        // The stack's materials, each reading the planes of the ones beneath it.
        for (name, wanted, follow) in chain.map_or(&[][..], |chain| &chain.materials) {
            let mut source = self.plane_source(request, wanted, assets)?;
            source.bindings = chain
                .and_then(|chain| chain.reads.get(name))
                .cloned()
                .unwrap_or_default();
            source.follow = follow.clone();
            bound.sources.insert(name.clone(), source);
        }
        for (index, receiver) in receivers.iter().enumerate() {
            let mut planes = Vec::new();
            for external in externals {
                if selected.is_some_and(|names| !names.contains(&external.name)) {
                    continue;
                }
                if let Some((producer, value)) =
                    chain.and_then(|chain| chain.entry.get(&external.name))
                {
                    let id = chain_plane(
                        &mut bound,
                        request,
                        receiver,
                        index,
                        &external.name,
                        (producer, value),
                        assets,
                    )
                    .map_err(&fail)?;
                    planes.push((external.name.clone(), id));
                    continue;
                }
                if let Some(id) = seam_plane(&mut bound, request, receiver, index, &external.name) {
                    planes.push((external.name.clone(), id));
                    continue;
                }
                let source = request
                    .planes
                    .get(&receiver.id)
                    .and_then(|named| named.get(&external.name));
                let id = plane_id(index, &external.name, None);
                match source {
                    None => continue,
                    Some(super::PlaneSource::Asset(asset)) => {
                        let bytes = assets(asset).map_err(|e| fail(format!("{asset}: {e}")))?;
                        bound.nodes.insert(
                            id.clone(),
                            PlaneNode {
                                index,
                                name: external.name.clone(),
                                bound: Bound::Asset(bytes),
                                reads: Vec::new(),
                            },
                        );
                    }
                    Some(super::PlaneSource::Material { material, value }) => {
                        if chain.is_some() && selected.is_some() {
                            return Err(fail(format!(
                                "Input '{}' of a layered stack reads an asset plane or the surface beneath, not another material.",
                                external.name
                            )));
                        }
                        if !bound.sources.contains_key(material) {
                            let wanted = request.materials.get(material).ok_or_else(|| {
                                fail(format!(
                                    "External input '{}' names the material '{material}', which the request does not list.",
                                    external.name
                                ))
                            })?;
                            let source = self.plane_source(request, wanted, assets)?;
                            bound.sources.insert(material.clone(), source);
                        }
                        let source = &bound.sources[material];
                        if source_value(&source.program, &source.table, value).is_none() {
                            return Err(fail(format!(
                                "Material '{material}' has no field '{value}', and no such output a plane can hold."
                            )));
                        }
                        bound.nodes.insert(
                            id.clone(),
                            PlaneNode {
                                index,
                                name: external.name.clone(),
                                bound: Bound::Material {
                                    material: material.clone(),
                                    value: value.clone(),
                                },
                                reads: Vec::new(),
                            },
                        );
                    }
                }
                planes.push((external.name.clone(), id));
            }
            if chain.is_none() && planes.len() > MAX_SOURCE_VALUES {
                return Err(fail(format!(
                    "A receiver binds at most {MAX_SOURCE_VALUES} planes."
                )));
            }
            bound.receivers.push(planes);
        }
        // Every plane of one material of a stack over a receiver reads all the planes any of
        // them reads, so one pass bakes them all: a cold build evaluates each material once.
        let mut union: BTreeMap<(usize, String), Vec<(String, String)>> = BTreeMap::new();
        for (id, plane) in &bound.nodes {
            if let (true, Bound::Material { material, .. }) = (PlaneNode::layered(id), &plane.bound)
            {
                let reads = union.entry((plane.index, material.clone())).or_default();
                for read in &plane.reads {
                    if !reads.contains(read) {
                        reads.push(read.clone());
                    }
                }
            }
        }
        for (id, plane) in bound.nodes.iter_mut() {
            if let (true, Bound::Material { material, .. }) = (PlaneNode::layered(id), &plane.bound)
            {
                let mut reads = union[&(plane.index, material.clone())].clone();
                reads.sort();
                plane.reads = reads;
            }
        }
        Ok(bound)
    }

    /// What the session keeps of material bakes beside its build graph, by partition: entries
    /// and bytes of kept field planes, intrinsic rasters of fields and of a stack's outputs, and
    /// the planes of layered stacks. For hosts and benches that report memory.
    pub fn retained_material(&self) -> Result<BTreeMap<&'static str, (usize, usize)>, String> {
        [
            FIELD_PLANES,
            INTRINSIC_RASTERS,
            INTRINSIC_OUTPUTS,
            LAYER_PLANES,
        ]
        .into_iter()
        .map(|partition| Ok((partition.name, self.runtime.retained(partition)?)))
        .collect()
    }

    /// Another material of the request's modules, compiled as its own request.
    fn plane_source(
        &mut self,
        request: &Request,
        wanted: &program::MaterialRequest,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    ) -> Result<Source, Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        let text = request.material_source(&wanted.entry);
        let own = Request {
            entry: wanted.entry.clone(),
            source: text
                .ok_or_else(|| fail(format!("Missing source module {}.", wanted.entry)))?
                .into(),
            parameters: wanted.parameters.clone(),
            seed: wanted.seed,
            planes: BTreeMap::new(),
            materials: BTreeMap::new(),
            layers: Vec::new(),
            ..request.clone()
        };
        let own = precomputed::resolve_owned(own, assets)?;
        let program = self.program(&own)?;
        let table = program.dependency_table();
        Ok(Source {
            program,
            request: own,
            table,
            bindings: BTreeMap::new(),
            follow: BTreeMap::new(),
        })
    }

    /// A layered request as the build bakes it: a composite entry that reads every channel of
    /// the stack as the plane of the material that last changed it, the stack's materials (the
    /// base under `stack.base`, the layers under `stack.1`, `stack.2`, ...) and which plane each
    /// of their `base.<channel>` inputs reads. `None` for a request without layers.
    fn layered(
        &mut self,
        request: &Request,
    ) -> Result<Option<(Request, Chain, Vec<Arc<Program>>)>, Vec<Diagnostic>> {
        if request.layers.is_empty() {
            return Ok(None);
        }
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        if request
            .layers
            .iter()
            .filter(|layer| layer.entry != super::surface_seams::ENTRY)
            .count()
            > MAX_LAYERS
        {
            return Err(fail(format!(
                "A slot composes at most {MAX_LAYERS} layers over its base."
            )));
        }
        if request.inspection.is_some() {
            return Err(fail(
                "A layered material is inspected through its base and each layer on its own."
                    .into(),
            ));
        }
        let base = self.program(request)?;
        let metadata = base.metadata();
        if metadata.kind != program::RecipeKind::Material
            || metadata
                .outputs
                .iter()
                .any(|output| output == "receiver_normal")
        {
            return Err(fail(
                "The base of a layered slot is a material (defineMaterial) without a receiver normal."
                    .into(),
            ));
        }
        let mut modules = request.modules.clone();
        modules.insert(request.entry.clone(), request.source.clone());
        let mut chain = Chain::default();
        // The material that last changed each channel, from the base up.
        let mut latest: BTreeMap<String, String> = BTreeMap::new();
        for (channel, _, _) in STACK_CHANNELS {
            if metadata.outputs.iter().any(|output| output == channel) {
                latest.insert(channel.to_owned(), STACK_BASE.to_owned());
            }
        }
        chain.materials.push((
            STACK_BASE.to_owned(),
            program::MaterialRequest {
                entry: request.entry.clone(),
                parameters: request.parameters.clone(),
                seed: request.seed,
                ..Default::default()
            },
            BTreeMap::new(),
        ));
        let mut layers = Vec::with_capacity(request.layers.len());
        for (k, layer) in request.layers.iter().enumerate() {
            let name = format!("stack.{}", k + 1);
            let text = request
                .material_source(&layer.entry)
                .ok_or_else(|| fail(format!("Missing source module {}.", layer.entry)))?;
            if layer.entry == super::surface_seams::ENTRY {
                modules.insert(layer.entry.clone(), text.into());
            }
            let program = self.program(&Request {
                entry: layer.entry.clone(),
                source: text.into(),
                parameters: layer.parameters.clone(),
                seed: layer.seed,
                layers: Vec::new(),
                ..request.clone()
            })?;
            let own = program.metadata();
            if own.kind != program::RecipeKind::Layer || !own.live.is_empty() {
                return Err(vec![Diagnostic::message(
                    &layer.entry,
                    "A slot's layer is a weathering layer (defineLayer) without live operations.",
                )]);
            }
            let reads = own
                .externals
                .iter()
                .filter_map(|external| {
                    let channel = external.name.strip_prefix(program::BASE_PLANE)?;
                    let producer = latest.get(channel)?.clone();
                    Some((external.name.clone(), (producer, channel.to_owned())))
                })
                .collect();
            chain.reads.insert(name.clone(), reads);
            for output in &own.outputs {
                latest.insert(output.clone(), name.clone());
            }
            chain
                .materials
                .push((name, layer_request(layer), layer.follow.clone()));
            layers.push(program);
        }
        // The composite is a recipe the engine writes: its fields read the base's live inputs
        // and its channels read the stack's planes.
        let mut text = String::from(
            "import { defineMaterial, external, vec3 } from \"@superspec/material/v1\";\n",
        );
        let mut channels = String::new();
        // A slot is drawn as its base is: a base without an opacity stays opaque whatever opacity
        // a layer gives (its layers still read the opacity beneath them), so the composite has
        // an opacity only where the base states one.
        let base_opacity = metadata.outputs.iter().any(|output| output == "opacity");
        for (channel, key, fallback) in STACK_CHANNELS {
            if channel == "opacity" && !base_opacity {
                continue;
            }
            if let Some(producer) = latest.get(channel) {
                let input = format!("{}{channel}", program::BASE_PLANE);
                channels.push_str(&format!("    {key}: external(\"{input}\", {fallback}),\n"));
                chain
                    .entry
                    .insert(input, (producer.clone(), channel.to_owned()));
            }
        }
        // The base's live operations read its fields; the composite reads them as planes, so
        // the live maps are the base's (layers change no live input).
        let mut live_fields: Vec<&str> = Vec::new();
        let mut live = metadata.live.clone();
        for operation in &mut live {
            for field in operation.inputs.values_mut() {
                let at = match live_fields
                    .iter()
                    .position(|known| *known == field.as_str())
                {
                    Some(at) => at,
                    None => {
                        let kind = metadata.fields.iter().find(|known| known.name == *field);
                        let fallback = match kind.map(|known| known.kind) {
                            Some(program::Type::Scalar) => "0",
                            Some(program::Type::Vec2) => "vec2(0)",
                            Some(program::Type::Vec3) => "vec3(0)",
                            _ => {
                                return Err(fail(format!(
                                    "Live input field '{field}' of a layered slot's base is not a number or a vector."
                                )));
                            }
                        };
                        let at = live_fields.len();
                        let base_field = metadata
                            .fields
                            .iter()
                            .find(|known| known.name == *field)
                            .map(|known| known.name.as_str())
                            .expect("a field of the base");
                        live_fields.push(base_field);
                        text.push_str(&format!(
                            "const live_{at} = external(\"live.{at}\", {fallback});\n"
                        ));
                        chain
                            .entry
                            .insert(format!("live.{at}"), (STACK_BASE.to_owned(), field.clone()));
                        at
                    }
                };
                *field = format!("live_{at}");
            }
        }
        text.push_str("export default defineMaterial({\n");
        if let Some(scale) = metadata.normal_map_scale {
            text.push_str(&format!("  normalMapScale: {scale},\n"));
        }
        text.push_str(&format!("  base: {{\n{channels}  }},\n}});\n"));
        if !live.is_empty() {
            // The composite's program is keyed by its text: say which operations it carries.
            let described: Vec<_> = live
                .iter()
                .map(|operation| (&operation.id, operation.version, &operation.inputs))
                .collect();
            text.push_str(&format!(
                "// live operations: {}\n",
                serde_json::to_string(&described).unwrap()
            ));
        }
        chain.live = live;
        chain.channels = latest;
        let composite = Request {
            entry: COMPOSITE_ENTRY.into(),
            source: text,
            modules,
            parameters: BTreeMap::new(),
            seed: 0,
            layers: Vec::new(),
            ..request.clone()
        };
        let mut programs = vec![base];
        programs.extend(layers);
        Ok(Some((composite, chain, programs)))
    }

    /// The composite a layered request bakes, compiled with the base's live operations. The
    /// composite is the engine's own text, so what fails in it is reported on the slot's base
    /// module (`slot`): a stack whose channels and live inputs exceed what one program reads.
    fn composite(
        &mut self,
        composite: &Request,
        chain: &Chain,
        slot: &str,
    ) -> Result<Arc<Program>, Vec<Diagnostic>> {
        let attribute = |errors: Vec<Diagnostic>| -> Vec<Diagnostic> {
            errors
                .into_iter()
                .map(|error| {
                    if error.source_name != COMPOSITE_ENTRY {
                        return error;
                    }
                    Diagnostic {
                        code: error.code,
                        ..Diagnostic::message(
                            slot,
                            format!(
                                "The layered slot cannot compose its base and layers: {}",
                                error.message
                            ),
                        )
                    }
                })
                .collect()
        };
        let mut program = self.program(composite).map_err(attribute)?;
        if !chain.live.is_empty() {
            let live = program.with_live(chain.live.clone()).map_err(|message| {
                attribute(vec![Diagnostic::message(COMPOSITE_ENTRY, message)])
            })?;
            program = Arc::new(live);
        }
        Ok(program)
    }

    /// Checks a layered slot as its build does before it bakes anything: the stack, the
    /// composite it bakes and each layer's parameters. Hosts that compose the layers themselves
    /// (a GPU preview) report the same errors as a bake.
    pub(super) fn check_layered(
        &mut self,
        request: &Request,
    ) -> Result<Option<CheckedLayerStack>, Vec<Diagnostic>> {
        let Some((composite, chain, programs)) = self.layered(request)? else {
            return Ok(None);
        };
        self.composite(&composite, &chain, &request.entry)?;
        for (program, layer) in programs[1..].iter().zip(&request.layers) {
            let inputs = Inputs {
                parameters: layer.parameters.clone(),
                seed: layer.seed,
                ..Inputs::default()
            };
            program
                .input_fingerprint(&inputs, &program::Dependencies::default())
                .map_err(|error| vec![Diagnostic::from(error)])?;
        }
        Ok(Some(CheckedLayerStack {
            programs,
            reads: chain.reads,
            channels: chain.channels,
        }))
    }
}

/// Layers a slot composes over its base at most.
const MAX_LAYERS: usize = 8;
/// The base's material name in a layered build.
const STACK_BASE: &str = "stack.base";
/// The entry of a layered build's composite (see `Session::layered`).
const COMPOSITE_ENTRY: &str = program::LAYERED_COMPOSITE;
/// Channels a layered stack passes up, with the recipe key of each and its value where
/// nothing gives it.
const STACK_CHANNELS: [(&str, &str, &str); 7] = [
    ("base_color", "baseColor", "vec3(0.5)"),
    ("roughness", "roughness", "1"),
    ("metalness", "metalness", "0"),
    ("height", "height", "0"),
    ("opacity", "opacity", "1"),
    ("emissive", "emissive", "vec3(0)"),
    ("normal_offset", "normalOffset", "vec3(0)"),
];

fn layer_request(layer: &super::Layer) -> program::MaterialRequest {
    program::MaterialRequest {
        entry: layer.entry.clone(),
        parameters: layer.parameters.clone(),
        seed: layer.seed,
        ..Default::default()
    }
}

/// A receiver's named features as a layer that follows `follow` sees them: each of the layer's
/// names measures to the receiver's feature it follows, and the receiver's other names stay.
fn followed(
    features: &[program::NamedFeature],
    follow: &BTreeMap<String, program::Follow>,
) -> Result<program::NamedFeatures, String> {
    program::NamedFeatures::new(&program::followed_features(features, follow))
}

/// The node of the plane of `value` (a channel, or a field the base's live operations read) of
/// the stack's material `producer` over receiver `index`, read as input `name`, with the nodes of
/// the planes that value reads, made where not made yet. Returns its id.
fn chain_plane(
    bound: &mut BoundPlanes,
    request: &Request,
    receiver: &super::Receiver,
    index: usize,
    name: &str,
    (producer, value): (&str, &str),
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
) -> Result<String, String> {
    let id = plane_id(index, name, Some(producer));
    if bound.nodes.contains_key(&id) {
        return Ok(id);
    }
    let source = &bound.sources[producer];
    let (_, _, read) = source_value(&source.program, &source.table, value)
        .ok_or_else(|| format!("Material '{producer}' has no output {value}."))?;
    let inputs: Vec<String> = read.externals.iter().cloned().collect();
    let mut reads = Vec::new();
    for input in inputs {
        let below = bound.sources[producer].bindings.get(&input).cloned();
        let found = match below {
            Some((beneath, channel)) => Some(chain_plane(
                bound,
                request,
                receiver,
                index,
                &input,
                (&beneath, &channel),
                assets,
            )?),
            None if super::surface_seams::Channel::named(&input).is_some() => {
                seam_plane(bound, request, receiver, index, &input)
            }
            None => match request
                .planes
                .get(&receiver.id)
                .and_then(|named| named.get(&input))
            {
                None => None,
                Some(super::PlaneSource::Asset(asset)) => {
                    let id = plane_id(index, &input, None);
                    if !bound.nodes.contains_key(&id) {
                        let bytes = assets(asset).map_err(|e| format!("{asset}: {e}"))?;
                        bound.nodes.insert(
                            id.clone(),
                            PlaneNode {
                                index,
                                name: input.clone(),
                                bound: Bound::Asset(bytes),
                                reads: Vec::new(),
                            },
                        );
                    }
                    Some(id)
                }
                Some(super::PlaneSource::Material { .. }) => {
                    return Err(format!(
                        "Input '{input}' of a layered stack reads an asset plane or the surface beneath, not another material."
                    ));
                }
            },
        };
        if let Some(found) = found {
            reads.push((input, found));
        }
    }
    bound.nodes.insert(
        id.clone(),
        PlaneNode {
            index,
            name: name.to_owned(),
            bound: Bound::Material {
                material: producer.to_owned(),
                value: value.to_owned(),
            },
            reads,
        },
    );
    Ok(id)
}

fn seam_plane(
    bound: &mut BoundPlanes,
    request: &Request,
    receiver: &super::Receiver,
    index: usize,
    name: &str,
) -> Option<String> {
    let channel = super::surface_seams::Channel::named(name)?;
    let overlays = request.surface_seams.get(&receiver.id)?;
    let id = plane_id(index, name, None);
    bound.nodes.entry(id.clone()).or_insert_with(|| PlaneNode {
        index,
        name: name.into(),
        bound: Bound::Seams {
            channel,
            overlays: overlays.to_vec().into(),
        },
        reads: Vec::new(),
    });
    Some(id)
}

/// What a plane baked from `value` of a material holds: the field's index, or the output's
/// name; the components of a value; and what the value reads.
fn source_value<'a>(
    program: &Program,
    table: &'a program::DependencyTable,
    value: &str,
) -> Option<(Option<usize>, usize, &'a program::Dependencies)> {
    let fields = &program.metadata().fields;
    if let Some(index) = fields.iter().position(|field| field.name == value) {
        let components = match fields[index].kind {
            program::Type::Scalar => 1,
            program::Type::Vec2 => 2,
            program::Type::Vec3 => 3,
            _ => return None,
        };
        return Some((Some(index), components, table.fields.get(value)?));
    }
    let components = match value {
        "base_color" | "emissive" | "normal_offset" => 3,
        "roughness" | "metalness" | "height" | "opacity" => 1,
        _ => return None,
    };
    Some((None, components, table.outputs.get(value)?))
}

/// An output of an evaluation, as a plane holds it.
fn output_of(result: &program::Outputs, value: &str) -> [f64; 3] {
    match value {
        "base_color" => result.base_color,
        "emissive" => result.emissive,
        "normal_offset" => result.normal_offset.unwrap_or_default(),
        "roughness" => [result.roughness, 0., 0.],
        "metalness" => [result.metalness, 0., 0.],
        "height" => [result.height, 0., 0.],
        _ => [result.opacity, 0., 0.],
    }
}

/// Adds the nodes of receiver `index`'s bound planes, with the nodes of the materials they are
/// baked from (program and decoded images, under that material's name) where not planned yet.
fn plane_nodes(
    bound: &BoundPlanes,
    index: usize,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    nodes: &mut Vec<Node>,
    image_bytes: &mut BTreeMap<String, Arc<[u8]>>,
    layered: bool,
) -> Result<(), String> {
    for (id, plane) in bound.nodes.iter().filter(|(_, plane)| plane.index == index) {
        let name = &plane.name;
        let mut dependencies = vec![dependency("mapping", format!("layout/{index}"))];
        // A layered build's composite entry changes with the channels of its stack, which a
        // plane of the stack never depends on.
        if !layered {
            dependencies.push(dependency("program", "program"));
        }
        let mut inputs = name.as_bytes().to_vec();
        inputs.push(0);
        let implementation = match &plane.bound {
            Bound::Seams { overlays, .. } => {
                for seam in overlays.iter() {
                    inputs.extend(json(&(
                        seam.origin,
                        seam.u,
                        seam.v,
                        seam.width,
                        &seam.pattern,
                        seam.color,
                        seam.roughness,
                        seam.relief,
                        &seam.triangles,
                    )));
                }
                "material-seam-plane-v1"
            }
            Bound::Asset(bytes) => {
                inputs.extend(image_digest(bytes));
                "material-plane-v1"
            }
            Bound::Material { material, value } => {
                let source = &bound.sources[material];
                let (program_id, assets_id) =
                    (format!("program:{material}"), format!("assets:{material}"));
                if !nodes.iter().any(|node| node.id == program_id) {
                    let (planned, images) = source_nodes(&source.program, &source.request, assets)?;
                    for mut planned in planned {
                        match planned.id.as_str() {
                            "program" => planned.id = program_id.clone(),
                            "assets" => planned.id = assets_id.clone(),
                            _ => {}
                        }
                        if !nodes.iter().any(|node| node.id == planned.id) {
                            nodes.push(planned);
                        }
                    }
                    image_bytes.extend(images);
                }
                // Keyed by what the value reads of that material's request, like a map.
                let (_, _, read) = source_value(&source.program, &source.table, value)
                    .expect("a checked source value");
                inputs.extend(value.as_bytes());
                inputs.push(0);
                match source.program.input_fingerprint(
                    &Inputs {
                        parameters: source.request.parameters.clone(),
                        seed: source.request.seed,
                        edges: source.request.edges.clone(),
                        ..Inputs::default()
                    },
                    read,
                ) {
                    Ok(fingerprint) => inputs.extend(fingerprint),
                    Err(error) => inputs.extend(error.to_string().bytes()),
                }
                dependencies.push(dependency("source", program_id));
                dependencies.push(dependency("source-assets", assets_id));
                if PlaneNode::layered(id) {
                    // What the layer follows is part of what it reads; the planes beneath are
                    // dependencies, so an edit below bakes this again and one above never does.
                    inputs.push(0);
                    inputs.extend(json(&source.follow));
                    for (input, beneath) in &plane.reads {
                        dependencies.push(dependency(&format!("plane/{input}"), beneath.clone()));
                    }
                    "material-layer-plane-v1"
                } else {
                    "material-plane-bake-v1"
                }
            }
        };
        nodes.push(node(id.clone(), implementation, inputs, dependencies));
    }
    Ok(())
}

/// What one block of rows of an output plane bake found, in the order the planes take it.
#[derive(Default)]
struct OutputRows {
    /// Texels of new sample points, each with a value of every wanted output in `values`.
    sets: Vec<usize>,
    values: Vec<[f64; 3]>,
    /// Points one step along a chart leg that are no texel's center: texel and leg, each with a
    /// value of every wanted output in `leg_values`.
    legs: Vec<(usize, usize)>,
    leg_values: Vec<[f64; 3]>,
    /// Texels that repeat the texel before them in their row, in order.
    repeats: Vec<usize>,
    /// Values for the intrinsic rasters: wanted slot, lattice point, value.
    kept: Vec<(usize, LatticePoint, [f64; 3])>,
    /// Points read from the rasters, and points evaluated.
    #[cfg(test)]
    held: usize,
    #[cfg(test)]
    evaluated: usize,
}

/// Evaluates `outputs` at `points` (texel or leg index for the planes, and sample), taking the
/// values of samples every raster holds from the rasters and adding to `out` the values of the
/// wanted outputs for each point, in order.
#[allow(clippy::too_many_arguments)]
fn output_points(
    evaluator: &mut program::Evaluator<'_>,
    points: &[(usize, program::Sample)],
    outputs: program::OutputSet,
    values: &[&str],
    externals: &[&program::Plane],
    rasters: &[Option<&IntrinsicRaster>],
    out: &mut Vec<[f64; 3]>,
    kept: &mut Vec<(usize, LatticePoint, [f64; 3])>,
    #[cfg(test)] counts: &mut [usize; 2],
) -> Result<(), Diagnostic> {
    let any_raster = rasters.iter().any(Option::is_some);
    let every_raster = !rasters.is_empty() && rasters.iter().all(Option::is_some);
    let mut lattice: Vec<Option<LatticePoint>> = Vec::with_capacity(points.len());
    let mut held: Vec<bool> = Vec::with_capacity(points.len());
    let mut samples = Vec::with_capacity(points.len());
    let mut texels = Vec::with_capacity(points.len());
    for (texel, sample) in points {
        let point = if any_raster {
            IntrinsicRaster::point(sample)
        } else {
            None
        };
        let found = every_raster
            && point.is_some_and(|point| {
                rasters
                    .iter()
                    .all(|raster| raster.is_some_and(|raster| raster.get(point).is_some()))
            });
        lattice.push(point);
        held.push(found);
        if !found {
            samples.push(sample.clone());
            texels.push(*texel);
        }
    }
    #[cfg(test)]
    {
        counts[0] += points.len() - samples.len();
        counts[1] += samples.len();
    }
    let results = if samples.is_empty() {
        Vec::new()
    } else {
        let mut scratch = Vec::new();
        evaluator
            .fill_row(
                &samples,
                &texels,
                outputs,
                &program::FieldSelection::default(),
                &mut scratch,
                externals,
                &mut [],
            )
            .map_err(Diagnostic::from)?
    };
    let mut results = results.iter();
    for (point, found) in lattice.into_iter().zip(held) {
        if found {
            let point = point.expect("a held point is on the lattice");
            for raster in rasters {
                let value = raster.expect("every raster").get(point).expect("held");
                out.push([value[0], value[1], value[2]]);
            }
            continue;
        }
        let result = results.next().expect("a result for each evaluated point");
        for (slot, value) in values.iter().enumerate() {
            let value = output_of(result, value);
            out.push(value);
            if let (Some(point), Some(raster)) = (point, rasters.get(slot).copied().flatten()) {
                if raster.get(point).is_none() {
                    kept.push((slot, point, value));
                }
            }
        }
    }
    Ok(())
}

/// Evaluates the rows of an output plane bake (see [`bake_output_planes`]).
#[allow(clippy::too_many_arguments)]
fn output_rows(
    evaluator: &mut program::Evaluator<'_>,
    atlas: &Atlas,
    rows: &[(usize, usize)],
    outputs: program::OutputSet,
    values: &[&str],
    externals: &[&program::Plane],
    rasters: &[Option<&IntrinsicRaster>],
    entry: &str,
) -> Result<OutputRows, Diagnostic> {
    let failure = |message: String| Diagnostic::message(entry, message);
    let pixels = atlas.width * atlas.height;
    let mut found = OutputRows::default();
    #[cfg(test)]
    let mut counts = [0; 2];
    for &(chart_index, y) in rows {
        let chart = &atlas.charts[chart_index];
        evaluator.replenish_row(chart.width);
        let mut before: Option<(usize, u64, u64)> = None;
        let mut fresh = Vec::with_capacity(chart.width);
        let mut points = Vec::with_capacity(chart.width);
        for x in 0..chart.width {
            let (triangle, u, v) = atlas.texel(chart, x, y);
            let key = (triangle, u.to_bits(), v.to_bits());
            let texel = (chart.y + y) * atlas.width + chart.x + x;
            fresh.push(before != Some(key));
            if before != Some(key) {
                points.push((texel, atlas.sample(triangle, u, v).map_err(&failure)?));
                found.sets.push(texel);
            } else {
                found.repeats.push(texel);
            }
            before = Some(key);
        }
        output_points(
            evaluator,
            &points,
            outputs,
            values,
            externals,
            rasters,
            &mut found.values,
            &mut found.kept,
            #[cfg(test)]
            &mut counts,
        )?;
        // A relief over these values needs them one step along each chart leg too, where that
        // point is no adjacent texel's center (see `bake_block`): the values are evaluated at
        // exactly the samples a bake of this material alone takes there, reading the planes
        // beneath at their own leg points.
        let mut legs = Vec::new();
        for (x, _) in fresh.iter().enumerate().filter(|(_, new)| **new) {
            let (triangle, u, v) = atlas.texel(chart, x, y);
            let [step_u, step_v] = atlas.steps(triangle);
            for (leg, target) in [[u + step_u, v], [u, v + step_v]].into_iter().enumerate() {
                let adjacent = neighbor_texel(
                    |nx, ny| atlas.texel(chart, nx, ny),
                    chart,
                    [x, y],
                    triangle,
                    target,
                );
                if adjacent.is_none() {
                    let texel = (chart.y + y) * atlas.width + chart.x + x;
                    let sample = atlas.sample(triangle, target[0], target[1]);
                    legs.push((
                        program::Plane::leg(pixels, texel, leg),
                        sample.map_err(&failure)?,
                    ));
                    found.legs.push((texel, leg));
                }
            }
        }
        if !legs.is_empty() {
            evaluator.replenish_row(legs.len());
            output_points(
                evaluator,
                &legs,
                outputs,
                values,
                externals,
                rasters,
                &mut found.leg_values,
                &mut found.kept,
                #[cfg(test)]
                &mut counts,
            )?;
        }
    }
    #[cfg(test)]
    {
        [found.held, found.evaluated] = counts;
    }
    Ok(found)
}

/// Bakes outputs of a material over a receiver's atlas into planes bound to the external inputs
/// `wanted` names (input name, output), exactly as that material's own bake evaluates them at
/// each texel, with no filtering estimate: in the exact form, with the values one step along a
/// chart leg a relief over them needs. The material reads `externals` (the planes of a layered
/// stack beneath it) at each texel and leg point. Rows are split across `threads` and written
/// back in order, so threads never change a value; values on the lattice of an intrinsic output
/// are read from and added to its raster (`rasters`, by wanted slot), which never changes one
/// either. With `only`, just those rows are baked (a texel's values read nothing of other
/// rows), into planes that hold the texels from the first of them to the last.
#[allow(clippy::too_many_arguments)]
fn bake_output_planes(
    program: &Program,
    table: &program::DependencyTable,
    inputs: &Inputs,
    atlas: &Atlas,
    named: &program::NamedFeatures,
    wanted: &[(&str, &str)],
    externals: &[&program::Plane],
    threads: usize,
    rasters: &mut [Option<&mut IntrinsicRaster>],
    input_error: Option<&program::ProgramDiagnostic>,
    only: Option<&RowSet>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<program::Plane>, Diagnostic> {
    #[cfg(test)]
    PLANE_BAKES.with(|bakes| {
        let values = wanted.iter().map(|(_, value)| (*value).to_owned());
        bakes.borrow_mut().push(values.collect())
    });
    let entry = program.metadata().entry.as_str();
    let failure = |message: String| Diagnostic::message(entry, message);
    let pixels = atlas.width * atlas.height;
    let mut rows = atlas_rows(atlas);
    if let Some(only) = only {
        rows.retain(|row| only.contains(row));
    }
    let window = rows_window(atlas, only);
    let mut outputs = program::OutputSet::NONE;
    let mut planes = Vec::with_capacity(wanted.len());
    let mut values = Vec::with_capacity(wanted.len());
    for (name, value) in wanted {
        let (field, components, _) = source_value(program, table, value)
            .ok_or_else(|| failure(format!("No output '{value}'.")))?;
        if field.is_some() || pixels * components * 8 + 64 > PLANE_NODE_BYTES {
            return Err(failure(format!(
                "Output plane '{name}' is not an output or exceeds what a plane may hold."
            )));
        }
        outputs = outputs.union(program::OutputSet::named(value));
        planes.push(
            program::Plane::exact_window(name, components, pixels, window.clone())
                .map_err(&failure)?,
        );
        values.push(*value);
    }
    let evaluator = || -> Result<program::Evaluator<'_>, Diagnostic> {
        static NONE: std::sync::OnceLock<program::FeatureSet> = std::sync::OnceLock::new();
        let features = if queries_features(program) {
            atlas.features().0
        } else {
            NONE.get_or_init(program::FeatureSet::default)
        };
        let evaluator = program
            .evaluator_with_feature_sets(inputs, features, named)
            .map_err(Diagnostic::from)?;
        // A rejected cache fingerprint is only reported here, when this output is requested.
        // The evaluator has the complete inputs and reports its own diagnostics first.
        if let Some(error) = input_error {
            return Err(Diagnostic::from(error.clone()));
        }
        Ok(evaluator)
    };
    let threads = threads.max(1);
    let mut serial = (threads == 1).then(&evaluator).transpose()?;
    // Points read from the rasters and points evaluated, for tests.
    #[cfg(test)]
    let mut points = [0usize; 2];
    for batch in rows.chunks(threads * BLOCK_ROWS) {
        if cancelled() {
            return Err(failure("Material authoring cancelled.".into()));
        }
        let reading: Vec<Option<&IntrinsicRaster>> =
            rasters.iter().map(|raster| raster.as_deref()).collect();
        let results: Vec<Result<OutputRows, Diagnostic>> = match &mut serial {
            Some(evaluator) => vec![output_rows(
                evaluator, atlas, batch, outputs, &values, externals, &reading, entry,
            )],
            None => std::thread::scope(|scope| {
                let handles: Vec<_> = batch
                    .chunks(batch.len().div_ceil(threads))
                    .map(|share| {
                        let (evaluator, values, reading) = (&evaluator, &values, &reading);
                        scope.spawn(move || -> Result<OutputRows, Diagnostic> {
                            let mut evaluator = evaluator()?;
                            output_rows(
                                &mut evaluator,
                                atlas,
                                share,
                                outputs,
                                values,
                                externals,
                                reading,
                                entry,
                            )
                        })
                    })
                    .collect();
                handles
                    .into_iter()
                    .map(|handle| handle.join().expect("plane rows do not panic"))
                    .collect()
            }),
        };
        drop(reading);
        let count = values.len();
        for result in results {
            let found = result?;
            #[cfg(test)]
            {
                points[0] += found.held;
                points[1] += found.evaluated;
            }
            for (at, texel) in found.sets.iter().enumerate() {
                for (slot, plane) in planes.iter_mut().enumerate() {
                    plane.set(*texel, &found.values[at * count + slot]);
                }
            }
            for (at, (texel, leg)) in found.legs.iter().enumerate() {
                for (slot, plane) in planes.iter_mut().enumerate() {
                    plane.set_leg(*texel, *leg, None, &found.leg_values[at * count + slot]);
                }
            }
            for texel in &found.repeats {
                for plane in planes.iter_mut() {
                    plane.repeat(texel - 1, *texel);
                }
            }
            for (slot, point, value) in found.kept {
                if let Some(raster) = rasters.get_mut(slot).and_then(Option::as_deref_mut) {
                    raster.put(point, [value[0], value[1], value[2], 0.]);
                }
            }
        }
    }
    #[cfg(test)]
    LAYER_BAKES.with(|bakes| {
        let values = values.iter().map(|value| (*value).to_owned()).collect();
        bakes
            .borrow_mut()
            .push((entry.to_owned(), values, points[0], points[1]))
    });
    Ok(planes)
}

/// Bakes values of another material of the request over a receiver's atlas into planes bound to
/// the external inputs `wanted` names (input name, value), exactly as that material's own bake
/// evaluates them at each texel: fields keep their filtering estimates, outputs have none. A
/// texel that samples the point of the texel before it in its row repeats that texel, as the
/// maps baked from these planes do. With `only`, just those rows are baked.
fn bake_source_planes(
    source: &Source,
    decoded: &Inputs,
    atlas: &Atlas,
    wanted: &[(&str, &str)],
    only: Option<&RowSet>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<program::Plane>, Diagnostic> {
    #[cfg(test)]
    PLANE_BAKES.with(|bakes| {
        let values = wanted.iter().map(|(_, value)| (*value).to_owned());
        bakes.borrow_mut().push(values.collect())
    });
    let program = &source.program;
    let entry = program.metadata().entry.as_str();
    let failure = |message: String| Diagnostic::message(entry, message);
    let pixels = atlas.width * atlas.height;
    if pixels * 32 + 64 > PLANE_NODE_BYTES {
        return Err(failure(
            "The receiver's atlas exceeds what a plane may hold.".into(),
        ));
    }
    let inputs = Inputs {
        parameters: source.request.parameters.clone(),
        seed: source.request.seed,
        images: decoded.images.clone(),
        edges: source.request.edges.clone(),
        features: Vec::new(),
        mips: decoded.mips.clone(),
        render: None,
    };
    // Planes of fields are filled by the evaluator; planes of outputs from each sample's result.
    let window = rows_window(atlas, only);
    let mut filled: Vec<program::Plane> = Vec::new();
    let mut field_names: Vec<&str> = Vec::new();
    let mut outputs = program::OutputSet::NONE;
    let mut output_planes: Vec<(usize, &str, program::Plane)> = Vec::new();
    let mut order: Vec<(bool, usize)> = Vec::new();
    for (slot, (name, value)) in wanted.iter().enumerate() {
        let (field, components, _) = source_value(program, &source.table, value)
            .ok_or_else(|| failure(format!("No field or output '{value}'.")))?;
        match field {
            Some(index) => {
                order.push((true, filled.len()));
                filled.push(program::Plane::new_window(
                    index,
                    components,
                    pixels,
                    window.clone(),
                ));
                field_names.push(value);
            }
            None => {
                outputs = outputs.union(program::OutputSet::named(value));
                let plane = program::Plane::exact_window(name, components, pixels, window.clone())
                    .map_err(&failure)?;
                order.push((false, output_planes.len()));
                output_planes.push((slot, value, plane));
            }
        }
    }
    let selection = program.select_fields(&field_names).map_err(&failure)?;
    let mut evaluator = receiver_evaluator(program, &inputs, atlas).map_err(Diagnostic::from)?;
    let mut values = Vec::new();
    for (chart_index, chart) in atlas.charts.iter().enumerate() {
        for y in 0..chart.height {
            if only.is_some_and(|only| !only.contains(&(chart_index, y))) {
                continue;
            }
            if cancelled() {
                return Err(failure("Material authoring cancelled.".into()));
            }
            evaluator.replenish_row(chart.width);
            let mut before: Option<(usize, u64, u64)> = None;
            let mut fresh = Vec::with_capacity(chart.width);
            let mut samples = Vec::new();
            let mut texels = Vec::new();
            for x in 0..chart.width {
                let (triangle, u, v) = atlas.texel(chart, x, y);
                let key = (triangle, u.to_bits(), v.to_bits());
                fresh.push(before != Some(key));
                if before != Some(key) {
                    samples.push(atlas.sample(triangle, u, v).map_err(&failure)?);
                    texels.push((chart.y + y) * atlas.width + chart.x + x);
                }
                before = Some(key);
            }
            let results = evaluator
                .fill_row(
                    &samples,
                    &texels,
                    outputs,
                    &selection,
                    &mut values,
                    &[],
                    &mut filled,
                )
                .map_err(Diagnostic::from)?;
            for (result, texel) in results.iter().zip(&texels) {
                for (_, value, plane) in output_planes.iter_mut() {
                    plane.set(*texel, &output_of(result, value));
                }
            }
            // A relief over these values needs them one step along each chart leg too, where
            // that point is no adjacent texel's center (see `bake_block`): the values are
            // evaluated at exactly the samples a bake of this material alone takes there.
            let mut leg_samples = Vec::new();
            let mut leg_of = Vec::new();
            for (x, _) in fresh.iter().enumerate().filter(|(_, new)| **new) {
                let (triangle, u, v) = atlas.texel(chart, x, y);
                let [step_u, step_v] = atlas.steps(triangle);
                for (leg, target) in [[u + step_u, v], [u, v + step_v]].into_iter().enumerate() {
                    let adjacent = neighbor_texel(
                        |nx, ny| atlas.texel(chart, nx, ny),
                        chart,
                        [x, y],
                        triangle,
                        target,
                    );
                    if adjacent.is_none() {
                        let sample = atlas.sample(triangle, target[0], target[1]);
                        leg_samples.push(sample.map_err(&failure)?);
                        leg_of.push(((chart.y + y) * atlas.width + chart.x + x, leg));
                    }
                }
            }
            if !leg_samples.is_empty() {
                let ordinals: Vec<usize> = (0..leg_samples.len()).collect();
                let mut beside: Vec<program::Plane> = filled
                    .iter()
                    .map(|plane| {
                        let field = plane.field().expect("a field's plane");
                        program::Plane::new(field, plane.components(), leg_samples.len())
                    })
                    .collect();
                evaluator.replenish_row(leg_samples.len());
                let results = evaluator
                    .fill_row(
                        &leg_samples,
                        &ordinals,
                        outputs,
                        &selection,
                        &mut values,
                        &[],
                        &mut beside,
                    )
                    .map_err(Diagnostic::from)?;
                for (at, ((texel, leg), result)) in leg_of.iter().zip(&results).enumerate() {
                    for (plane, beside) in filled.iter_mut().zip(&beside) {
                        plane.set_leg(*texel, *leg, Some((beside, at)), &[]);
                    }
                    for (_, value, plane) in output_planes.iter_mut() {
                        plane.set_leg(*texel, *leg, None, &output_of(result, value));
                    }
                }
            }
            for (x, new) in fresh.into_iter().enumerate() {
                if !new {
                    let texel = (chart.y + y) * atlas.width + chart.x + x;
                    let planes = filled
                        .iter_mut()
                        .chain(output_planes.iter_mut().map(|(_, _, plane)| plane));
                    for plane in planes {
                        plane.repeat(texel - 1, texel);
                    }
                }
            }
        }
    }
    let mut filled: Vec<Option<program::Plane>> = filled.into_iter().map(Some).collect();
    let mut output_planes: Vec<Option<program::Plane>> = output_planes
        .into_iter()
        .map(|(_, _, plane)| Some(plane))
        .collect();
    order
        .into_iter()
        .zip(wanted)
        .map(|((field, at), (name, _))| {
            if field {
                let plane = filled[at].take().expect("each plane once");
                plane.into_external(name).map_err(&failure)
            } else {
                Ok(output_planes[at].take().expect("each plane once"))
            }
        })
        .collect()
}

/// Rows of an atlas, as (chart, row in the chart).
type RowSet = std::collections::BTreeSet<(usize, usize)>;

/// The texels from the first of `only`'s rows to the last (all of the atlas without it): the
/// window of a plane baked over those rows.
fn rows_window(atlas: &Atlas, only: Option<&RowSet>) -> std::ops::Range<usize> {
    let pixels = atlas.width * atlas.height;
    let Some(only) = only else {
        return 0..pixels;
    };
    only.iter()
        .map(|&(chart, y)| {
            let chart = &atlas.charts[chart];
            let start = (chart.y + y) * atlas.width + chart.x;
            start..start + chart.width
        })
        .fold(pixels..0, |window, row| {
            window.start.min(row.start)..window.end.max(row.end)
        })
}

/// The rows whose planes a share of a layered bake reads: its own (see [`bake_rows`]) and the
/// rows of the same chart just above and below them, whose heights its relief reads.
fn share_rows(atlas: &Atlas, index: usize, count: usize) -> RowSet {
    let rows = atlas_rows(atlas);
    let (first, last) = (rows.len() * index / count, rows.len() * (index + 1) / count);
    let mut wanted = RowSet::new();
    for &(chart, y) in &rows[first..last] {
        wanted.insert((chart, y));
        if y > 0 {
            wanted.insert((chart, y - 1));
        }
        if y + 1 < atlas.charts[chart].height {
            wanted.insert((chart, y + 1));
        }
    }
    wanted
}

/// The decoded images of a layered stack's materials, by material name, among the artifacts
/// of a node's dependencies or a run's targets whose names start with `prefix`.
fn stack_sources(
    artifacts: &BTreeMap<String, Arc<Artifact>>,
    prefix: &str,
) -> BTreeMap<String, Arc<Inputs>> {
    artifacts
        .iter()
        .filter_map(|(name, artifact)| match artifact.as_ref() {
            Artifact::Inputs(inputs) => {
                Some((name.strip_prefix(prefix)?.to_owned(), inputs.clone()))
            }
            _ => None,
        })
        .collect()
}

/// A layered stack's planes in one build (see [`Request::layers`]). Planes are not nodes the
/// build graph runs: the maps that read them make them when those maps' rows are evaluated
/// here, so a map whose rows other sessions evaluated (each making the stack over its own
/// rows) costs none, and a map an earlier build kept costs none either.
#[derive(Default)]
struct StackPlanes {
    /// Planes by node id: kept by an earlier build, or made by this one.
    made: BTreeMap<String, Arc<BakedReceiver>>,
    /// Planes this build made, to keep when it finishes; empty when it keeps none.
    baked: Vec<(String, Arc<BakedReceiver>)>,
    /// Whether the build keeps what it makes. A build that does not lets each receiver's planes
    /// go once its maps are baked, and each plane once nothing more of its receiver reads it.
    keep: bool,
    /// The rasters of the stack's intrinsic outputs the build reads and adds to, and which
    /// plane each serves.
    rasters: Rasters,
    raster_of: BTreeMap<String, Result<ContentKey, program::ProgramDiagnostic>>,
}

impl StackPlanes {
    /// Lets the planes of receiver `index` go (a build that keeps none, once its maps are baked).
    fn release(&mut self, context: &StackContext<'_>, index: usize) {
        self.made.retain(|id, _| {
            context
                .planes
                .nodes
                .get(id)
                .is_none_or(|node| node.index != index)
        });
    }
}

/// What a layered build makes its stack's planes from.
struct StackContext<'a> {
    planes: &'a BoundPlanes,
    /// The composite program, which with the stack's materials says how an asset plane is read.
    compiled: &'a Program,
    /// The composite request: its receivers' named features and its planes.
    request: &'a Request,
    receivers: &'a [super::Receiver],
    threads: usize,
}

impl StackContext<'_> {
    /// Makes the planes `wanted` of receiver `index` (node ids), and the planes they read,
    /// over `only` rows or all. Each material bakes the planes of it the receiver needs in one
    /// pass, after the planes beneath it; planes kept by an earlier build are read, not made.
    /// `sources` holds each material's decoded images.
    #[allow(clippy::too_many_arguments)]
    fn make(
        &self,
        stack: &mut StackPlanes,
        index: usize,
        atlas: &Atlas,
        sources: &BTreeMap<String, Arc<Inputs>>,
        wanted: &[String],
        only: Option<&RowSet>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<(), Diagnostic> {
        let mut needed = std::collections::BTreeSet::new();
        let mut pending: Vec<&str> = wanted.iter().map(String::as_str).collect();
        while let Some(id) = pending.pop() {
            if stack.made.contains_key(id) || !needed.insert(id.to_owned()) {
                continue;
            }
            pending.extend(
                self.planes.nodes[id]
                    .reads
                    .iter()
                    .map(|(_, read)| read.as_str()),
            );
        }
        for id in wanted {
            self.ensure(
                stack, index, atlas, sources, id, &needed, wanted, only, stopped,
            )?;
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn ensure(
        &self,
        stack: &mut StackPlanes,
        index: usize,
        atlas: &Atlas,
        sources: &BTreeMap<String, Arc<Inputs>>,
        id: &str,
        needed: &std::collections::BTreeSet<String>,
        wanted: &[String],
        only: Option<&RowSet>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<(), Diagnostic> {
        if stack.made.contains_key(id) {
            return Ok(());
        }
        let entry = self.request.entry.as_str();
        let node = &self.planes.nodes[id];
        let (material, value) = match &node.bound {
            Bound::Seams { channel, overlays } => {
                let plane =
                    seam_plane_artifact(*channel, overlays, &node.name, atlas, only, stopped)
                        .map_err(|message| Diagnostic::message(entry, message))?;
                let Artifact::Material(plane) = plane.0 else {
                    unreachable!("a seam plane")
                };
                stack.made.insert(id.to_owned(), plane);
                return Ok(());
            }
            Bound::Asset(bytes) => {
                let components = plane_components(self.compiled, self.planes, &node.name);
                let (decoded, _) = decoded_plane(components, &node.name, bytes, atlas)
                    .map_err(|message| Diagnostic::message(entry, message))?;
                let Artifact::Material(plane) = decoded else {
                    unreachable!("a decoded plane")
                };
                stack.made.insert(id.to_owned(), plane);
                return Ok(());
            }
            Bound::Material { material, value } => (material, value),
        };
        for (_, read) in &node.reads {
            self.ensure(
                stack, index, atlas, sources, read, needed, wanted, only, stopped,
            )?;
        }
        let source = &self.planes.sources[material];
        // A stack's field planes (a base's live inputs) and output planes are baked apart:
        // outputs have the faster pass.
        let field = |value: &str| {
            matches!(
                source_value(&source.program, &source.table, value),
                Some((Some(_), _, _))
            )
        };
        let own_field = field(value);
        let held: Vec<&String> = node.reads.iter().map(|(_, read)| read).collect();
        let mut group: Vec<(&str, &str, &str)> = vec![(id, &node.name, value)];
        for (other_id, other) in &self.planes.nodes {
            let Bound::Material {
                material: from,
                value,
            } = &other.bound
            else {
                continue;
            };
            if from == material
                && other_id != id
                && other.index == index
                && PlaneNode::layered(other_id)
                && needed.contains(other_id)
                && !stack.made.contains_key(other_id)
                && other.reads.iter().all(|(_, read)| held.contains(&read))
                && field(value) == own_field
            {
                group.push((other_id, &other.name, value));
            }
        }
        let decoded = sources.get(material).ok_or_else(|| {
            Diagnostic::message(
                entry,
                format!("The images of '{material}' are not decoded."),
            )
        })?;
        let pairs: Vec<(&str, &str)> = group
            .iter()
            .map(|(_, name, value)| (*name, *value))
            .collect();
        let StackPlanes {
            made,
            baked,
            keep,
            rasters,
            raster_of,
        } = stack;
        let baked_now = if own_field {
            bake_source_planes(source, decoded, atlas, &pairs, only, stopped)?
        } else {
            let inputs = Inputs {
                parameters: source.request.parameters.clone(),
                seed: source.request.seed,
                images: decoded.images.clone(),
                edges: source.request.edges.clone(),
                features: Vec::new(),
                mips: decoded.mips.clone(),
                render: None,
            };
            let renamed;
            let named = if source.follow.is_empty() {
                &atlas.named
            } else {
                let features = self
                    .request
                    .features
                    .get(&self.receivers[index].id)
                    .map_or(&[][..], Vec::as_slice);
                renamed = followed(features, &source.follow)
                    .map_err(|message| Diagnostic::message(entry, message))?;
                &renamed
            };
            let externals: Vec<&program::Plane> = node
                .reads
                .iter()
                .filter_map(|(_, read)| match made.get(read)?.as_ref() {
                    BakedReceiver::Plane(plane) => Some(plane),
                    _ => None,
                })
                .collect();
            // The rasters of the intrinsic outputs, out of the build's map while this pass reads
            // and fills them.
            let input_error = group
                .iter()
                .find_map(|(id, _, _)| raster_of.get(*id)?.as_ref().err());
            let mut taken: Vec<Option<(ContentKey, WorkingRaster)>> = group
                .iter()
                .map(|(made, _, _)| {
                    let key = raster_of.get(*made)?.as_ref().ok()?;
                    Some((*key, rasters.remove(key)?))
                })
                .collect();
            let before: Vec<usize> = taken
                .iter()
                .map(|taken| taken.as_ref().map_or(0, |(_, w)| w.raster.points))
                .collect();
            let mut reading: Vec<Option<&mut IntrinsicRaster>> = taken
                .iter_mut()
                .map(|taken| taken.as_mut().map(|(_, w)| &mut w.raster))
                .collect();
            let result = bake_output_planes(
                &source.program,
                &source.table,
                &inputs,
                atlas,
                named,
                &pairs,
                &externals,
                self.threads,
                &mut reading,
                input_error,
                only,
                stopped,
            );
            drop(reading);
            for (taken, before) in taken.into_iter().zip(before) {
                if let Some((key, mut working)) = taken {
                    working.changed |= working.raster.points != before;
                    rasters.insert(key, working);
                }
            }
            result?
        };
        for ((made_id, _, _), plane) in group.iter().zip(baked_now) {
            let plane = Arc::new(BakedReceiver::Plane(plane));
            if *keep {
                baked.push(((*made_id).to_owned(), plane.clone()));
            }
            made.insert((*made_id).to_owned(), plane);
        }
        // A build that keeps no plane lets each go once nothing more of the receiver reads it.
        if !*keep {
            let planes = self.planes;
            let unread: Vec<String> = made
                .keys()
                .filter(|candidate| {
                    planes
                        .nodes
                        .get(*candidate)
                        .is_some_and(|node| node.index == index)
                        && !wanted.contains(candidate)
                        && needed.iter().all(|consumer| {
                            made.contains_key(consumer)
                                || !planes.nodes[consumer]
                                    .reads
                                    .iter()
                                    .any(|(_, read)| read == *candidate)
                        })
                })
                .cloned()
                .collect();
            for id in unread {
                made.remove(&id);
            }
        }
        Ok(())
    }
}

/// Whether rows evaluated elsewhere (`have` says what they carry) fit `atlas` and hold the data
/// of the maps `wanted` (see [`bake_groups`]), which then merges them instead of evaluating.
fn provided_fits(
    atlas: &Atlas,
    wanted: Groups,
    live_count: usize,
    have: Groups,
    provided: &[Row],
) -> bool {
    let data = if live_count == 0 {
        wanted.rows().without(Group::Live)
    } else {
        wanted.rows()
    };
    let has = |group: Group| data.contains(group);
    // The width of every chart row, in the order rows are merged (see `atlas_rows`).
    let cells = || {
        atlas
            .charts
            .iter()
            .flat_map(|chart| std::iter::repeat_n(chart.width, chart.height))
    };
    have.contains_all(data)
        && provided.len() == cells().count()
        && provided.iter().zip(cells()).all(|(row, cell)| {
            row.cell == cell
                && (!has(Group::Color) || row.color.len() == cell * 4)
                && (!has(Group::Normal) || row.normal.len() == cell * 4)
                && (!has(Group::Properties)
                    || (row.roughness.len() == cell && row.metalness.len() == cell))
                && (!has(Group::Live)
                    || (row.live.len() == live_count
                        && row.live.iter().all(|values| values.len() == cell)))
                && (!has(Group::Emissive) || !row.emits || row.emitted.len() == cell)
        })
}

impl Session {
    /// Keeps what a finished build made of its layered stacks: their planes (under `key`) and the
    /// rasters of intrinsic outputs that gained values; nothing for a build that keeps none.
    fn keep_stack(
        &self,
        stack: StackPlanes,
        key: &dyn Fn(&str) -> ContentKey,
        keep: bool,
    ) -> Result<(), String> {
        if !keep {
            return Ok(());
        }
        for (raster, working) in stack.rasters {
            if working.changed {
                let bytes = working.raster.bytes();
                self.runtime.retain(
                    INTRINSIC_OUTPUTS,
                    raster,
                    Artifact::Material(Arc::new(BakedReceiver::Intrinsic(working.raster))),
                    bytes,
                    true,
                )?;
            }
        }
        self.keep_planes(stack.baked, key)
    }

    /// Keeps planes of a layered stack under `key`, apart from the build graph's store.
    fn keep_planes(
        &self,
        planes: Vec<(String, Arc<BakedReceiver>)>,
        key: &dyn Fn(&str) -> ContentKey,
    ) -> Result<(), String> {
        for (id, plane) in planes {
            let bytes = plane.bytes();
            self.runtime.retain(
                LAYER_PLANES,
                key(&id),
                Artifact::Material(plane),
                bytes,
                false,
            )?;
        }
        Ok(())
    }
}

/// A plane baked for the external input `name`, as a `plane/` node's artifact, checked against
/// the type the program reads it as.
fn baked_plane(
    program: &Program,
    name: &str,
    plane: program::Plane,
) -> Result<Arc<BakedReceiver>, String> {
    let wanted = program
        .metadata()
        .externals
        .iter()
        .find(|external| external.name == name)
        .map(|external| match external.kind {
            program::Type::Scalar => 1,
            program::Type::Vec2 => 2,
            _ => 3,
        });
    if wanted != Some(plane.components()) {
        return Err(format!(
            "External plane '{name}' holds {} components where the program reads {}.",
            plane.components(),
            wanted.unwrap_or(0)
        ));
    }
    Ok(Arc::new(BakedReceiver::Plane(plane)))
}

/// The components a program of the build reads the external input `name` as: the entry, or
/// else a material planes are baked from.
fn plane_components(program: &Program, planes: &BoundPlanes, name: &str) -> Option<usize> {
    std::iter::once(program)
        .chain(
            planes
                .sources
                .values()
                .map(|source| source.program.as_ref()),
        )
        .flat_map(|program| &program.metadata().externals)
        .find(|external| external.name == name)
        .map(|external| match external.kind {
            program::Type::Scalar => 1,
            program::Type::Vec2 => 2,
            _ => 3,
        })
}

/// A `plane/` node's artifact: the decoded plane, checked against the atlas it covers and the
/// components it is read as (`wanted`).
fn decoded_plane(
    wanted: Option<usize>,
    name: &str,
    bytes: &[u8],
    atlas: &Atlas,
) -> Result<(Artifact, usize), String> {
    let plane = program::Plane::decode_external(name, bytes, atlas.width, atlas.height)?;
    if wanted != Some(plane.components()) {
        return Err(format!(
            "External plane '{name}' holds {} components where the program reads {}.",
            plane.components(),
            wanted.unwrap_or(0)
        ));
    }
    let bytes = plane.bytes();
    Ok((
        Artifact::Material(Arc::new(BakedReceiver::Plane(plane))),
        bytes,
    ))
}

fn seam_plane_artifact(
    channel: super::surface_seams::Channel,
    overlays: &[crate::geometry_recipes::definition::ResolvedSurfaceSeam],
    name: &str,
    atlas: &Atlas,
    only: Option<&RowSet>,
    stopped: &dyn Fn() -> bool,
) -> Result<(Artifact, usize), String> {
    let plane = channel.bake(name, overlays, atlas, rows_window(atlas, only), stopped)?;
    let plane = Arc::new(BakedReceiver::Plane(plane));
    let bytes = plane.bytes();
    Ok((Artifact::Material(plane), bytes))
}

pub(super) fn seam_neighbor(
    atlas: &Atlas,
    chart: &Chart,
    location: [usize; 2],
    triangle: usize,
    point: [f64; 2],
) -> bool {
    bake::neighbor_texel(
        |x, y| atlas.texel(chart, x, y),
        chart,
        location,
        triangle,
        point,
    )
    .is_some()
}

/// The external planes among a node's dependencies (roles `plane/<name>`).
fn external_planes(dependencies: &BTreeMap<String, Arc<Artifact>>) -> Vec<&program::Plane> {
    dependencies
        .iter()
        .filter(|(role, _)| role.starts_with("plane/"))
        .filter_map(|(_, artifact)| match artifact.as_ref() {
            Artifact::Material(baked) => match baked.as_ref() {
                BakedReceiver::Plane(plane) => Some(plane),
                _ => None,
            },
            _ => None,
        })
        .collect()
}

/// One group's baked result.
pub(crate) enum BakedReceiver {
    /// The base color map; `blend` when any texel is translucent. Also the one map of an inspection.
    Color {
        image: BakedImage,
        blend: bool,
    },
    Normal(BakedImage),
    Properties(BakedImage),
    /// Present only when some texel emits: the strength that normalizes the map, and the map.
    Emissive(Option<(f64, BakedImage)>),
    Live {
        images: Vec<BakedImage>,
        operations: Vec<LiveDescriptor>,
    },
    /// The values of one field at every texel, kept for later bakes (see [FieldPlan]).
    Plane(program::FieldPlane),
    /// The values of one intrinsic field by position of the material's domain.
    Intrinsic(IntrinsicRaster),
    /// One field of a field bake, packed in its shader texture's component order.
    Texels(Vec<f32>),
}

impl BakedReceiver {
    fn images(&self) -> Vec<&BakedImage> {
        match self {
            Self::Color { image, .. } | Self::Normal(image) | Self::Properties(image) => {
                vec![image]
            }
            Self::Emissive(emission) => emission.iter().map(|(_, image)| image).collect(),
            Self::Live { images, .. } => images.iter().collect(),
            Self::Plane(_) | Self::Texels(_) | Self::Intrinsic(_) => Vec::new(),
        }
    }

    /// Bytes this result retains, for artifact admission.
    fn bytes(&self) -> usize {
        match self {
            Self::Plane(plane) => return plane.bytes(),
            Self::Intrinsic(raster) => return raster.bytes(),
            Self::Texels(texels) => return texels.len() * 4 + 64,
            _ => {}
        }
        self.images()
            .iter()
            .map(|image| image.resource.bytes.len() + image.id.len())
            .sum::<usize>()
            + 256
    }
}

fn shader_binding(request: &Request) -> program::ShaderBinding<'_> {
    program::ShaderBinding {
        parameters: &request.parameters,
        seed: request.seed,
        mapping: request.mapping,
        domain: request.domain,
        gravity: request.gravity,
    }
}

fn live_program(
    compiled: &Program,
    request: &Request,
) -> Result<Option<superspec_types::material::LiveProgram>, String> {
    program::live_program(compiled, &shader_binding(request))
}

fn published_program(
    compiled: &Program,
    request: &Request,
    image_bytes: &BTreeMap<String, Arc<[u8]>>,
) -> Option<(PublishedWgsl, BTreeMap<String, ImageResource>)> {
    program::published_program(
        compiled,
        &shader_binding(request),
        image_bytes,
        image_digest,
    )
}

/// The material of a receiver, assembled from its groups' maps exactly as a bake of the whole
/// receiver builds it. A painted material keeps its program beside the maps (`live`).
fn assemble(
    groups: &BTreeMap<Group, Arc<BakedReceiver>>,
    inspecting: bool,
    declared: &program::Metadata,
    live: Option<&superspec_types::material::LiveProgram>,
    linked: Option<&PublishedWgsl>,
    flat_pbr: Option<[f64; 2]>,
) -> Result<(Material, BTreeMap<String, ImageResource>), String> {
    let missing = || "A baked map is missing.".to_owned();
    let mut images = BTreeMap::new();
    let mut take = |baked: &BakedReceiver| {
        for image in baked.images() {
            images.insert(image.id.clone(), image.resource.clone());
        }
    };
    let Some(color) = groups.get(&if inspecting {
        Group::Inspection
    } else {
        Group::Color
    }) else {
        return Err(missing());
    };
    let BakedReceiver::Color { image, blend } = color.as_ref() else {
        return Err(missing());
    };
    take(color);
    let [roughness, metalness] = flat_pbr.unwrap_or([1., 1.]);
    let mut material = Material {
        color: "#ffffff".into(),
        repeat: 1.,
        roughness,
        metalness,
        texture: Some(image.id.clone()),
        alpha_mode: blend.then_some(AlphaMode::Blend),
        ..Default::default()
    };
    // What the recipe declares about how it is drawn. A cutout is drawn where its opacity
    // reaches the cutoff, whatever the opacities are.
    if let (Some(cutoff), false) = (declared.alpha_cutoff, inspecting) {
        material.alpha_mode = Some(AlphaMode::Mask);
        material.alpha_cutoff = Some(cutoff);
    }
    if declared.double_sided {
        material.double_sided = Some(true);
    }
    declared.record_drawing(&mut material);
    if declared.shading == program::Shading::Painted && !inspecting {
        material.shading = Some(superspec_types::material::Shading::Painted);
        material.program = live.cloned();
    }
    material.wgsl = linked.cloned();
    if inspecting {
        material.color = "#000000".into();
        material.emissive = Some("#ffffff".into());
        material.emissive_texture = Some(image.id.clone());
        material.metalness = 0.;
    } else {
        for group in [
            Group::Normal,
            Group::Properties,
            Group::Emissive,
            Group::Live,
        ] {
            if flat_pbr.is_some() && matches!(group, Group::Normal | Group::Properties) {
                continue;
            }
            let baked = groups.get(&group).ok_or_else(missing)?;
            take(baked);
            match baked.as_ref() {
                BakedReceiver::Normal(image) => {
                    material.normal_texture = Some(image.id.clone());
                    material.normal_scale = Some(declared.normal_map_scale.unwrap_or(1.));
                }
                BakedReceiver::Properties(image) => {
                    material.metallic_roughness_texture = Some(image.id.clone());
                }
                BakedReceiver::Emissive(Some((strength, image))) => {
                    material.emissive = Some("#ffffff".into());
                    material.emissive_strength = Some(*strength);
                    material.emissive_texture = Some(image.id.clone());
                }
                BakedReceiver::Emissive(None) => {}
                BakedReceiver::Live { operations, .. } => material.live = operations.clone(),
                BakedReceiver::Color { .. }
                | BakedReceiver::Plane(_)
                | BakedReceiver::Texels(_)
                | BakedReceiver::Intrinsic(_) => return Err(missing()),
            }
        }
    }
    material.id.clear();
    material.id = format!("studio/material/{}", hash(&json(&material)));
    Ok((material, images))
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn failure_in(program: &Program, message: String) -> Diagnostic {
    Diagnostic::message(&program.metadata().entry, message)
}

#[cfg(test)]
#[path = "material_planes_tests.rs"]
mod plane_tests;

#[cfg(test)]
#[path = "material_layers_tests.rs"]
mod layer_tests;
