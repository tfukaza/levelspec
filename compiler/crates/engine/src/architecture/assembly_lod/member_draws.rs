//! Prepare a static assembly replacement from the actual placed child renditions.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use superspec_model::{Mesh, Scene, architecture::Object};
use superspec_types::{
    bake::BakeReceiver,
    limits,
    material::{AlphaMode, Material},
};

/// The same read-only packet may contain hundreds of disjoint table sets.
pub(super) struct Index<'a> {
    owners: HashMap<&'a str, &'a Object>,
    by_owner: HashMap<&'a str, Vec<usize>>,
    levels: HashMap<&'a str, (usize, usize)>,
    occupied: HashSet<&'a str>,
    batched_owners: HashSet<&'a str>,
    mixed_leaves: Vec<BTreeSet<&'a str>>,
    materials: HashMap<&'a str, &'a Material>,
    decals: HashSet<&'a str>,
}

impl<'a> Index<'a> {
    pub(super) fn new(scene: &'a Scene) -> Self {
        let manifest = &scene.manifest;
        let mut by_owner = HashMap::new();
        let mut occupied = HashSet::new();
        let mut mesh_owners = HashMap::new();
        for (i, mesh) in manifest.meshes.iter().enumerate() {
            occupied.insert(mesh.id.as_str());
            if mesh.visible {
                mesh_owners.insert(mesh.id.as_str(), mesh.object_id.as_str());
                by_owner
                    .entry(mesh.object_id.as_str())
                    .or_insert_with(Vec::new)
                    .push(i);
            }
        }
        let mut batched_owners = HashSet::new();
        for batch in &manifest.batches {
            occupied.insert(batch.id.as_str());
            if batch.visible {
                batched_owners.insert(batch.object_id.as_str());
                if let Some(owners) = manifest.batch_owners(batch) {
                    batched_owners.extend(owners.iter().map(String::as_str));
                }
            }
        }
        let levels = manifest
            .geometry_lods
            .iter()
            .flat_map(|group| {
                let last = group.levels.len() - 1;
                group
                    .levels
                    .iter()
                    .enumerate()
                    .flat_map(move |(level, rendition)| {
                        rendition
                            .meshes
                            .iter()
                            .map(move |id| (id.as_str(), (level, last)))
                    })
            })
            .collect();
        let mut mixed_leaves = Vec::new();
        for group in &manifest.geometry_lods {
            let owners: BTreeSet<_> = group
                .levels
                .iter()
                .flat_map(|l| &l.meshes)
                .filter_map(|id| mesh_owners.get(id.as_str()).copied())
                .collect();
            if group.levels.iter().any(|l| l.batch_ids().next().is_some()) {
                batched_owners.extend(owners);
            } else if owners.len() > 1 {
                mixed_leaves.push(owners);
            }
        }
        Self {
            owners: manifest
                .architecture
                .iter()
                .flat_map(|c| &c.objects)
                .map(|o| (o.id.as_str(), o))
                .collect(),
            by_owner,
            levels,
            occupied,
            batched_owners,
            mixed_leaves,
            materials: manifest
                .materials
                .iter()
                .map(|m| (m.id.as_str(), m))
                .collect(),
            decals: manifest.decals.iter().map(String::as_str).collect(),
        }
    }

    pub(super) fn ineligible(
        &self,
        scene: &Scene,
        covered: &BTreeSet<String>,
    ) -> Option<&'static str> {
        if covered
            .iter()
            .any(|id| self.owners.get(id.as_str()).is_some_and(|o| o.is_dynamic()))
        {
            return Some("the assembly contains a dynamic placement");
        }
        if covered
            .iter()
            .any(|id| self.batched_owners.contains(id.as_str()))
        {
            return Some("a member uses an existing instance batch");
        }
        if self.mixed_leaves.iter().any(|owners| {
            owners.iter().any(|id| covered.contains(*id))
                && owners.iter().any(|id| !covered.contains(*id))
        }) {
            return Some("the scope would split an existing multi-owner leaf");
        }
        if covered.iter().any(|id| {
            self.owners
                .get(id.as_str())
                .is_some_and(|o| o.dedicated_lightmap.is_some())
        }) {
            return Some("a member requires a dedicated lightmap");
        }
        let mut tiers = covered
            .iter()
            .map(|id| scene.manifest.render_visibility.get(id));
        if let Some(first) = tiers.next()
            && tiers.any(|tier| tier != first)
        {
            return Some("the members have independent delivery visibility");
        }
        None
    }

    pub(super) fn prepare(
        &self,
        scene: &Scene,
        covered: &[String],
        member_level: usize,
        prefix: &str,
    ) -> Result<Vec<Draw>, String> {
        let manifest = &scene.manifest;
        let mut groups = BTreeMap::new();
        for owner_id in covered {
            let owner = self
                .owners
                .get(owner_id.as_str())
                .ok_or("Missing assembly member owner.")?;
            for &index in self.by_owner.get(owner_id.as_str()).into_iter().flatten() {
                let mesh = &manifest.meshes[index];
                if self
                    .levels
                    .get(mesh.id.as_str())
                    .is_some_and(|&(level, last)| level != member_level.min(last))
                {
                    continue;
                }
                let material = mesh
                    .material
                    .as_deref()
                    .and_then(|id| self.materials.get(id));
                // Draw-local inputs, independent material LOD bounds and ordered surfaces
                // keep their original primitive granularity. Carry each binding unchanged.
                let unique = self.decals.contains(mesh.id.as_str())
                    || manifest.mesh_attributes.contains_key(&mesh.id)
                    || scene.material_receivers.contains_key(&mesh.id)
                    || material.is_some_and(|m| {
                        !m.live.is_empty()
                            || m.program.is_some()
                            || m.wgsl.is_some()
                            || !m.lods.is_empty()
                            || m.alpha_mode == Some(AlphaMode::Blend)
                            || m.opacity.is_some_and(|a| a < 1.)
                    });
                let owner_partition =
                    (owner.bake_receiver() != BakeReceiver::Probes || unique || material.is_none())
                        .then_some(mesh.object_id.as_str());
                let key = (
                    mesh.material.as_deref(),
                    owner_partition,
                    manifest.mesh_tangents.contains_key(&mesh.id),
                    unique.then_some(index),
                );
                groups.entry(key).or_insert_with(Vec::new).push(index);
            }
        }
        if groups.is_empty() {
            return Err("The chosen assembly member level has no visible meshes.".into());
        }
        groups
            .into_values()
            .enumerate()
            .map(|(i, members)| {
                let id = format!("{prefix}/{i}");
                if self.owners.contains_key(id.as_str()) || self.occupied.contains(id.as_str()) {
                    return Err(format!("Assembly replacement ID {id} is already in use."));
                }
                let first = &manifest.meshes[members[0]];
                let mut owner = (*self.owners[first.object_id.as_str()]).clone();
                owner.kind = "visual-mesh".into();
                owner
                    .attributes
                    .retain(|key, _| matches!(key.as_str(), "building-id" | "baked-lighting"));
                owner.id = id;
                owner.contributors = members
                    .iter()
                    .map(|&i| manifest.meshes[i].object_id.clone())
                    .collect::<BTreeSet<_>>()
                    .into_iter()
                    .collect();
                Ok(Draw { members, owner })
            })
            .collect()
    }
}

pub(super) struct Draw {
    members: Vec<usize>,
    owner: Object,
}

impl Draw {
    pub(super) fn combines_members(&self) -> bool {
        self.members.len() > 1
    }
}

pub(super) fn append(scene: &mut Scene, draws: Vec<Draw>) -> Result<Vec<String>, String> {
    let (mut vertices, mut indices) = (
        scene.positions.len() / 3 + scene.batches.positions.len() / 3,
        scene.indices.len() + scene.batches.indices.len(),
    );
    for &member in draws.iter().flat_map(|d| &d.members) {
        vertices += scene.manifest.meshes[member].vertex_count;
        indices += scene.manifest.meshes[member].index_count;
    }
    if vertices > limits::MAX_WORLD_VERTICES
        || indices > limits::MAX_WORLD_INDICES
        || draws.len() + scene.manifest.meshes.len() > limits::MAX_PREVIEW_MESHES
    {
        return Err("Derived assembly meshes exceed the scene geometry budget.".into());
    }
    let mut ids = Vec::with_capacity(draws.len());
    for Draw { members, owner } in draws {
        append_draw(scene, &members, &owner.id);
        ids.push(owner.id.clone());
        scene
            .manifest
            .architecture
            .as_mut()
            .unwrap()
            .objects
            .push(owner);
    }
    Ok(ids)
}

fn append_draw(scene: &mut Scene, partition: &[usize], id: &str) {
    let first = &scene.manifest.meshes[partition[0]];
    let start = scene.positions.len() / 3;
    let artifact = if partition.len() == 1 {
        if let Some(placement) = scene.local_placements.get(&first.id).cloned() {
            scene.local_placements.insert(id.into(), placement);
        }
        first.mesh_artifact_id.clone()
    } else {
        None
    };
    let mut output = Mesh {
        id: id.into(),
        object_id: id.into(),
        mesh_artifact_id: artifact,
        vertex_start: start,
        index_start: scene.indices.len(),
        vertex_count: 0,
        index_count: 0,
        bounds: first.bounds,
        material: first.material.clone(),
        source: first.source.clone(),
        visible: true,
    };
    if let Some(tier) = scene
        .manifest
        .render_visibility
        .get(&first.object_id)
        .copied()
    {
        scene.manifest.render_visibility.insert(id.into(), tier);
    }
    // Draw-specific metadata was a singleton partition key above.
    if let Some(receiver) = scene.material_receivers.get(&first.id).cloned() {
        scene.material_receivers.insert(id.into(), receiver);
    }
    if let Some(attributes) = scene.manifest.mesh_attributes.get(&first.id).cloned() {
        scene.manifest.mesh_attributes.insert(id.into(), attributes);
    }
    if scene.manifest.decals.contains(&first.id) {
        scene.manifest.decals.push(id.into());
    }
    let mut tangents = Vec::new();
    for &member in partition {
        let mesh = &scene.manifest.meshes[member];
        let a = mesh.vertex_start;
        let b = a + mesh.vertex_count;
        let i = mesh.index_start;
        let j = i + mesh.index_count;
        scene.positions.extend_from_within(3 * a..3 * b);
        scene.normals.extend_from_within(3 * a..3 * b);
        scene.colors.extend_from_within(3 * a..3 * b);
        scene.uvs.extend_from_within(2 * a..2 * b);
        if let Some(data) = &mut scene.lightmap_uvs {
            data.extend_from_within(2 * a..2 * b);
        }
        if let Some(data) = &mut scene.lightmap_charts {
            data.extend_from_within(i / 3..j / 3);
        }
        if let Some(data) = &mut scene.lightmap_pages {
            data.extend_from_within(i / 3..j / 3);
        }
        if let Some(data) = scene.manifest.mesh_tangents.get(&mesh.id) {
            tangents.extend_from_slice(data);
        }
        let appended = scene.indices.len();
        scene.indices.extend_from_within(i..j);
        for index in &mut scene.indices[appended..] {
            *index += output.vertex_count as u32;
        }
        for k in 0..3 {
            output.bounds[0][k] = output.bounds[0][k].min(mesh.bounds[0][k]);
            output.bounds[1][k] = output.bounds[1][k].max(mesh.bounds[1][k]);
        }
        output.vertex_count += mesh.vertex_count;
        output.index_count += mesh.index_count;
    }
    if !tangents.is_empty() {
        scene.manifest.mesh_tangents.insert(id.into(), tangents);
    }
    scene.manifest.vertex_count += output.vertex_count;
    scene.manifest.index_count += output.index_count;
    scene.manifest.meshes.push(output);
}
