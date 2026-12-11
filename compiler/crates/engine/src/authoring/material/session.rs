//! Plans and executes shared MaterialSpec authoring work for a session.

use super::super::{
    Artifact, Diagnostic, Mapping, Output, PlaneSource, Profile, Receiver, Request, Session,
    receiver::{self, Atlas},
};
use super::bake::{
    Row, bake_groups, bake_rows, group_dependencies, group_outputs, live_field_names,
    queries_features,
};
use super::receiver_batch::{BatchOrder, ReceiverBatch};
use super::receiver_plans::{ReceiverPlans, ReceiverWork};
use super::share::{
    DISTRIBUTE_TEXELS, PendingBake, Share, bake_share_key, format_key, write_share,
};
use super::{
    BakedReceiver, Bound, FIELD_CAPTURE_BYTES, FIELD_PLANES, FieldPlan, Group, Groups,
    INTRINSIC_OUTPUT_BYTES, INTRINSIC_OUTPUTS, INTRINSIC_RASTERS, IntrinsicRaster, LAYER_PLANES,
    MIN_FIELD_STEPS, PlaneNode, Rasters, StackContext, StackPlanes, WorkingRaster, assemble,
    bake_output_planes, bake_source_planes, baked_plane, decoded_plane, external_planes,
    field_input_key, field_plane_key, hash, live_program, plane_components, plane_nodes,
    provided_fits, published_program, share_rows, source_value, stack_sources,
};
use crate::{
    materialspec::program::{self, Inputs, Program},
    runtime::{
        dependencies::{Dependency, Node, Plan},
        store::ContentKey,
    },
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};
use superspec_codec::image;
use superspec_model::instances::{IDENTITY, ImageResource, Instance, Model};
use superspec_types::diagnostic::SourceLocation;
use superspec_types::material::LiveArgument;

pub(super) fn node(
    id: String,
    implementation: &str,
    inputs: Vec<u8>,
    dependencies: Vec<Dependency>,
) -> Node {
    Node {
        id,
        implementation: implementation.into(),
        inputs,
        dependencies,
        source: None,
    }
}
pub(super) fn dependency(role: &str, node: impl Into<String>) -> Dependency {
    Dependency {
        role: role.into(),
        node: node.into(),
    }
}

pub(super) const MATERIAL_LANGUAGE: &str = "material-language-v1";
const SOURCE_IMAGE: &str = "source-image-v2";
const MATERIAL_ASSETS: &str = "material-assets-v1";

/// Planned nodes, and the encoded images they read by name.
type SourceNodes = (Vec<Node>, BTreeMap<String, Arc<[u8]>>);

/// The nodes of a request's source modules, program, images and decoded images ("assets": every
/// image without parameters, since a map or field depends on the images, not on parameters it
/// never reads), with the encoded images by name. Every build and field bake of a request plans
/// these the same way, so they share the compiled program and the decoded images.
pub(super) fn source_nodes(
    compiled: &Program,
    request: &Request,
    assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
) -> Result<SourceNodes, String> {
    let mut nodes = Vec::new();
    let mut source_deps = Vec::new();
    for (name, text) in compiled.source_modules() {
        let id = format!("source/{name}");
        nodes.push(node(
            id.clone(),
            "material-source-v1",
            text.as_bytes().into(),
            vec![],
        ));
        source_deps.push(dependency(name, id));
    }
    nodes.push(node(
        "program".into(),
        MATERIAL_LANGUAGE,
        request.entry.as_bytes().into(),
        source_deps,
    ));
    let mut image_bytes = BTreeMap::new();
    for name in compiled
        .metadata()
        .required_inputs
        .iter()
        .filter_map(|input| input.strip_prefix("image:"))
    {
        let bytes = assets(name).map_err(|e| format!("{name}: {e}"))?;
        image_bytes.insert(name.to_owned(), bytes);
    }
    for (name, bytes) in &image_bytes {
        nodes.push(node(
            format!("image/{name}"),
            SOURCE_IMAGE,
            image_digest(bytes).to_vec(),
            vec![],
        ));
    }
    nodes.push(node(
        "assets".into(),
        MATERIAL_ASSETS,
        Vec::new(),
        image_bytes
            .keys()
            .map(|name| dependency(&format!("image/{name}"), format!("image/{name}")))
            .collect(),
    ));
    Ok((nodes, image_bytes))
}

/// SHA-256 of an encoded image. Every build keys its image nodes by their bytes, and hosts hand
/// the same allocation to build after build, so the digest of an allocation is computed once and
/// found again by its address for as long as the host keeps it (an address is only compared while
/// its entry holds the allocation, so it cannot be another image's).
pub(super) fn image_digest(bytes: &Arc<[u8]>) -> [u8; 32] {
    type Known = Vec<(std::sync::Weak<[u8]>, [u8; 32])>;
    static DIGESTS: std::sync::Mutex<Known> = std::sync::Mutex::new(Vec::new());
    const KEPT: usize = 64;
    let Ok(mut known) = DIGESTS.lock() else {
        return Sha256::digest(bytes).into();
    };
    // Entries of images their hosts dropped would otherwise keep those allocations.
    known.retain(|(owner, _)| owner.strong_count() > 0);
    let found = known
        .iter()
        .position(|(owner, _)| std::ptr::addr_eq(owner.as_ptr(), Arc::as_ptr(bytes)));
    if let Some(at) = found {
        // Most recently used last.
        let entry = known.remove(at);
        let digest = entry.1;
        known.push(entry);
        return digest;
    }
    let digest: [u8; 32] = Sha256::digest(bytes).into();
    if known.len() == KEPT {
        known.remove(0);
    }
    known.push((Arc::downgrade(bytes), digest));
    digest
}

/// The node of receiver `index`'s atlas: everything its layout and samples depend on, apart from
/// the names the host gives the receiver.
pub(super) fn layout_node(index: usize, receiver: &Receiver, request: &Request) -> Node {
    let mut identity = receiver.clone();
    identity.id.clear();
    identity.object_id.clear();
    let mut inputs = json(&(
        identity,
        request.resolution,
        request.profile,
        request.mapping,
        request.domain,
        request.gravity,
        request.density_of(&receiver.id),
        request.fit_density_of(&receiver.id),
    ));
    let (_, chart_density, _) = request.chart_sizing(&receiver.id);
    if request.density_of(&receiver.id) != chart_density {
        inputs.extend(b"/metric-default-v1");
        inputs.extend(json(&request.chart_sizing(&receiver.id)));
    }
    if let Some(context) = request.page_contexts.get(&receiver.id) {
        inputs.extend(b"/spatial-page-v2");
        inputs.extend(json(context.as_ref()));
    }
    if request.grows_production_atlas(&receiver.id) {
        inputs.extend(b"/production-authored-density");
    }
    // Named features are part of what a bake of the layout reads; a receiver without any keeps
    // the key it always had.
    if let Some(named) = request.features.get(&receiver.id).filter(|n| !n.is_empty()) {
        inputs.extend(json(named));
    }
    if let Some(edges) = request
        .part_edges
        .get(&receiver.id)
        .filter(|edges| !edges.is_empty())
    {
        inputs.extend(b"/part-edges");
        inputs.extend(json(edges));
    }
    // So is the pattern anchor, where the mapping reads one.
    if let (Mapping::Anchored, Some(anchor)) = (request.mapping, request.anchors.get(&receiver.id))
    {
        inputs.extend(json(anchor));
    }
    node(
        format!("layout/{index}"),
        if request.mapping == Mapping::Anchored && chart_density.is_some() {
            "receiver-atlas-v10"
        } else {
            "receiver-atlas-v9"
        },
        inputs,
        vec![],
    )
}

/// An `image/` node's artifact. Decoding depends only on the encoded bytes, so parameter edits
/// reuse it.
pub(super) fn decoded_image(bytes: &[u8]) -> Result<(Artifact, usize), String> {
    let image = image::decode(bytes)?;
    // Filtered sampling may add mip levels of about the decoded size.
    let retained = image.rgba.len() * 2;
    Ok((
        Artifact::Image(Arc::new(program::Image {
            width: image.width,
            height: image.height,
            rgba: image.rgba,
        })),
        retained,
    ))
}

/// The `assets` node's artifact: inputs holding only the decoded images.
pub(super) fn decoded_assets(
    image_bytes: &BTreeMap<String, Arc<[u8]>>,
    dependencies: &BTreeMap<String, Arc<Artifact>>,
    mips: &program::MipCache,
) -> Result<(Artifact, usize), String> {
    let mut images = BTreeMap::new();
    let mut count = 0usize;
    for name in image_bytes.keys() {
        let Artifact::Image(image) = dependencies[&format!("image/{name}")].as_ref() else {
            unreachable!()
        };
        count += image.rgba.len();
        if count > 64 * 1024 * 1024 {
            return Err("Decoded material images exceed the authoring allowance.".into());
        }
        images.insert(name.clone(), image.clone());
    }
    Ok((
        Artifact::Inputs(Arc::new(Inputs {
            images,
            mips: mips.clone(),
            ..Inputs::default()
        })),
        1024,
    ))
}

/// An `assets:<material>` node's artifact: inputs holding the decoded images among its
/// dependencies.
pub(super) fn source_assets(
    dependencies: &BTreeMap<String, Arc<Artifact>>,
    mips: &program::MipCache,
) -> Result<(Artifact, usize), String> {
    let mut images = BTreeMap::new();
    let mut count = 0usize;
    for (role, artifact) in dependencies {
        if let (Some(name), Artifact::Image(image)) =
            (role.strip_prefix("image/"), artifact.as_ref())
        {
            count += image.rgba.len();
            if count > 64 * 1024 * 1024 {
                return Err("Decoded material images exceed the authoring allowance.".into());
            }
            images.insert(name.to_owned(), image.clone());
        }
    }
    Ok((
        Artifact::Inputs(Arc::new(Inputs {
            images,
            mips: mips.clone(),
            ..Inputs::default()
        })),
        1024,
    ))
}

/// A `layout/` node's artifact: the receiver's atlas.
pub(super) fn receiver_layout(
    receiver: &Receiver,
    request: &Request,
) -> Result<(Artifact, usize), String> {
    let (atlas, bytes) = finish_receiver_layout(prepare_receiver_layout(receiver, request)?);
    Ok((Artifact::Receiver(atlas), bytes))
}

pub(super) fn prepare_receiver_layout(
    receiver: &Receiver,
    request: &Request,
) -> Result<Atlas, String> {
    let mut geometry = receiver.clone();
    geometry.vertex_attributes.clear();
    Atlas::layout_for_request(geometry, request)
        .map_err(|error| format!("{}: {error}", receiver.id))
}

pub(super) fn finish_receiver_layout(atlas: Atlas) -> (Arc<Atlas>, usize) {
    let atlas = atlas.with_pixel_owners();
    let bytes = atlas.mesh.positions.len() * 88
        + atlas.mesh.indices.len() * 4
        + atlas.receiver.positions.len() * 8 * 3
        + atlas.metric_frame_bytes()
        + atlas.owner_bytes()
        + atlas.part_edges.capacity() * std::mem::size_of::<program::SharedPartEdge>()
        + atlas.named.bytes();
    (Arc::new(atlas), bytes)
}

pub(super) fn json(value: &impl serde::Serialize) -> Vec<u8> {
    serde_json::to_vec(value).expect("finite admitted authoring request")
}

/// What one material build produced.
pub(super) enum Built {
    Output(Output, Vec<program::MaterialLodSource>),
    Normal(ImageResource),
    /// Encoded rows of one share of the requested bakes (see [`super::share::Distribution`]).
    Share(Vec<u8>),
}

pub(super) enum Selection<'a> {
    Maps {
        partition_receivers: bool,
        repeat: bool,
    },
    Normal,
    Share(Share<'a>),
}

impl Session {
    pub(in crate::authoring) fn material(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
        partition_receivers: bool,
    ) -> Result<Output, Vec<Diagnostic>> {
        let inspection;
        let request =
            if request.inspection.as_deref() == Some(crate::authoring::surface_seams::INSPECTION) {
                inspection = Request {
                    entry: crate::authoring::surface_seams::INSPECTION_ENTRY.into(),
                    source: crate::authoring::surface_seams::INSPECTION_SOURCE.into(),
                    parameters: BTreeMap::new(),
                    seed: 0,
                    inspection: None,
                    layers: Vec::new(),
                    ..request.clone()
                };
                &inspection
            } else {
                request
            };
        let Built::Output(mut output, levels) = self.material_with(
            request,
            revision,
            assets,
            cancelled,
            Selection::Maps {
                partition_receivers,
                repeat: true,
            },
        )?
        else {
            unreachable!("no share was requested")
        };
        self.attach_material_lods(
            &mut output,
            request,
            &levels,
            revision,
            assets,
            cancelled,
            partition_receivers,
        )?;
        Ok(output)
    }

    /// Bake a receiver's ordinary encoded normal map using only its relief dependencies.
    pub(in crate::authoring) fn bake_normal_map(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ImageResource, Vec<Diagnostic>> {
        if request.receivers.len() > 1 || request.inspection.is_some() {
            return Err(vec![Diagnostic::message(
                &request.entry,
                "A normal map pass uses one receiver and the material's ordinary outputs.",
            )]);
        }
        self.begin_authoring(revision, &request.entry)?;
        let Built::Normal(image) =
            self.material_with(request, revision, assets, cancelled, Selection::Normal)?
        else {
            unreachable!("one normal map was requested")
        };
        Ok(image)
    }

    pub(super) fn material_with(
        &mut self,
        request: &Request,
        _revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
        selection: Selection<'_>,
    ) -> Result<Built, Vec<Diagnostic>> {
        // The guard, decoder and published shader must see the same bytes for each image.
        let snapshots = std::cell::RefCell::new(BTreeMap::<String, Arc<[u8]>>::new());
        let snapshot = |key: &str| {
            if let Some(bytes) = snapshots.borrow().get(key) {
                return Ok(bytes.clone());
            }
            let bytes = assets(key)?;
            snapshots.borrow_mut().insert(key.to_owned(), bytes.clone());
            Ok(bytes)
        };
        let assets = &snapshot;
        let checked = super::precomputed::resolve(request, assets)?;
        let request = checked.as_ref();
        let only_normal = matches!(selection, Selection::Normal);
        let partition_receivers = matches!(
            selection,
            Selection::Maps {
                partition_receivers: true,
                ..
            }
        );
        let repeat = matches!(selection, Selection::Maps { repeat: true, .. });
        let share = match selection {
            Selection::Share(share) => Some(share),
            _ => None,
        };
        let map_groups: &[Group] = if only_normal {
            &[Group::Normal]
        } else {
            &Group::MAPS
        };
        let mut bake_run = self.material_bake.clone();
        let program_timer = bake_run.time(|stats| &mut stats.program_seconds);
        let compiled = self.program(request)?;
        let levels = super::lods::effective_levels(request, &compiled.metadata().lods).to_vec();
        if !repeat || !super::lods::repeat_keeps_lod_layout(request, &levels) {
            let reason = if repeat { "lod layout" } else { "not requested" };
            self.material_bake.record(|stats| {
                *stats.repeat_declined.entry(reason).or_default() += request.receivers.len() as u64;
                *stats.repeat_declined_by_recipe.entry(format!("{reason}: {}", request.entry)).or_default() += request.receivers.len() as u64;
            });
        } else if let Some(output) = self.repeated_material(request, &compiled, assets, cancelled)?
        {
            return Ok(Built::Output(output, levels));
        }
        // A decal is baked on its own rectangle, in meters from its lower left corner, whatever
        // the request's domain and mapping: it is the same picture wherever it is placed.
        let decal;
        let request = match (compiled.metadata().kind, compiled.metadata().size) {
            (program::RecipeKind::Decal, Some(size)) => {
                if !request.receivers.is_empty() {
                    return Err(vec![Diagnostic::message(
                        &request.entry,
                        "A decal is baked on its own rectangle, without receivers; its owner places it.",
                    )]);
                }
                decal = Request {
                    domain: size,
                    mapping: Mapping::Object,
                    ..request.clone()
                };
                &decal
            }
            _ => request,
        };
        // A layered slot bakes a composite that reads its stack's planes; what the slot declares
        // about how it is drawn is its base's. Other sessions bake shares of the slot as written.
        let original = request;
        let layered = self.layered(request)?;
        let declared = compiled.metadata().clone();
        // A painted material's program travels beside its maps; it is never baked.
        let live_payload = match (layered.is_some(), request.inspection.is_some(), only_normal) {
            (false, false, false) => live_program(&compiled, request)
                .map_err(|message| vec![Diagnostic::message(&request.entry, message)])?,
            _ => None,
        };
        let authored = compiled.clone();
        let accelerated = if layered.is_none()
            && request.inspection.is_none()
            && request.profile != Profile::Preview
            && !only_normal
        {
            super::precomputed::accelerated(request, assets)
        } else {
            None
        };
        let (request, chain, compiled) = match &layered {
            Some((composite, chain, _)) => {
                let program = self.composite(composite, chain, &original.entry)?;
                (composite, Some(chain), program)
            }
            None => match &accelerated {
                Some(raster) => (raster, None, self.program(raster)?),
                None => (request, None, compiled),
            },
        };
        drop(program_timer);
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        let plan_fail = |error: crate::runtime::dependencies::GraphError| {
            vec![Diagnostic::message(&original.entry, error.to_string())]
        };
        let cache_fail = |error: crate::runtime::dependencies::StoreUnavailable| fail(error.into());
        let receivers = if request.receivers.is_empty() {
            vec![receiver::swatch(request.domain)]
        } else {
            request.receivers.clone()
        };
        let receiver_work = ReceiverWork::new(&receivers, partition_receivers)
            .map_err(|message| vec![Diagnostic::message(&original.entry, message)])?;
        let source_timer = bake_run.time(|stats| &mut stats.source_seconds);
        let (mut nodes, image_bytes) = source_nodes(&compiled, request, assets).map_err(&fail)?;
        let linked = match (chain.is_some(), request.inspection.is_some(), only_normal) {
            (false, false, false) => published_program(&authored, original, &image_bytes),
            _ => None,
        };
        let mut input_deps = vec![dependency("program", "program")];
        for name in image_bytes.keys() {
            input_deps.push(dependency(
                &format!("image/{name}"),
                format!("image/{name}"),
            ));
        }
        nodes.push(node(
            "inputs".into(),
            "material-inputs-v1",
            json(&(&request.parameters, request.seed, &request.edges)),
            input_deps,
        ));
        let inspecting = request.inspection.is_some();
        let dependency_table = compiled.dependency_table();
        let live_fields = live_field_names(&compiled, request.inspection.as_deref());
        let compact = request.profile != Profile::Preview;
        // Planes bound to the program's external inputs enter the graph by content: a map is
        // keyed by the planes of only the inputs its outputs read.
        let planes = self.bound_planes(&compiled, request, &receivers, assets, chain, None)?;
        // Images only the materials planes are baked from read.
        let mut source_images: BTreeMap<String, Arc<[u8]>> = BTreeMap::new();
        let plane_dependencies = |i: usize, read: Option<&program::Dependencies>| {
            planes[i]
                .iter()
                .filter(|(name, _)| read.is_none_or(|read| read.externals.contains(name)))
                .map(|(name, id)| dependency(&format!("plane/{name}"), id.clone()))
                .collect::<Vec<_>>()
        };
        let mut targets = vec![];
        if share.is_none() {
            if let Some(bindings) = linked
                .as_ref()
                .and_then(|(program, _)| program.images.as_ref())
            {
                // A linked paint can be the only consumer of a source image.
                targets.extend(bindings.keys().map(|name| format!("image/{name}")));
            }
        }
        for (i, receiver) in receivers.iter().enumerate() {
            nodes.push(layout_node(i, receiver, request));
            plane_nodes(
                &planes,
                i,
                assets,
                &mut nodes,
                &mut source_images,
                chain.is_some(),
            )
            .map_err(&fail)?;
        }
        drop(source_timer);
        // A layered stack's planes are made by the maps that read them, when those maps are
        // evaluated here (see `StackPlanes`): never for maps whose rows other sessions evaluated.
        // A map is keyed by the keys of the planes it reads, and depends on the decoded images of
        // the stack's materials, which it bakes them from.
        let (stack_keys, split_stack): (BTreeMap<String, ContentKey>, _) = if chain.is_some() {
            let ids: Vec<String> = planes
                .nodes
                .keys()
                .filter(|id| PlaneNode::layered(id))
                .cloned()
                .collect();
            let keyed = ReceiverPlans::new(nodes.clone(), ids.clone(), &receiver_work)
                .map_err(plan_fail)?;
            let keys = ids
                .into_iter()
                .map(|id| {
                    let key = keyed.key(&id).expect("planned plane");
                    (id, key)
                })
                .collect();
            (keys, keyed.plans().len() > 1)
        } else {
            (BTreeMap::new(), false)
        };
        let stack_materials: Vec<String> = planes
            .nodes
            .iter()
            .filter(|(id, _)| PlaneNode::layered(id))
            .filter_map(|(_, plane)| match &plane.bound {
                Bound::Material { material, .. } => Some(material.clone()),
                Bound::Asset(_) | Bound::Seams { .. } => None,
            })
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .collect();
        let stack_dependencies = |i: usize, read: Option<&program::Dependencies>| {
            let mut inputs = Vec::new();
            for (name, id) in &planes[i] {
                if read.is_none_or(|read| read.externals.contains(name)) {
                    inputs.extend(name.as_bytes());
                    inputs.push(0);
                    inputs.extend(stack_keys[id]);
                }
            }
            let dependencies: Vec<Dependency> = stack_materials
                .iter()
                .map(|material| {
                    dependency(
                        &format!("stack-assets/{material}"),
                        format!("assets:{material}"),
                    )
                })
                .collect();
            (inputs, dependencies)
        };
        // A producer still receives the checked program and all validated images. Its reusable
        // map depends only on the output expressions, live bindings and images it actually reads.
        let expressions = compiled.expression_keys();
        let inputs = Inputs {
            parameters: request.parameters.clone(),
            seed: request.seed,
            edges: request.edges.clone(),
            ..Inputs::default()
        };
        let mut group_inputs = BTreeMap::new();
        let mut projections = BTreeMap::new();
        for &group in map_groups {
            let reads = group_dependencies(&dependency_table, group, &live_fields);
            let outputs: Vec<_> = group_outputs(group)
                .iter()
                .map(|name| (*name, expressions.outputs.get(*name)))
                .collect();
            let mut bindings = Vec::new();
            if group == Group::Live {
                for op in &compiled.metadata().live {
                    let args: Vec<_> = op
                        .inputs
                        .iter()
                        .map(|(name, field)| (name, field, &expressions.fields[field]))
                        .collect();
                    bindings.push((&op.id, op.version, &op.stage, &op.requires, args));
                }
            }
            let images: Vec<_> = reads
                .images
                .iter()
                .map(|name| {
                    (
                        name,
                        crate::runtime::dependencies::producer_key(
                            SOURCE_IMAGE,
                            &image_digest(&image_bytes[name]),
                        ),
                    )
                })
                .collect();
            let mut recipe_inputs = json(&(outputs, bindings));
            if group == Group::Normal
                && let Some(scale) = compiled.metadata().normal_map_scale
            {
                recipe_inputs.extend(scale.to_le_bytes());
            }
            let recipe: ContentKey =
                crate::runtime::dependencies::producer_key(MATERIAL_LANGUAGE, &recipe_inputs);
            let assets: ContentKey =
                crate::runtime::dependencies::producer_key(MATERIAL_ASSETS, &json(&images));
            projections.insert(group.name(), (recipe, assets));
            let mut identity = group.name().as_bytes().to_vec();
            identity.push(u8::from(compact));
            identity.extend(
                compiled
                    .input_fingerprint(&inputs, &reads)
                    .unwrap_or_else(|error| error.to_string().into_bytes()),
            );
            group_inputs.insert(group.name(), (reads, identity));
        }
        for i in 0..receivers.len() {
            let layout = format!("layout/{i}");
            let bake = format!("bake/{i}");
            let mut bake_dependencies = vec![
                dependency("mapping", layout.clone()),
                dependency("program", "program"),
                dependency("inputs", "inputs"),
            ];
            bake_dependencies.extend(plane_dependencies(i, None));
            nodes.push(node(
                bake.clone(),
                "material-receiver-v5",
                // Production bakes compress their PNG maps harder: same pixels, different bytes.
                json(&(&request.inspection, request.profile != Profile::Preview)),
                bake_dependencies,
            ));
            targets.push(layout.clone());
            if inspecting {
                // A preview evaluates every output into one map: keyed by the whole request.
                targets.push(bake);
                continue;
            }
            // Each map is keyed by the inputs of only the outputs it is baked from.
            for &group in map_groups {
                let (dependencies, identity) = &group_inputs[group.name()];
                let mut inputs_identity = identity.clone();
                let id = format!("bake/{i}/{}", group.name());
                let mut group_inputs = vec![
                    dependency("mapping", layout.clone()),
                    dependency("program", "program"),
                    dependency("assets", "assets"),
                ];
                if chain.is_some() {
                    let (planes_read, stack) = stack_dependencies(i, Some(dependencies));
                    inputs_identity.push(0);
                    inputs_identity.extend(planes_read);
                    group_inputs.extend(stack);
                } else {
                    group_inputs.extend(plane_dependencies(i, Some(dependencies)));
                }
                nodes.push(node(
                    id.clone(),
                    "material-group-v3",
                    inputs_identity,
                    group_inputs,
                ));
                targets.push(id);
            }
        }
        let plane_ids = |i: usize| planes[i].iter().map(|(_, id)| id.clone());
        let dependencies_only = share.is_some().then(|| {
            // A share needs the program, inputs, layouts and bound planes, but never bakes or
            // caches a receiver.
            let nodes: Vec<Node> = nodes
                .iter()
                .filter(|node| !node.id.starts_with("bake/"))
                .cloned()
                .collect();
            // A layered share bakes the planes its rows read itself, from the decoded images of
            // the stack's materials.
            let layered = chain.is_some();
            let targets = (0..receivers.len())
                .flat_map(|i| {
                    std::iter::once(format!("layout/{i}"))
                        .chain(plane_ids(i).filter(move |_| !layered))
                })
                .chain(["program".to_owned(), "inputs".to_owned()])
                .chain(
                    stack_materials
                        .iter()
                        .map(|material| format!("assets:{material}")),
                )
                .collect();
            Plan::new(nodes, targets)
        });
        let projection = |node: &Node, input: &Dependency| {
            if node.implementation != "material-group-v3" {
                return None;
            }
            let (_, group) = node.id.rsplit_once('/')?;
            let (program, images) = projections.get(group)?;
            match input.role.as_str() {
                "program" => Some(*program),
                "assets" => Some(*images),
                _ => None,
            }
        };
        let mut plan = ReceiverPlans::projected(nodes, targets, &receiver_work, &projection)
            .map_err(plan_fail)?;
        let cpu_keys = if compact
            && !inspecting
            && !only_normal
            && share.is_none()
            && !self.distribution.get_mut().enabled()
        {
            bake_run
                .select_gpu()
                .map(|fingerprint| plan.scope_gpu_maps(&fingerprint))
        } else {
            None
        }
        .unwrap_or_default();
        let bake_keys: Vec<ContentKey> = (0..receivers.len())
            .map(|i| plan.key(&format!("bake/{i}")).expect("planned bake"))
            .collect();
        // The maps no retained artifact holds are the ones this build bakes. A build after a small
        // edit holds every map the edit cannot reach.
        let mut disk_groups = BTreeMap::new();
        let use_disk = bake_run.can_reuse() && share.is_none() && !inspecting;
        let dirty: Vec<Groups> = (0..receivers.len())
            .map(|i| {
                if inspecting {
                    return Ok(if self.runtime.holds(&bake_keys[i])? {
                        Groups::NONE
                    } else {
                        Groups::of(Group::Inspection)
                    });
                }
                map_groups
                    .iter()
                    .copied()
                    .try_fold(Groups::NONE, |dirty, group| {
                        let key = plan
                            .key(&format!("bake/{i}/{}", group.name()))
                            .expect("planned map");
                        if self.runtime.holds(&key)? {
                            bake_run.record(super::artifacts::MaterialBakeStats::reuse_memory);
                            return Ok(dirty);
                        }
                        let cpu = cpu_keys.get(&key);
                        if let Some(original) = cpu
                            && let Some(held) = self.runtime.cached(original)?
                        {
                            let Artifact::Material(map) = held.as_ref() else {
                                unreachable!("cached material group")
                            };
                            disk_groups.insert(key, Some(map.clone()));
                            bake_run.record(super::artifacts::MaterialBakeStats::reuse_memory);
                            return Ok(dirty);
                        }
                        let reused = use_disk
                            && !cancelled()
                            && disk_groups
                                .entry(key)
                                .or_insert_with(|| bake_run.load(&key, cpu, group).map(Arc::new))
                                .is_some();
                        Ok(if reused { dirty } else { dirty.with(group) })
                    })
            })
            .collect::<Result<_, _>>()
            .map_err(cache_fail)?;
        // A bake that reads planes baked from another material of the request stays here: a
        // session that bakes a share would have to bake those planes over again, or be sent them.
        // A layered slot's share is the whole stack over its rows (the planes of a texel read
        // only the planes beneath at that texel), which the session baking it makes itself.
        // A partitioned publication stays in this session: share workers admit an ordinary plan.
        let distribution = self.distribution.get_mut();
        if !only_normal
            && share.is_none()
            && distribution.enabled()
            && !split_stack
            && plan.plans().len() == 1
            && (planes.sources.is_empty() || chain.is_some())
        {
            let (keys, groups): (Vec<String>, Vec<u8>) = (0..receivers.len())
                .filter(|&i| {
                    !dirty[i].is_empty() && !distribution.has_rows(&bake_keys[i], dirty[i])
                })
                .map(|i| (format_key(&bake_keys[i]), dirty[i].rows().0))
                .unzip();
            // Small bakes finish sooner here than a round trip through other workers.
            let texels = request.resolution * request.resolution * receivers.len();
            if !keys.is_empty() && texels >= DISTRIBUTE_TEXELS {
                // A bake reported again (the host built before taking it) is listed once.
                // Every asset plane the build reads: the entry's, and those a stack's layers read.
                let plane_assets: std::collections::BTreeSet<String> = planes
                    .nodes
                    .values()
                    .filter_map(|plane| {
                        let Bound::Asset(_) = plane.bound else {
                            return None;
                        };
                        let named = request.planes.get(&receivers[plane.index].id)?;
                        match named.get(&plane.name)? {
                            PlaneSource::Asset(asset) => Some(asset.clone()),
                            PlaneSource::Material { .. } => None,
                        }
                    })
                    .collect();
                let images: std::collections::BTreeSet<String> = image_bytes
                    .keys()
                    .chain(source_images.keys().filter(|_| chain.is_some()))
                    .cloned()
                    .collect();
                distribution.enqueue(PendingBake {
                    request: if chain.is_some() {
                        original.clone()
                    } else {
                        request.clone()
                    },
                    keys,
                    images: images.into_iter().collect(),
                    groups,
                    planes: plane_assets.into_iter().collect(),
                    generation: distribution.generation(),
                });
                return Err(vec![Diagnostic {
                    code: "BAKE_PENDING".into(),
                    ..Diagnostic::message(&request.entry, "Material bake is being distributed.")
                }]);
            }
        }
        // Rows provided for these bakes are used once; a later build with other inputs has other keys.
        let mut provided: BTreeMap<usize, (Groups, Vec<Row>)> = BTreeMap::new();
        if !only_normal && share.is_none() {
            for (i, key) in bake_keys.iter().enumerate() {
                if let Some(rows) = distribution.take_rows(key, dirty[i]) {
                    provided.insert(i, rows);
                }
            }
        }
        // Fields that an earlier bake kept for the samples of these receivers, and the expensive
        // fields this bake keeps for the next one. Planes are keyed by the inputs the field reads,
        // so separate material recipes and parameter edits can reuse the same expensive field.
        let mut field_plans: Vec<FieldPlan> = Vec::new();
        let mut rasters = Rasters::new();
        if share.is_none() && !inspecting {
            let field_names: Vec<&str> = compiled
                .metadata()
                .fields
                .iter()
                .map(|field| field.name.as_str())
                .collect();
            let steps = compiled.field_steps();
            let mut field_inputs = BTreeMap::new();
            let image_key = |name: &str| {
                plan.key(&format!("image/{name}"))
                    .expect("planned field image")
            };
            for (i, wanted) in dirty.iter().enumerate() {
                if wanted.is_empty() {
                    field_plans.push(FieldPlan::default());
                    continue;
                }
                let mut candidates = std::collections::BTreeSet::new();
                for group in wanted.iter() {
                    let dependencies = group_dependencies(&dependency_table, group, &live_fields);
                    candidates.extend(dependencies.fields.iter().copied());
                    if group == Group::Live {
                        candidates.extend(
                            live_fields
                                .iter()
                                .filter_map(|name| field_names.iter().position(|n| n == name)),
                        );
                    }
                }
                candidates.retain(|field| steps.get(*field).is_some_and(|s| *s >= MIN_FIELD_STEPS));
                let layout_key = plan.key(&format!("layout/{i}")).expect("planned layout");
                let plane_keys: Vec<(String, ContentKey)> = planes[i]
                    .iter()
                    .map(|(name, id)| (name.clone(), plan.key(id).expect("planned plane")))
                    .collect();
                let mut chosen = FieldPlan::default();
                let mut missing = Vec::new();
                for field in candidates {
                    let reads = &dependency_table.fields[field_names[field]];
                    let input_key = *field_inputs.entry(field).or_insert_with(|| {
                        field_input_key(&compiled, reads, &inputs, image_key, field)
                    });
                    let key = field_plane_key(&input_key, &layout_key, reads, &plane_keys);
                    match self
                        .runtime
                        .lookup(FIELD_PLANES, &key)
                        .map_err(cache_fail)?
                    {
                        Some(found) => {
                            if let Artifact::Material(baked) = found.as_ref() {
                                if let BakedReceiver::Plane(plane) = baked.as_ref() {
                                    chosen.injected.push(baked.clone());
                                    if plane.incomplete() {
                                        chosen.completing.push((key, baked.clone()));
                                    }
                                }
                            }
                        }
                        None => missing.push((steps[field], field, key)),
                    }
                }
                // The costliest fields first; the bake takes as many as the run's budget allows
                // once it knows the atlas the planes cover.
                missing.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
                for (_, field, key) in missing {
                    let components = match compiled.metadata().fields[field].kind {
                        program::Type::Scalar => 1,
                        program::Type::Vec2 => 2,
                        program::Type::Vec3 => 3,
                        _ => 0,
                    };
                    chosen.capture.push((field, components, key));
                    // A field that reads only the surface position and footprint has the same
                    // value wherever a sample has the same bits of both: its raster is keyed
                    // like its plane, but by no layout.
                    let reads = &dependency_table.fields[field_names[field]];
                    if reads.intrinsic() && components > 0 {
                        let mut digest = Sha256::new();
                        digest.update(b"material-intrinsic-v1");
                        digest.update(field_inputs[&field]);
                        let raster: ContentKey = digest.finalize().into();
                        chosen.intrinsic.insert(field, raster);
                        if !rasters.contains_key(&raster) {
                            let kept = self
                                .runtime
                                .lookup(INTRINSIC_RASTERS, &raster)
                                .map_err(cache_fail)?;
                            let kept = kept.and_then(|found| match found.as_ref() {
                                Artifact::Material(baked) => match baked.as_ref() {
                                    BakedReceiver::Intrinsic(raster) => Some(raster.clone()),
                                    _ => None,
                                },
                                _ => None,
                            });
                            // Several receivers of one build are several layouts already.
                            let working = WorkingRaster {
                                shared: kept.is_some() || receivers.len() > 1,
                                raster: kept.unwrap_or_default(),
                                changed: false,
                            };
                            rasters.insert(raster, working);
                        }
                    }
                }
                field_plans.push(chosen);
            }
        }
        // What every receiver of this run may still add to the plane partition.
        let mut capture_budget = FIELD_CAPTURE_BYTES;
        let mut captured_planes: Vec<(ContentKey, program::FieldPlane, bool)> = Vec::new();
        let run_plan = match &dependencies_only {
            Some(plan) => std::slice::from_ref(plan.as_ref().map_err(|e| fail(e.to_string()))?),
            None => plan.plans(),
        };
        let mut evaluation_error = None;
        // Maps baked alongside the one a producer was asked for, until their own producers run.
        let mut baked_groups: BTreeMap<(usize, Group), Arc<BakedReceiver>> = BTreeMap::new();
        let mut produced_groups = BTreeMap::new();
        // The maps of each receiver still to bake: a producer takes the ones it bakes off the
        // list, so no later producer bakes them again.
        let mut dirty = dirty;
        // Planes baked alongside the one a producer was asked for, and the planes no retained
        // artifact holds.
        let mut baked_planes: BTreeMap<String, Arc<BakedReceiver>> = BTreeMap::new();
        // A layered stack's planes: those an earlier build kept apart from the graph's store,
        // by id, then those this build bakes. A share keeps the planes of its rows under keys
        // of its own. A production build keeps none beyond the receiver that reads them.
        let keep_stack = request.profile == Profile::Preview;
        let stack_key = |id: &str| -> ContentKey {
            let key = stack_keys[id];
            match &share {
                None => key,
                Some(share) => {
                    let mut digest = Sha256::new();
                    digest.update(b"material-layer-share-v1");
                    digest.update(key);
                    digest.update((share.index as u64).to_le_bytes());
                    digest.update((share.count as u64).to_le_bytes());
                    digest.finalize().into()
                }
            }
        };
        let mut stack = StackPlanes {
            keep: keep_stack,
            ..StackPlanes::default()
        };
        for (id, plane) in &planes.nodes {
            let (true, Bound::Material { material, value }) =
                (PlaneNode::layered(id), &plane.bound)
            else {
                continue;
            };
            if let Some(found) = self
                .runtime
                .lookup(LAYER_PLANES, &stack_key(id))
                .map_err(cache_fail)?
            {
                if let Artifact::Material(baked) = found.as_ref() {
                    stack.made.insert(id.clone(), baked.clone());
                    continue;
                }
            }
            let source = &planes.sources[material];
            let Some((None, _, reads)) = source_value(&source.program, &source.table, value) else {
                continue;
            };
            if !reads.intrinsic() || !reads.externals.is_empty() {
                continue;
            }
            // Keyed by the material, its images and what the output reads of its parameters
            // and seed: by no layout, no feature and nothing beneath it.
            let mut digest = Sha256::new();
            digest.update(b"material-intrinsic-output-v1");
            for part in [
                plan.key(&format!("program:{material}")),
                plan.key(&format!("assets:{material}")),
            ] {
                digest.update(part.expect("planned source"));
            }
            digest.update((value.len() as u64).to_le_bytes());
            digest.update(value.as_bytes());
            let admission = source
                .program
                .input_fingerprint(
                    &Inputs {
                        parameters: source.request.parameters.clone(),
                        seed: source.request.seed,
                        edges: source.request.edges.clone(),
                        ..Inputs::default()
                    },
                    reads,
                )
                .map(|fingerprint| {
                    digest.update(fingerprint);
                    ContentKey::from(digest.finalize())
                });
            stack.raster_of.insert(id.clone(), admission.clone());
            let Ok(raster) = admission else {
                continue;
            };
            if !stack.rasters.contains_key(&raster) {
                let kept = self
                    .runtime
                    .lookup(INTRINSIC_OUTPUTS, &raster)
                    .map_err(cache_fail)?;
                let kept = kept.and_then(|found| match found.as_ref() {
                    Artifact::Material(baked) => match baked.as_ref() {
                        BakedReceiver::Intrinsic(raster) => Some(raster.clone()),
                        _ => None,
                    },
                    _ => None,
                });
                let raster_value = kept.unwrap_or(IntrinsicRaster {
                    cap: INTRINSIC_OUTPUT_BYTES,
                    ..Default::default()
                });
                stack.rasters.insert(
                    raster,
                    WorkingRaster {
                        raster: raster_value,
                        shared: true,
                        changed: false,
                    },
                );
            }
        }
        // The planes of other materials of the request (not of a stack) no retained artifact holds.
        let mut plane_dirty = std::collections::BTreeSet::new();
        for id in planes.nodes.keys() {
            let key = plan.key(id).expect("planned plane");
            if !PlaneNode::layered(id) && !self.runtime.holds(&key).map_err(cache_fail)? {
                plane_dirty.insert(id.clone());
            }
        }
        let stack_context = StackContext {
            planes: &planes,
            compiled: &compiled,
            request,
            receivers: &receivers,
            threads: request.profile.threads(),
        };
        let mut receiver_batch = (stack_context.threads > 1
            && chain.is_none()
            && planes.nodes.is_empty()
            && provided.is_empty()
            && share.is_none()
            && !inspecting
            && !only_normal
            && dirty
                .iter()
                .filter(|&&groups| groups == Groups::MAPS)
                .take(2)
                .count()
                == 2)
            .then(|| {
                ReceiverBatch::new(
                    &self.runtime,
                    request,
                    &receivers,
                    stack_context.threads,
                    live_fields.len(),
                    BatchOrder::new(run_plan, &bake_keys, &dirty),
                )
            });
        let mips = self.mips.clone();
        let complete = self
            .runtime
            .run_plans(
                self.build_epoch(),
                run_plan,
                cancelled,
                |node, dependencies, stopped| match node.id.as_str() {
                    "program" => Ok((
                        Artifact::Program(compiled.clone()),
                        compiled.retained_bytes(),
                    )),
                    id if id.starts_with("image/") => {
                        let _timer = bake_run.time(|stats| &mut stats.decode_seconds);
                        let name = &id["image/".len()..];
                        decoded_image(
                            image_bytes
                                .get(name)
                                .unwrap_or_else(|| &source_images[name]),
                        )
                        .map_err(|message| format!("{name}: {message}"))
                    }
                    id if id.starts_with("program:") => {
                        let program = &planes.sources[&id["program:".len()..]].program;
                        Ok((Artifact::Program(program.clone()), program.retained_bytes()))
                    }
                    id if id.starts_with("assets:") => source_assets(dependencies, &mips),
                    "inputs" => {
                        let mut images = BTreeMap::new();
                        let mut count = 0usize;
                        for name in image_bytes.keys() {
                            let Artifact::Image(image) =
                                dependencies[&format!("image/{name}")].as_ref()
                            else {
                                unreachable!()
                            };
                            count += image.rgba.len();
                            if count > 64 * 1024 * 1024 {
                                return Err(
                                    "Decoded material images exceed the authoring allowance."
                                        .into(),
                                );
                            }
                            images.insert(name.clone(), image.clone());
                        }
                        Ok((
                            Artifact::Inputs(Arc::new(Inputs {
                                parameters: request.parameters.clone(),
                                seed: request.seed,
                                images,
                                edges: request.edges.clone(),
                                features: Vec::new(),
                                // One cache for the session: variants of a material filter
                                // their shared images once.
                                mips: mips.clone(),
                                render: None,
                            })),
                            // The images are shared artifacts, counted where they are decoded.
                            json(&request.parameters).len() + 1024,
                        ))
                    }
                    id if id.starts_with("layout/") => {
                        let index = id[7..].parse::<usize>().unwrap();
                        if let Some(layout) = receiver_batch
                            .as_mut()
                            .and_then(|batch| batch.layout(index, &bake_run))
                        {
                            return layout;
                        }
                        let _timer = bake_run.time(|stats| &mut stats.layout_seconds);
                        receiver_layout(&receivers[index], request)
                    }
                    "assets" => decoded_assets(&image_bytes, dependencies, &mips),
                    id if id.starts_with("plane/") => {
                        let plane = &planes.nodes[id];
                        let index = plane.index;
                        let Artifact::Receiver(atlas) = dependencies["mapping"].as_ref() else {
                            unreachable!()
                        };
                        let (material, value) = match &plane.bound {
                            Bound::Seams { channel, overlays } => {
                                return super::seam_plane_artifact(
                                    *channel,
                                    overlays,
                                    &plane.name,
                                    atlas,
                                    None,
                                    cancelled,
                                );
                            }
                            Bound::Asset(bytes) => {
                                let components = plane_components(&compiled, &planes, &plane.name);
                                return decoded_plane(components, &plane.name, bytes, atlas);
                            }
                            Bound::Material { material, value } => (material, value),
                        };
                        if let Some(done) = baked_planes.remove(id) {
                            let bytes = done.bytes();
                            return Ok((Artifact::Material(done), bytes));
                        }
                        // A plane of another material of the request (a stack's planes are made
                        // by the maps that read them, see `StackPlanes`). One pass bakes every
                        // plane of this material the build still needs for the receiver whose
                        // inputs this node holds, so what the values share is evaluated once.
                        let held: Vec<&String> = plane.reads.iter().map(|(_, id)| id).collect();
                        let mut wanted: Vec<(&str, &str, &str)> = vec![(id, &plane.name, value)];
                        for (other_id, other) in &planes.nodes {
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
                                && plane_dirty.contains(other_id)
                                && other.reads.iter().all(|(_, read)| held.contains(&read))
                            {
                                wanted.push((other_id, &other.name, value));
                            }
                        }
                        let Artifact::Inputs(decoded) = dependencies["source-assets"].as_ref()
                        else {
                            unreachable!()
                        };
                        let source = &planes.sources[material];
                        let pairs: Vec<(&str, &str)> = wanted
                            .iter()
                            .map(|(_, name, value)| (*name, *value))
                            .collect();
                        let outputs_only = pairs.iter().all(|(_, value)| {
                            matches!(
                                source_value(&source.program, &source.table, value),
                                Some((None, _, _))
                            )
                        });
                        let _timer = bake_run.evaluation(&request.entry);
                        let baked = if outputs_only {
                            let inputs = Inputs {
                                parameters: source.request.parameters.clone(),
                                seed: source.request.seed,
                                images: decoded.images.clone(),
                                edges: source.request.edges.clone(),
                                features: Vec::new(),
                                mips: decoded.mips.clone(),
                                render: None,
                            };
                            bake_output_planes(
                                &source.program,
                                &source.table,
                                &inputs,
                                atlas,
                                &atlas.named,
                                &pairs,
                                &external_planes(dependencies),
                                request.profile.threads(),
                                &mut [],
                                None,
                                None,
                                stopped,
                            )
                        } else {
                            bake_source_planes(source, decoded, atlas, &pairs, None, stopped)
                        }
                        .map_err(|error| {
                            let message = error.message.clone();
                            evaluation_error = Some(error);
                            message
                        })?;
                        let mut requested = None;
                        for ((made, name, _), plane) in wanted.iter().zip(baked) {
                            plane_dirty.remove(*made);
                            let plane = baked_plane(&compiled, name, plane)?;
                            if *made == id {
                                requested = Some(plane);
                            } else {
                                baked_planes.insert((*made).to_owned(), plane);
                            }
                        }
                        let plane = requested.expect("the requested plane was baked");
                        let bytes = plane.bytes();
                        Ok((Artifact::Material(plane), bytes))
                    }
                    id if id.starts_with("bake/") => {
                        let Artifact::Program(program) = dependencies["program"].as_ref() else {
                            unreachable!()
                        };
                        let Artifact::Receiver(atlas) = dependencies["mapping"].as_ref() else {
                            unreachable!()
                        };
                        let rest = &id["bake/".len()..];
                        let (index, group) = match rest.split_once('/') {
                            Some((index, name)) => (
                                index.parse::<usize>().unwrap(),
                                Group::MAPS.into_iter().find(|g| g.name() == name).unwrap(),
                            ),
                            None => (rest.parse::<usize>().unwrap(), Group::Inspection),
                        };
                        let key = plan.key(id).expect("planned map");
                        if let Some(Some(done)) = disk_groups.get(&key) {
                            return Ok((Artifact::Material(done.clone()), done.bytes()));
                        }
                        if use_disk {
                            produced_groups.insert(key, id.to_owned());
                        }
                        if let Some(done) = baked_groups.remove(&(index, group)) {
                            let bytes = done.bytes();
                            return Ok((Artifact::Material(done), bytes));
                        }
                        // Evaluate every map this build needs of the receiver in one pass, so
                        // outputs the maps share are computed once. A producer holds the planes
                        // of the external inputs its own map reads, so maps that read others
                        // are left to their own producers.
                        let wanted = dirty[index].with(group);
                        let rows = provided.remove(&index);
                        let layered = chain.is_some();
                        // A stack's planes are made here for the maps evaluated here: all the
                        // maps this build needs of the receiver, unless other sessions evaluated
                        // their rows.
                        let mut stacked: Vec<Arc<BakedReceiver>> = Vec::new();
                        if layered
                            && !rows.as_ref().is_some_and(|(have, rows)| {
                                provided_fits(atlas, wanted, live_fields.len(), *have, rows)
                            })
                        {
                            let read = wanted.iter().fold(
                                program::Dependencies::default(),
                                |read, group| {
                                    read.union(&group_dependencies(
                                        &dependency_table,
                                        group,
                                        &live_fields,
                                    ))
                                },
                            );
                            let ids: Vec<String> = planes[index]
                                .iter()
                                .filter(|(name, _)| read.externals.contains(name))
                                .map(|(_, id)| id.clone())
                                .collect();
                            let sources = stack_sources(dependencies, "stack-assets/");
                            let _timer = bake_run.evaluation(&request.entry);
                            stack_context
                                .make(&mut stack, index, atlas, &sources, &ids, None, stopped)
                                .map_err(|error| {
                                    let message = error.message.clone();
                                    evaluation_error = Some(error);
                                    message
                                })?;
                            stacked = ids.iter().map(|id| stack.made[id].clone()).collect();
                        }
                        let externals: Vec<&program::Plane> = if layered {
                            stacked
                                .iter()
                                .filter_map(|baked| match baked.as_ref() {
                                    BakedReceiver::Plane(plane) => Some(plane),
                                    _ => None,
                                })
                                .collect()
                        } else {
                            external_planes(dependencies)
                        };
                        // Rows evaluated elsewhere were evaluated with every plane.
                        let whole = planes[index].is_empty() || layered;
                        let evaluable = dirty[index]
                            .iter()
                            .filter(|other| {
                                whole || {
                                    let read = |group: Group| {
                                        let read = group_dependencies(
                                            &dependency_table,
                                            group,
                                            &live_fields,
                                        );
                                        planes[index]
                                            .iter()
                                            .map(|(name, _)| name.as_str())
                                            .filter(|name| read.externals.contains(*name))
                                            .collect::<Vec<_>>()
                                    };
                                    let held = read(group);
                                    read(*other).iter().all(|name| held.contains(name))
                                }
                            })
                            .fold(Groups::NONE, Groups::with)
                            .with(group);
                        let inputs = if inspecting {
                            let Artifact::Inputs(inputs) = dependencies["inputs"].as_ref() else {
                                unreachable!()
                            };
                            inputs.clone()
                        } else {
                            let Artifact::Inputs(assets) = dependencies["assets"].as_ref() else {
                                unreachable!()
                            };
                            Arc::new(Inputs {
                                parameters: request.parameters.clone(),
                                seed: request.seed,
                                images: assets.images.clone(),
                                edges: request.edges.clone(),
                                features: Vec::new(),
                                mips: assets.mips.clone(),
                                render: None,
                            })
                        };
                        let batched = receiver_batch.as_mut().and_then(|batch| {
                            batch.bake(
                                index,
                                atlas,
                                program,
                                &inputs,
                                &field_plans,
                                &mut capture_budget,
                                compact,
                                &bake_run,
                                stopped,
                            )
                        });
                        let result = match batched {
                            Some(maps) => maps,
                            None => bake_groups(
                                program,
                                &inputs,
                                atlas,
                                request.inspection.as_deref(),
                                stack_context.threads,
                                compact,
                                [wanted, evaluable],
                                rows,
                                field_plans.get(index),
                                &externals,
                                &mut capture_budget,
                                &mut rasters,
                                &bake_run,
                                stopped,
                            ),
                        };
                        match result {
                            Ok((results, planes)) => {
                                captured_planes.extend(planes);
                                // Every map of the receiver this build needs is baked: a build
                                // that keeps no plane lets the receiver's go.
                                drop(externals);
                                drop(stacked);
                                if layered && !keep_stack {
                                    stack.release(&stack_context, index);
                                }
                                let mut requested = None;
                                for (made, value) in results {
                                    dirty[index] = dirty[index].without(made);
                                    let value = Arc::new(value);
                                    if made == group {
                                        requested = Some(value);
                                    } else {
                                        baked_groups.insert((index, made), value);
                                    }
                                }
                                let value = requested.expect("the requested map was baked");
                                let bytes = value.bytes();
                                Ok((Artifact::Material(value), bytes))
                            }
                            Err(error) => {
                                let message = error.message.clone();
                                evaluation_error = Some(error);
                                Err(message)
                            }
                        }
                    }
                    _ => Ok((Artifact::Source, node.inputs.len())),
                },
            )
            .map_err(|e| {
                evaluation_error
                    .clone()
                    .map(|e| vec![e])
                    .unwrap_or_else(|| fail(e))
            })?;
        for (key, id) in produced_groups {
            if cancelled() {
                break;
            }
            let Artifact::Material(value) = complete[&id].as_ref() else {
                unreachable!("a completed material map")
            };
            let gpu_map = value.images().iter().any(|image| image.gpu_produced);
            let producer_key = if gpu_map {
                debug_assert!(cpu_keys.contains_key(&key));
                &key
            } else {
                cpu_keys.get(&key).unwrap_or(&key)
            };
            bake_run.store(producer_key, value);
        }
        // Only a finished build keeps what it computed: a failed or cancelled one never reaches here.
        // A plane that holds nothing (its rows were evaluated one sample at a time, or nothing read
        // the field) is not kept, so a later bake tries again; a completed copy replaces its plane
        // only when it gained texels.
        for (key, plane, completes) in captured_planes {
            if plane.stored() == 0 || (completes && plane.added() == 0) {
                continue;
            }
            let bytes = plane.bytes();
            self.runtime
                .retain(
                    FIELD_PLANES,
                    key,
                    Artifact::Material(Arc::new(BakedReceiver::Plane(plane))),
                    bytes,
                    completes,
                )
                .map_err(cache_fail)?;
        }
        for (
            key,
            WorkingRaster {
                raster, changed, ..
            },
        ) in rasters
        {
            if changed {
                let bytes = raster.bytes();
                self.runtime
                    .retain(
                        INTRINSIC_RASTERS,
                        key,
                        Artifact::Material(Arc::new(BakedReceiver::Intrinsic(raster))),
                        bytes,
                        true,
                    )
                    .map_err(cache_fail)?;
            }
        }
        if let Some(share) = &share {
            let Artifact::Program(program) = complete["program"].as_ref() else {
                unreachable!()
            };
            let Artifact::Inputs(inputs) = complete["inputs"].as_ref() else {
                unreachable!()
            };
            let sources = stack_sources(&complete, "assets:");
            let mut bytes = Vec::new();
            for (i, key) in bake_keys.iter().enumerate() {
                let Some(position) = share.keys.iter().position(|wanted| wanted == key) else {
                    continue;
                };
                let Artifact::Receiver(atlas) = complete[&format!("layout/{i}")].as_ref() else {
                    unreachable!()
                };
                let groups = share.groups[position];
                // A layered share makes the stack's planes over its rows and the rows beside
                // them (a relief reads the heights of the rows next to its own), from the
                // planes beneath at the same texels.
                let mut stacked: Vec<Arc<BakedReceiver>> = Vec::new();
                if chain.is_some() {
                    let read =
                        groups
                            .iter()
                            .fold(program::Dependencies::default(), |read, group| {
                                read.union(&group_dependencies(
                                    &dependency_table,
                                    group,
                                    &live_fields,
                                ))
                            });
                    let ids: Vec<String> = planes[i]
                        .iter()
                        .filter(|(name, _)| read.externals.contains(name))
                        .map(|(_, id)| id.clone())
                        .collect();
                    let only = share_rows(atlas, share.index, share.count);
                    stack_context
                        .make(&mut stack, i, atlas, &sources, &ids, Some(&only), cancelled)
                        .map_err(|error| vec![error])?;
                    stacked = ids.iter().map(|id| stack.made[id].clone()).collect();
                }
                let externals: Vec<&program::Plane> = if chain.is_some() {
                    stacked
                        .iter()
                        .filter_map(|baked| match baked.as_ref() {
                            BakedReceiver::Plane(plane) => Some(plane),
                            _ => None,
                        })
                        .collect()
                } else {
                    plane_ids(i)
                        .filter_map(|id| match complete[&id].as_ref() {
                            Artifact::Material(baked) => match baked.as_ref() {
                                BakedReceiver::Plane(plane) => Some(plane),
                                _ => None,
                            },
                            _ => None,
                        })
                        .collect()
                };
                let (total, rows) = bake_rows(
                    program,
                    inputs,
                    atlas,
                    request.inspection.as_deref(),
                    (share.index, share.count),
                    groups,
                    &externals,
                    cancelled,
                )
                .map_err(|error| vec![error])?;
                write_share(
                    &mut bytes,
                    &bake_share_key(share.generation, key),
                    groups,
                    total,
                    &rows,
                );
                // The receiver's planes are kept (within the partition's bounds) or let go now,
                // so a share of many receivers holds one receiver's planes at a time.
                if chain.is_some() {
                    drop(externals);
                    drop(stacked);
                    if keep_stack {
                        self.keep_planes(std::mem::take(&mut stack.baked), &stack_key)
                            .map_err(&fail)?;
                    }
                    stack.release(&stack_context, i);
                }
            }
            self.keep_stack(stack, &stack_key, keep_stack)
                .map_err(&fail)?;
            return Ok(Built::Share(bytes));
        }
        self.keep_stack(stack, &stack_key, keep_stack)
            .map_err(&fail)?;
        if only_normal {
            let Artifact::Material(baked) = complete["bake/0/normal"].as_ref() else {
                unreachable!("planned normal map")
            };
            let BakedReceiver::Normal(image) = baked.as_ref() else {
                unreachable!("planned normal map")
            };
            return Ok(Built::Normal(image.resource.clone()));
        }
        let mut model = Model {
            id: "studio/material".into(),
            name: "Material preview".into(),
            ..Default::default()
        };
        if let Some((_, images)) = &linked {
            model.images.extend(images.clone());
        }
        let mut layouts = Vec::with_capacity(receivers.len());
        let mut dropped = Vec::with_capacity(receivers.len());
        let mut decal_rectangle = None;
        for (i, receiver) in receivers.iter().enumerate() {
            let Artifact::Receiver(atlas) = complete[&format!("layout/{i}")].as_ref() else {
                unreachable!()
            };
            let mut maps = BTreeMap::new();
            let wanted: &[Group] = if inspecting {
                &[Group::Inspection]
            } else {
                &Group::MAPS
            };
            for &group in wanted {
                let id = if inspecting {
                    format!("bake/{i}")
                } else {
                    format!("bake/{i}/{}", group.name())
                };
                let Artifact::Material(baked) = complete[&id].as_ref() else {
                    unreachable!()
                };
                maps.insert(group, baked.clone());
            }
            let (material, images) = assemble(
                &maps,
                inspecting,
                &declared,
                live_payload.as_ref(),
                linked.as_ref().map(|(program, _)| program),
                None,
            )
            .map_err(&fail)?;
            layouts.push([atlas.width as f64, atlas.height as f64, atlas.density]);
            let (chart_resolution, chart_density, _) = request.chart_sizing(&receiver.id);
            if let Some(requested) = chart_density {
                bake_run.record_density_shortfall(
                    &original.entry,
                    &receiver.id,
                    requested,
                    atlas.density,
                    [atlas.width, atlas.height],
                    chart_resolution,
                );
            }
            if compiled.metadata().kind == program::RecipeKind::Decal {
                let bound = |pick: fn(f64, f64) -> f64, start: f64| {
                    [0, 1].map(|axis| atlas.mesh.uvs.iter().map(|uv| uv[axis]).fold(start, pick))
                };
                decal_rectangle = Some([
                    bound(f64::min, f64::INFINITY),
                    bound(f64::max, f64::NEG_INFINITY),
                ]);
            }
            // A receiver with more features than a bake reads lost some: say so, never silently.
            dropped.push(queries_features(&compiled) && atlas.features().1);
            let mut mesh = format!(
                "studio/mesh/{}",
                hash(&json(&(
                    &atlas.mesh.positions,
                    &atlas.mesh.uvs,
                    &atlas.mesh.indices
                )))
            );
            let geometry = if receiver.vertex_attributes.is_empty() {
                Arc::clone(&atlas.mesh)
            } else {
                superspec_model::attributes::validate(
                    &receiver.vertex_attributes,
                    receiver.positions.len() / 3,
                )
                .map_err(&fail)?;
                superspec_model::attributes::layout(
                    &receiver.vertex_attributes,
                    atlas.mesh.positions.len(),
                )
                .map_err(&fail)?;
                let mut geometry = (*atlas.mesh).clone();
                let mut digest = Sha256::new();
                for (name, input) in &receiver.vertex_attributes {
                    let mapped = input.select(
                        (0..receiver.indices.len() / 3)
                            .flat_map(|triangle| atlas.corners(triangle).map(|i| i as usize)),
                    );
                    digest.update([name.len() as u8, mapped.components as u8]);
                    digest.update(name.as_bytes());
                    let mut bytes = Vec::with_capacity(4096);
                    for chunk in mapped.values.chunks(1024) {
                        bytes.clear();
                        bytes.extend(chunk.iter().flat_map(|word| word.to_le_bytes()));
                        digest.update(&bytes);
                    }
                    geometry.vertex_attributes.insert(name.clone(), mapped);
                }
                mesh.push_str(&format!("/{:x}", digest.finalize()));
                Arc::new(geometry)
            };
            model.meshes.insert(mesh.clone(), geometry);
            let linked = material.published_wgsl();
            let radial_sky_chart = material.live.iter().any(|operation| {
                operation.id == "virtualSky"
                    && operation.version == 1
                    && operation.stage == "environment-reflection"
                    && match operation.arguments.get("radial") {
                        Some(LiveArgument::Constant { value }) => *value > 0.,
                        Some(LiveArgument::Texture { .. } | LiveArgument::Curve { .. }) => true,
                        None => false,
                    }
            });
            let uv = radial_sky_chart || linked.is_some_and(|program| program.needs_authored_uv());
            if uv || linked.is_some_and(|program| program.needs_receiver_frame()) {
                model
                    .material_receivers
                    .insert(receiver.id.clone(), Arc::new(atlas.material_receiver(uv)));
            }
            model.images.extend(images);
            model
                .materials
                .insert(material.id.clone(), material.clone());
            model.instances.push(Instance {
                baked_lighting: None,
                dedicated_lightmap: None,
                id: receiver.id.clone(),
                object_id: receiver.object_id.clone(),
                mesh,
                material: Some(material.id.clone()),
                transform: IDENTITY,
                source: SourceLocation {
                    line: 1,
                    column: 1,
                    offset: 0,
                    end: None,
                },
                visible: true,
                collidable: false,
            });
        }
        // A layered slot reports its base, with each layer's own metadata and the material each
        // channel of the result comes from.
        let mut metadata = serde_json::to_value(&declared).unwrap();
        if let Some((_, chain, programs)) = &layered {
            metadata["layers"] = programs[1..]
                .iter()
                .map(|program| serde_json::to_value(program.metadata()).unwrap())
                .collect();
            metadata["channels"] = chain
                .entry
                .iter()
                .filter_map(|(input, (producer, _))| {
                    let channel = input.strip_prefix(program::BASE_PLANE)?;
                    Some((channel.to_owned(), serde_json::json!(producer)))
                })
                .collect::<serde_json::Map<_, _>>()
                .into();
        }
        metadata["mapping"] = serde_json::to_value(request.mapping).unwrap();
        // Where a decal's rectangle lies in its texture, for whoever places it.
        if let Some([low, high]) = decal_rectangle {
            metadata["decal"] = serde_json::json!({ "uvMin": low, "uvMax": high });
        }
        // Each receiver's texture size and detail, for hosts that report or budget them.
        metadata["atlases"] = receivers
            .iter()
            .zip(&layouts)
            .zip(&dropped)
            .map(|((receiver, [width, height, density]), dropped)| {
                let mut atlas = serde_json::json!({
                    "id": receiver.id, "width": width, "height": height, "texelsPerMeter": density,
                });
                if *dropped {
                    atlas["featuresDropped"] = true.into();
                }
                atlas
            })
            .collect();
        Ok(Built::Output(Output { model, metadata }, levels))
    }
}
