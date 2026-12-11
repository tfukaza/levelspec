//! Native/browser authoring sessions. Source, supplied bytes and preview assignments are explicit.
mod item;
mod layout;
pub(crate) mod material;
pub use material::artifacts::{MaterialBakeCache, MaterialBakeStats};
pub mod occlusion;
pub mod occlusion_store;
pub mod paging;
mod project;
pub(crate) mod receiver;
pub mod recipe;
mod surface_seams;
pub(crate) use item::PlacedItemState;
pub(crate) use layout::ChartRecords;
pub use layout::{LAYOUT_RECORD, PreparedProject, ProjectFields, ProjectLayouts, ReceiverLayout};
pub use material::{
    ColorBakeUpload, ComputeBakeUpload, FieldBake, MAX_PROPERTY_SAMPLE_CHECK, MaterialSampleCheck,
    PendingBake, PropertySampleCheck,
};
#[cfg(feature = "authoring")]
pub use material::{PlanarMaterialChart, PlanarMaterialMaps, PreparedPlanarMaterials};
pub(crate) use project::ContactScene;
pub use project::{
    Base, MAX_ASSIGNMENTS, MAX_MODELS, MaterialAssignment, ModelSource, Project, ProjectOutput,
    Target,
};

use crate::Session;
use crate::materialspec::program::{self, Program, Sources};
use crate::session::Artifact;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc};
use superspec_model::{Scene, instances::Model};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receiver {
    pub id: String,
    pub object_id: String,
    pub positions: Vec<f64>,
    pub normals: Vec<f64>,
    pub uvs: Vec<f64>,
    pub indices: Vec<u32>,
    /// Inputs carried by the receiver's geometry. They do not participate in raster evaluation.
    #[serde(skip)]
    pub vertex_attributes: superspec_model::attributes::VertexAttributes,
    #[serde(default)]
    pub object_to_world: Option<[f64; 16]>,
    /// Segments where this receiver's edges meet another surface, in world meters. Hosts that
    /// know the whole scene supply them; they become `contact` features for receiver queries.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub contacts: Vec<Contact>,
}

impl Receiver {
    pub(crate) fn from_mesh(
        scene: &Scene,
        mesh: &superspec_model::Mesh,
        transform: Option<[f64; 16]>,
    ) -> Self {
        use superspec_geometry::math::{cross, sub, unit};

        let channels = |values: &[f32], components| {
            values[mesh.vertex_start * components
                ..(mesh.vertex_start + mesh.vertex_count) * components]
                .iter()
                .map(|&value| f64::from(value))
                .collect()
        };
        let positions: Vec<_> = channels(&scene.positions, 3);
        let point = |index: u32| {
            let at = 3 * index as usize;
            std::array::from_fn(|axis| positions[at + axis])
        };
        // Clipped openings can leave zero-area triangles after positions are rounded to f32.
        // They draw no fragments and have no texture frame. The admitted scene keeps its
        // original physical mesh, while the material receiver uses the drawable triangles.
        let indices = scene.indices[mesh.index_start..mesh.index_start + mesh.index_count]
            .chunks_exact(3)
            .filter(|triangle| {
                let a = point(triangle[0]);
                let b = point(triangle[1]);
                let c = point(triangle[2]);
                unit(cross(sub(b, a), sub(c, a))).is_ok()
            })
            .flatten()
            .copied()
            .collect();
        Self {
            id: mesh.id.clone(),
            object_id: mesh.object_id.clone(),
            positions,
            normals: channels(&scene.normals, 3),
            uvs: channels(&scene.uvs, 2),
            indices,
            vertex_attributes: scene
                .manifest
                .mesh_attributes
                .get(&mesh.id)
                .cloned()
                .unwrap_or_default(),
            object_to_world: transform,
            contacts: Vec::new(),
        }
    }
}

/// A finite segment, in world meters, where a receiver meets another surface.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct Contact {
    pub start: [f64; 3],
    pub end: [f64; 3],
}

pub use superspec_types::material::{receiver::PatternAnchor as Anchor, shader::Mapping};

/// Atlas sizing and row scheduling. All profiles evaluate the same program at the same texel.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Profile {
    #[default]
    Preview,
    Production,
    Ultra,
}

impl Profile {
    /// Device-portable edge for a published image and the interactive preview edge.
    pub fn max_resolution(self) -> Option<usize> {
        match self {
            Self::Preview => Some(512),
            Self::Production | Self::Ultra => Some(superspec_codec::ktx2::MAX_EDGE),
        }
    }

    /// Bound decoded RGBA buffers before allocating pixel owners, maps or working planes.
    pub fn atlas_pixel_allowance(self) -> usize {
        if self != Self::Preview {
            superspec_types::limits::MAX_IMAGE_BYTES / 4
        } else {
            2048 * 2048
        }
    }

    fn grows_production_atlas(self, density: Option<f64>, fit_density: bool) -> bool {
        self == Self::Production && density.is_some() && !fit_density
    }

    /// Worker threads for one receiver's rows. Wasm and previews bake on the calling thread.
    pub fn threads(self) -> usize {
        if self == Self::Preview {
            return 1;
        }
        crate::runtime::dispatch::authoring_threads()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Request {
    pub kind: String,
    pub entry: String,
    pub source: String,
    pub modules: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub material_lods: program::MaterialLodSources,
    pub parameters: BTreeMap<String, serde_json::Value>,
    pub seed: u32,
    pub resolution: usize,
    pub inspection: Option<String>,
    pub receivers: Vec<Receiver>,
    #[serde(skip)]
    pub page_contexts: BTreeMap<String, Arc<paging::PageContext>>,
    pub mapping: Mapping,
    pub domain: [f64; 2],
    pub edges: Vec<program::Edge>,
    pub gravity: [f64; 3],
    pub placement_transform: Option<crate::geometry_recipes::definition::Transform>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_placement_id: Option<String>,
    pub slot_overrides: BTreeMap<String, program::MaterialRequest>,
    pub profile: Profile,
    /// Texels per meter. Production and Ultra preserve authored density within the
    /// image allocation allowance and reject receivers they cannot represent.
    /// The interactive Preview profile fits its atlas within the preview budget.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub texel_density: Option<f64>,
    /// WorldSpec may fit an inferred density target to the atlas budget.
    #[serde(skip)]
    pub fit_texel_density: bool,
    /// Texels per meter of single receivers, by receiver id, where it is not `texel_density`.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub texel_densities: BTreeMap<String, f64>,
    /// Planes supplied for the program's external inputs (`external(name, fallback)`), by
    /// receiver id and then input name (see [`PlaneSource`]). The swatch a request without
    /// receivers bakes has the id `studio/swatch`. Names the program does not read are neither
    /// fetched nor baked.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub planes: BTreeMap<String, BTreeMap<String, PlaneSource>>,
    /// Other materials of this request's modules whose values planes are baked from
    /// ([`PlaneSource::Material`]), by a name of the host's choosing: a base under this
    /// request's layer, for example. Each is evaluated over the same receivers, mapping, edges
    /// and gravity, with its own parameters and seed.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub materials: BTreeMap<String, program::MaterialRequest>,
    /// The features each receiver's owner named, by receiver id: polylines in world meters that
    /// programs measure to with `feature_distance(name, limit)` and `feature_tangent`. They are
    /// part of a receiver's layout, like its geometry.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub features: BTreeMap<String, Vec<program::NamedFeature>>,
    /// Shared edges of a procedural solid, assigned to each of its separate face receivers.
    #[serde(skip)]
    pub part_edges: BTreeMap<String, Vec<program::SharedPartEdge>>,
    /// Resolved visual seam overlays, keyed by receiver identity.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub surface_seams:
        BTreeMap<String, Vec<crate::geometry_recipes::definition::ResolvedSurfaceSeam>>,
    /// The pattern anchor of each receiver, by receiver id, for [`Mapping::Anchored`]. A
    /// receiver without one is anchored at the world's origin along the world's axes.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub anchors: BTreeMap<String, Anchor>,
    /// Weathering layers composed over this request's material, the lowest first (see
    /// [`Layer`]). With layers, the request's own entry, parameters and seed are the base.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<Layer>,
}

/// A weathering layer of a slot: a `defineLayer` recipe of the request's modules with its own
/// parameters and seed, composed over the base and the layers beneath it.
///
/// Each layer is baked as planes of the channels it changes, reading the surface beneath through
/// the planes of whichever material below last changed each channel; the channels it leaves
/// pass through by reference. So the base is baked once whatever stack it is under, and adding,
/// removing or editing a layer bakes only that layer and the ones above it.
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Layer {
    pub entry: String,
    pub parameters: BTreeMap<String, serde_json::Value>,
    pub seed: u32,
    /// The receiver feature each named feature the layer measures to follows, by the layer's
    /// own name for it: `{ "follow": "sill" }` makes `featureDistance("follow", ...)` measure to
    /// the receiver's `sill`. Names left out are the receiver's own. A list
    /// (`{ "follow": ["sill", "drip"] }`) follows several at once: the layer's name then
    /// measures to the nearest of all their polylines, at the cost of one layer.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub follow: BTreeMap<String, program::Follow>,
}

impl From<&crate::geometry_recipes::definition::LayerRequest> for Layer {
    fn from(layer: &crate::geometry_recipes::definition::LayerRequest) -> Self {
        Self {
            entry: layer.entry.clone(),
            parameters: layer.parameters.clone(),
            seed: layer.seed,
            follow: layer.follow.clone(),
        }
    }
}

/// An item's features (`geometry_recipes::definition::output::Feature`: joint, end, bracket-contact,
/// opening-edge, sill, base, top) as named receiver features, in world meters: `transform` is
/// the column-major placement of the space the item's features and bounds are in. Every
/// receiver of the item may be given all of them; a query finds only those near its samples.
pub fn item_features(
    features: &[crate::geometry_recipes::definition::Feature],
    transform: &[f64; 16],
) -> Vec<program::NamedFeature> {
    let place = |p: &[f64; 3]| -> [f64; 3] {
        std::array::from_fn(|row| {
            transform[row] * p[0]
                + transform[4 + row] * p[1]
                + transform[8 + row] * p[2]
                + transform[12 + row]
        })
    };
    let turn = |d: [f64; 3]| -> [f64; 3] {
        let turned: [f64; 3] = std::array::from_fn(|row| {
            transform[row] * d[0] + transform[4 + row] * d[1] + transform[8 + row] * d[2]
        });
        let length = turned.iter().map(|v| v * v).sum::<f64>().sqrt();
        if length > 1e-12 {
            turned.map(|v| v / length)
        } else {
            d
        }
    };
    features
        .iter()
        .map(|feature| {
            let points: Vec<[f64; 3]> = feature.points.iter().map(place).collect();
            // A zone's identity is where its edge starts in the world (to the millimeter), its
            // name and the seed its owner gave it: every receiver that holds the zone sees one
            // identity, and every edge its own.
            let zone = feature.zone.as_ref().map(|zone| {
                let start = points.first().copied().unwrap_or_default();
                let millimeters = start.map(|v| (v * 1000.).round() as i64 as u64);
                let name = superspec_types::hash::fnv1a64(feature.name.as_bytes());
                program::Zone {
                    down: turn(zone.down),
                    id: program::zone_id(&[
                        millimeters[0],
                        millimeters[1],
                        millimeters[2],
                        name,
                        zone.id.to_bits(),
                    ]),
                    ..zone.clone()
                }
            });
            program::NamedFeature {
                name: feature.name.clone(),
                points,
                closed: feature.closed,
                zone,
            }
        })
        .collect()
}

/// Where the plane bound to an external input comes from.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum PlaneSource {
    /// An asset holding an encoded plane (`program::Plane::encode_external`) over the
    /// receiver's atlas.
    Asset(String),
    /// A value of one of the request's [`Request::materials`], baked over the receiver in the
    /// same build: a field (exact, with its filtering estimate) or one of the outputs
    /// `base_color`, `roughness`, `metalness`, `height`, `emissive` and `opacity`.
    Material { material: String, value: String },
}
impl From<&str> for PlaneSource {
    fn from(asset: &str) -> Self {
        Self::Asset(asset.to_owned())
    }
}
impl From<String> for PlaneSource {
    fn from(asset: String) -> Self {
        Self::Asset(asset)
    }
}
impl Request {
    /// The texels per meter a receiver of this request is baked at: its own
    /// (`texel_densities`), else the request's.
    pub(crate) fn density_of(&self, receiver: &str) -> Option<f64> {
        self.texel_densities
            .get(receiver)
            .copied()
            .or(self.texel_density)
    }

    fn fit_density_of(&self, receiver: &str) -> bool {
        self.fit_texel_density && !self.texel_densities.contains_key(receiver)
    }

    /// A metric chart needs useful near detail even when an author has not specified a density.
    /// The implicit target can fit down within a bounded image. Authored targets use their own limits.
    fn chart_sizing(&self, receiver: &str) -> (usize, Option<f64>, bool) {
        let density = self.density_of(receiver);
        if density.is_none()
            && self.profile != Profile::Preview
            && matches!(self.mapping, Mapping::Metric | Mapping::Anchored)
            && receiver != receiver::SWATCH_ID
            && self.resolution >= 16
        {
            (self.resolution, Some(128.), true)
        } else {
            (self.resolution, density, self.fit_density_of(receiver))
        }
    }

    fn grows_production_atlas(&self, receiver: &str) -> bool {
        self.profile
            .grows_production_atlas(self.density_of(receiver), self.fit_density_of(receiver))
    }

    fn material_source(&self, entry: &str) -> Option<&str> {
        if self.kind == "material" && entry == self.entry {
            Some(&self.source)
        } else {
            self.modules
                .get(entry)
                .map(String::as_str)
                .or_else(|| surface_seams::layer_source(entry))
                .or_else(|| superspec_catalog::material_module(entry))
        }
    }

    fn select_material(&self, entry: &str) -> Option<Self> {
        let mut selected = self.clone();
        selected.source = self.material_source(entry)?.into();
        selected.kind = "material".into();
        selected.entry = entry.to_owned();
        Some(selected)
    }
}
fn item_asset(
    path: &str,
    modules: &BTreeMap<String, String>,
    assets: &superspec_types::asset::Reader<'_>,
) -> Result<Arc<[u8]>, String> {
    if let Some(source) = modules.get(path) {
        return Ok(Arc::from(source.as_bytes()));
    }
    if superspec_types::asset::is_geometry_source(path) {
        return assets(path).or_else(|error| {
            superspec_catalog::text(path)
                .map(|source| Arc::from(source.as_bytes()))
                .ok_or(error)
        });
    }
    superspec_catalog::text(path)
        .map_or_else(|| assets(path), |source| Ok(Arc::from(source.as_bytes())))
}

impl Default for Request {
    fn default() -> Self {
        Self {
            kind: "material".into(),
            entry: "main.material.ts".into(),
            source: String::new(),
            modules: BTreeMap::new(),
            material_lods: BTreeMap::new(),
            parameters: BTreeMap::new(),
            seed: 0,
            resolution: 128,
            inspection: None,
            receivers: vec![],
            page_contexts: BTreeMap::new(),
            mapping: Mapping::Object,
            domain: [1., 1.],
            edges: vec![],
            gravity: [0., 0., -1.],
            placement_transform: None,
            item_placement_id: None,
            slot_overrides: BTreeMap::new(),
            profile: Profile::Preview,
            texel_density: None,
            fit_texel_density: false,
            texel_densities: BTreeMap::new(),
            planes: BTreeMap::new(),
            materials: BTreeMap::new(),
            features: BTreeMap::new(),
            part_edges: BTreeMap::new(),
            surface_seams: BTreeMap::new(),
            anchors: BTreeMap::new(),
            layers: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    pub code: String,
    pub source_name: String,
    pub line: usize,
    pub column: usize,
    pub offset: usize,
    pub end: Option<usize>,
    pub message: String,
}
impl From<program::ProgramDiagnostic> for Diagnostic {
    fn from(value: program::ProgramDiagnostic) -> Self {
        Self {
            code: value.code.into(),
            source_name: value.source.module,
            line: value.source.location.line,
            column: value.source.location.column,
            offset: value.source.location.offset,
            end: value.source.location.end,
            message: value.message,
        }
    }
}
impl Diagnostic {
    pub fn message(source: &str, message: impl Into<String>) -> Self {
        Self {
            code: "AUTHORING_INPUT".into(),
            source_name: source.into(),
            line: 1,
            column: 1,
            offset: 0,
            end: None,
            message: message.into(),
        }
    }
}

pub struct Output {
    pub model: Model,
    pub metadata: serde_json::Value,
}
impl Output {
    pub fn scene(&self, revision: u32) -> Result<Scene, String> {
        self.model.scene(revision)
    }

    /// Add the receivers another bake of the same request produced.
    fn absorb(&mut self, output: Output) {
        self.model.meshes.extend(output.model.meshes);
        self.model.materials.extend(output.model.materials);
        self.model.images.extend(output.model.images);
        self.model
            .material_receivers
            .extend(output.model.material_receivers);
        self.model.instances.extend(output.model.instances);
        if let (Some(target), Some(atlases)) = (
            self.metadata["atlases"].as_array_mut(),
            output.metadata["atlases"].as_array(),
        ) {
            target.extend(atlases.iter().cloned());
        }
    }
}

pub(crate) struct CachedProgram {
    sources: BTreeMap<String, String>,
    entry: String,
    program: Arc<Program>,
    bytes: usize,
}
impl Session {
    pub(crate) fn add_scene_contacts(
        &mut self,
        request: &mut Request,
        scene: &Scene,
        contacts: &std::cell::OnceCell<ContactScene>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(), Vec<Diagnostic>> {
        let program = self.program(request)?;
        if program
            .metadata()
            .required_inputs
            .iter()
            .any(|input| input == "features")
        {
            let contacts = contacts.get_or_init(|| ContactScene::new(scene));
            for receiver in &mut request.receivers {
                if cancelled() {
                    return Err(vec![Diagnostic::message(
                        &request.entry,
                        "Material authoring cancelled.",
                    )]);
                }
                receiver.contacts = contacts.contacts(scene, receiver);
            }
        }
        Ok(())
    }

    pub fn library_assets(&mut self, request: &Request) -> Vec<String> {
        self.library_assets_with(request, &|path| {
            Err(format!("Asset {path} has yet to be supplied."))
        })
    }

    /// Discover shipped assets using the same parameter choices and source reads as the build.
    /// A host can supply companion bytes and call again to follow reads inside imported models.
    pub fn library_assets_with(
        &mut self,
        request: &Request,
        supplied: &superspec_types::asset::Reader<'_>,
    ) -> Vec<String> {
        self.library_dependencies_with(request, supplied)
            .into_names()
            .into_iter()
            .collect()
    }

    pub fn library_dependencies_with(
        &mut self,
        request: &Request,
        supplied: &superspec_types::asset::Reader<'_>,
    ) -> superspec_model::library_assets::LibraryDependencies {
        use crate::geometry_recipes::definition;
        use superspec_model::library_assets::LibraryDependencies;

        let mut names = std::collections::BTreeSet::new();
        let mut optional = std::collections::BTreeSet::new();
        let entries = if request.kind == "material" {
            // A slot's layers and the materials its planes are baked from read images too.
            std::iter::once(request.entry.clone())
                .chain(request.layers.iter().map(|layer| layer.entry.clone()))
                .chain(
                    request
                        .materials
                        .values()
                        .map(|material| material.entry.clone()),
                )
                .collect()
        } else if matches!(request.kind.as_str(), "geometry" | "geometry-draft") {
            definition::parse(&request.entry, &request.source)
                .and_then(|definition| {
                    // Export installs every rendition. Its conditional parts can refer to different
                    // imported models, buffer companions and finishes than the nearest geometry.
                    for lod in &definition.lods {
                        let (alternative, parameters) =
                            definition.render_alternative(lod, &request.parameters);
                        let alternate_request = Request {
                            source: serde_json::to_string(&alternative)
                                .expect("serializable geometry definition"),
                            parameters,
                            ..request.clone()
                        };
                        let dependencies =
                            self.library_dependencies_with(&alternate_request, supplied);
                        names.extend(dependencies.required);
                        optional.extend(dependencies.optional);
                    }
                    let controls = request
                        .profile
                        .item_controls(&definition, &request.parameters);
                    if let Some(asset) = definition.glb_asset()?
                        && superspec_catalog::asset(&asset).is_some()
                    {
                        names.insert(asset);
                    }
                    for (index, decal) in definition.decals.iter().enumerate() {
                        let image =
                            definition.decal_image(decal, &format!("/decals/{index}/image"))?;
                        if superspec_catalog::asset(&image).is_some()
                            || superspec_catalog::image_name(&image).is_some()
                        {
                            names.insert(image);
                        }
                    }
                    // Follow the same checked part choices and slot inheritance as an item build.
                    // A later pass can read model companions once the host supplies the model.
                    if definition.parts.iter().any(|part| {
                        matches!(
                            part.generator,
                            definition::Generator::Glb { .. } | definition::Generator::Geometry(_)
                        )
                    }) {
                        // A binary companion must come from the host. A catalog source the host may
                        // replace, such as a nested item, is read from the catalog when it does not.
                        let catalog_reads = std::cell::RefCell::new(Vec::new());
                        let source_reads = std::cell::RefCell::new(Vec::new());
                        let sources = |path: &str| {
                            item_asset(path, &request.modules, &|path| {
                                if let Some(asset) = superspec_catalog::asset(path) {
                                    let reads = if asset.text.is_none() {
                                        &catalog_reads
                                    } else {
                                        &source_reads
                                    };
                                    reads.borrow_mut().push(path.to_owned());
                                }
                                supplied(path)
                            })
                        };
                        let mut environment = self.item_environment(&sources);
                        let prepared = definition::prepare_in(
                            &definition,
                            &controls,
                            &mut environment,
                            &|| false,
                        );
                        names.extend(catalog_reads.into_inner());
                        optional.extend(source_reads.into_inner());
                        if let Ok(prepared) = prepared {
                            return Ok((prepared.materials, prepared.layers));
                        }
                    }
                    let values = definition.resolve_parameters(&controls)?;
                    Ok((
                        definition.materials(&values)?,
                        definition.resolved_layers(&values)?,
                    ))
                })
                .map(|(mut slots, layers)| {
                    slots.extend(request.slot_overrides.clone());
                    slots
                        .into_values()
                        .map(|slot| slot.entry)
                        .chain(layers.into_values().flatten().map(|layer| layer.entry))
                        .collect()
                })
                .unwrap_or_default()
        } else {
            vec![]
        };
        for entry in entries {
            if matches!(request.kind.as_str(), "geometry" | "geometry-draft")
                && let Some(material) = superspec_catalog::material(&entry)
            {
                names.extend(material.companions().into_iter().map(str::to_owned));
            }
            if request.kind == "geometry-draft" {
                continue;
            }
            if let Some(material) = request.select_material(&entry) {
                if let Ok(program) = self.program(&material) {
                    if material.profile != Profile::Preview {
                        optional.extend(
                            material::precomputed_images(&material.entry, &material.source)
                                .map(str::to_owned),
                        );
                    }
                    names.extend(
                        program
                            .metadata()
                            .required_inputs
                            .iter()
                            .filter_map(|input| input.strip_prefix("image:"))
                            .filter(|name| {
                                name.starts_with("superspec-material:")
                                    || superspec_catalog::asset(name).is_some()
                            })
                            .map(str::to_owned),
                    );
                }
            }
        }
        LibraryDependencies {
            required: names,
            optional,
        }
    }

    pub fn build(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Output, Vec<Diagnostic>> {
        self.build_request(request, revision, assets, cancelled, false)
    }

    /// Compile the independent receiver charts of a whole-scene material binding.
    pub(crate) fn build_bound_material(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Output, Vec<Diagnostic>> {
        if request.page_contexts.is_empty() || request.receivers.len() < 2 {
            return self.build_request(request, revision, assets, cancelled, true);
        }
        // Only encoded artifacts accumulate across spatial pages. Pixel owners, intermediate
        // planes and graph outputs for one page can be released before baking the next.
        let mut batch = request.clone();
        let receivers = std::mem::take(&mut batch.receivers);
        // Receivers no page was cut from are baked together: with shared tiles they are the
        // ones a tile serves, and `build_request` separates any it cannot.
        let (whole, receivers): (Vec<_>, Vec<_>) = if self.shared_tile_period.is_some() {
            receivers
                .into_iter()
                .partition(|receiver| !request.page_contexts.contains_key(&receiver.id))
        } else {
            (Vec::new(), receivers)
        };
        let mut result: Option<Output> = None;
        for group in std::iter::once(whole)
            .filter(|whole| !whole.is_empty())
            .chain(receivers.into_iter().map(|receiver| vec![receiver]))
        {
            batch.receivers = group;
            let output = self.build_request(&batch, revision, assets, cancelled, true)?;
            match result.as_mut() {
                Some(combined) => combined.absorb(output),
                None => result = Some(output),
            }
        }
        Ok(result.expect("multiple receivers"))
    }

    /// With shared tiles, the receivers of a material request a repeating tile serves, when
    /// the others need charts of their own.
    fn tiled_receivers(&mut self, request: &Request) -> Option<Vec<bool>> {
        let shared = self.shared_tile_period?;
        if request.kind != "material" || request.receivers.len() < 2 {
            return None;
        }
        let program = self.program(request).ok()?;
        let fits = material::repeated::repeat_receivers(request, &program, Some(shared))?;
        (fits.contains(&true) && fits.contains(&false)).then_some(fits)
    }

    fn build_request(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
        partition_receivers: bool,
    ) -> Result<Output, Vec<Diagnostic>> {
        if request.source.len() > 1024 * 1024
            || request.modules.len() > 128
            || request.modules.values().map(String::len).sum::<usize>() > 8 * 1024 * 1024
        {
            return Err(vec![Diagnostic::message(
                &request.entry,
                "Authoring source allowance exceeded.",
            )]);
        }
        if let Some(fits) = self.tiled_receivers(request) {
            // One tile serves the receivers it fits. The others keep charts of their own.
            let mut tiled = request.clone();
            let mut charted = request.clone();
            let mut fits = fits.into_iter();
            (tiled.receivers, charted.receivers) = std::mem::take(&mut tiled.receivers)
                .into_iter()
                .partition(|_| fits.next() == Some(true));
            let mut output =
                self.build_request(&charted, revision, assets, cancelled, partition_receivers)?;
            output.absorb(self.build_request(
                &tiled,
                revision,
                assets,
                cancelled,
                partition_receivers,
            )?);
            return Ok(output);
        }
        self.begin_authoring(revision, &request.entry)?;
        match request.kind.as_str() {
            "material" => self.material(request, revision, assets, cancelled, partition_receivers),
            "geometry" | "geometry-draft" | "import-glb" => {
                self.item(request, revision, assets, cancelled)
            }
            _ => Err(vec![Diagnostic::message(
                &request.entry,
                "Unknown authoring request kind.",
            )]),
        }
    }

    pub(crate) fn begin_authoring(
        &self,
        revision: u64,
        entry: &str,
    ) -> Result<(), Vec<Diagnostic>> {
        if self
            .authoring_revision
            .get()
            .is_some_and(|previous| revision < previous)
        {
            return Err(vec![Diagnostic::message(
                entry,
                "Build revision is obsolete.",
            )]);
        }
        self.authoring_revision.set(Some(revision));
        self.begin_build();
        Ok(())
    }

    fn program(&mut self, request: &Request) -> Result<Arc<Program>, Vec<Diagnostic>> {
        // A Studio project can carry both geometry recipes and MaterialSpec
        // modules. Only material sources belong in the program's source budget.
        let mut modules: BTreeMap<_, _> = request
            .modules
            .iter()
            .filter(|(name, _)| !superspec_types::asset::is_geometry_source(name))
            .map(|(name, source)| (name.clone(), source.clone()))
            .collect();
        modules.insert(request.entry.clone(), request.source.clone());
        if let Some(cached) = self.programs.get_mut().iter().find(|cached| {
            cached.entry == request.entry
                && cached.sources.iter().all(|(name, text)| {
                    modules
                        .get(name)
                        .map(String::as_str)
                        .or_else(|| superspec_catalog::material_module(name))
                        == Some(text.as_str())
                })
        }) {
            return Ok(cached.program.clone());
        }
        let program = Arc::new(
            program::compile(&Sources {
                entry: request.entry.clone(),
                modules: modules.clone(),
            })
            .map_err(|errors| errors.into_iter().map(Diagnostic::from).collect::<Vec<_>>())?,
        );
        self.retain_program(program.clone(), 32 * 1024 * 1024);
        Ok(program)
    }

    fn retain_program(&mut self, program: Arc<Program>, allowance: usize) {
        let sources: BTreeMap<String, String> = program
            .source_modules()
            .map(|(name, text)| (name.to_owned(), text.to_owned()))
            .collect();
        let entry = program.metadata().entry.clone();
        // This cache owns another source lookup copy in addition to the Program.
        let map_node = 11 * std::mem::size_of::<(String, String)>() + 128;
        let bytes = program
            .retained_bytes()
            .saturating_add(std::mem::size_of::<CachedProgram>())
            .saturating_add(entry.capacity() + 32)
            .saturating_add(sources.len().saturating_mul(map_node))
            .saturating_add(
                sources
                    .iter()
                    .map(|(name, text)| name.capacity() + text.capacity() + 64)
                    .sum::<usize>(),
            );
        if bytes > allowance {
            return;
        }
        while !self.programs.get_mut().is_empty()
            && (self.programs.get_mut().len() >= 16
                || self.program_bytes.get().saturating_add(bytes) > allowance)
        {
            self.program_bytes
                .set(self.program_bytes.get() - self.programs.get_mut().remove(0).bytes);
        }
        self.program_bytes.set(self.program_bytes.get() + bytes);
        self.programs.get_mut().push(CachedProgram {
            sources,
            entry,
            program,
            bytes,
        });
    }
}

#[cfg(test)]
mod program_retention_tests {
    use super::*;

    fn request(value: f64) -> Request {
        Request {
            entry: "main.material.ts".into(),
            source: format!(
                r#"import {{ defineMaterial, vec3 }} from "@superspec/material/v1";
export default defineMaterial({{ base: {{ baseColor: vec3({value}) }} }});"#
            ),
            ..Default::default()
        }
    }

    #[test]
    fn program_retention_is_byte_bounded_and_oversize_artifacts_still_work() {
        let mut session = Session::default();
        let a = session.program(&request(0.2)).unwrap();
        assert!(Arc::ptr_eq(&a, &session.program(&request(0.2)).unwrap()));
        let a_cost = session.programs.borrow()[0].bytes;
        let b = session.program(&request(0.8)).unwrap();
        let b_cost = session.programs.borrow()[1].bytes;
        assert!(
            a_cost > a.retained_bytes(),
            "the source lookup copy must also be charged"
        );
        let budget = a_cost.max(b_cost);
        let mut bounded = Session::default();
        bounded.retain_program(a.clone(), budget);
        bounded.retain_program(b.clone(), budget);
        assert_eq!(bounded.programs.borrow().len(), 1);
        assert!(Arc::ptr_eq(&bounded.programs.borrow()[0].program, &b));
        assert!(bounded.program_bytes.get() <= budget);
        let mut rejected = Session::default();
        rejected.retain_program(a.clone(), a_cost - 1);
        assert!(rejected.programs.borrow().is_empty());
        assert_eq!(
            a.evaluate(&Default::default(), &Default::default())
                .unwrap()
                .base_color,
            [0.2; 3]
        );
        rejected.retain_program(b, b_cost);
        assert_eq!(rejected.programs.borrow().len(), 1);
        assert_eq!(rejected.program_bytes.get(), b_cost);
    }
}
