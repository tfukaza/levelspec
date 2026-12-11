//! Build local facade prototypes before placing their repeated transforms.
use super::{affine, shared_placement};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_model::{
    batches::MAX_ATTRIBUTES,
    instances::{IDENTITY, Instance, LocalMesh, Model},
};
use superspec_types::material::AlphaMode;

/// Same geometry, transform and bindings can be drawn outside the LOD switch.
/// Coalesce the remaining per-material parts into local primitives so the GLB
/// can share one transform stream across all materials drawn on the bay datum.
pub(super) fn prepare(model: &mut Model) {
    reuse_stable_levels(model);
    combine_compatible_surfaces(model);
    let used: BTreeSet<_> = model.instances.iter().map(|i| i.mesh.as_str()).collect();
    model.meshes.retain(|id, _| used.contains(id.as_str()));
    model
        .mesh_artifacts
        .retain(|id, _| used.contains(id.as_str()));
}

pub(super) fn prepare_terminal(model: &mut Model) {
    if model.material_receivers.is_empty()
        && model
            .instances
            .iter()
            .all(|instance| instance.visible && !instance.collidable)
        && model.materials.values().all(|material| {
            // A baked map can share a draw when each surface keeps its own UVs.
            material.effective_alpha_mode() == AlphaMode::Opaque
                && material.live.is_empty()
                && material.program.is_none()
                && material.wgsl.is_none()
                && material.lods.is_empty()
        })
    {
        prepare(model);
    }
}

/// Repeat the already finished geometry in a bounded local stack. The chart
/// coordinates and materials retain their baked values at each new storey.
pub(super) fn stack(model: &mut Model, courses: usize, height: f64) {
    for geometry in model.meshes.values_mut() {
        let original = geometry.as_ref();
        let vertices = original.positions.len() as u32;
        let mut stacked = original.clone();
        for course in 1..courses {
            let rise = course as f64 * height;
            stacked
                .positions
                .extend(original.positions.iter().map(|&[x, y, z]| [x, y, z + rise]));
            let offset = vertices * course as u32;
            stacked
                .indices
                .extend(original.indices.iter().map(|index| index + offset));
        }
        stacked.normals = original.normals.repeat(courses);
        stacked.uvs = original.uvs.repeat(courses);
        stacked.colors = original.colors.repeat(courses);
        stacked.tangents = original.tangents.repeat(courses);
        for (name, stream) in &mut stacked.vertex_attributes {
            stream.values = original.vertex_attributes[name]
                .values
                .repeat(courses)
                .into();
        }
        *geometry = Arc::new(stacked);
    }
    for source in model.material_receivers.values_mut() {
        let receiver = Arc::make_mut(source);
        receiver.frame.bounds_max[2] += (courses as f64 - 1.) * height;
        if let Some(uvs) = &mut receiver.authored_uvs {
            *uvs = uvs.repeat(courses);
        }
    }
    model.mesh_artifacts.clear();
}

fn reuse_stable_levels(model: &mut Model) {
    let instances: BTreeMap<_, _> = model.instances.iter().map(|i| (i.id.as_str(), i)).collect();
    let differs = |a: &Instance, b: &Instance| {
        a.transform != b.transform
            || a.material != b.material
            || model.meshes[&a.mesh] != model.meshes[&b.mesh]
            || model.material_receivers.get(&a.id) != model.material_receivers.get(&b.id)
            || model.decals.contains(&a.id) != model.decals.contains(&b.id)
    };
    let mut discard = BTreeSet::new();
    for group in &mut model.geometry_lods {
        let mut matching = Vec::new();
        let mut claimed = BTreeSet::new();
        let [first, rest @ ..] = &group.levels[..] else {
            continue;
        };
        for id in &first.meshes {
            let equivalent: Option<Vec<_>> = rest
                .iter()
                .map(|level| {
                    level.meshes.iter().find(|other| {
                        !claimed.contains(other.as_str())
                            && !differs(instances[id.as_str()], instances[other.as_str()])
                    })
                })
                .collect();
            if let Some(equivalent) = equivalent {
                claimed.extend(equivalent.iter().map(|id| id.as_str()));
                matching.push(
                    std::iter::once(id.clone())
                        .chain(equivalent.into_iter().cloned())
                        .collect::<Vec<_>>(),
                );
            }
        }
        let all_same = group
            .levels
            .iter()
            .all(|level| level.meshes.len() == matching.len());
        if !all_same
            && group
                .levels
                .iter()
                .any(|level| level.meshes.len() == matching.len())
        {
            // A changing group still needs one visible entry at every level.
            matching.pop();
        }
        for (index, level) in group.levels.iter_mut().enumerate() {
            let stable: BTreeSet<_> = matching
                .iter()
                .map(|matches| matches[index].as_str())
                .collect();
            level.meshes.retain(|id| !stable.contains(id.as_str()));
            if index > 0 {
                discard.extend(stable.into_iter().map(str::to_owned));
            }
        }
    }
    model
        .geometry_lods
        .retain(|group| !group.levels[0].meshes.is_empty());
    model.instances.retain(|i| !discard.contains(&i.id));
    model.decals.retain(|id| !discard.contains(id));
    model
        .material_receivers
        .retain(|id, _| !discard.contains(id));
}

fn combine_compatible_surfaces(model: &mut Model) {
    let lod_by_id: BTreeMap<_, _> = model
        .geometry_lods
        .iter()
        .enumerate()
        .flat_map(|(group, lod)| {
            lod.levels
                .iter()
                .enumerate()
                .flat_map(move |(level, members)| {
                    members
                        .meshes
                        .iter()
                        .map(move |id| (id.as_str(), (group, level)))
                })
        })
        .collect();
    let mut primitives = BTreeMap::<_, Vec<&Instance>>::new();
    for instance in &model.instances {
        let material = instance
            .material
            .as_ref()
            .and_then(|id| model.materials.get(id));
        let mesh = &model.meshes[&instance.mesh];
        if !model.decals.contains(&instance.id)
            && mesh.vertex_attributes.is_empty()
            && shared_placement(affine(instance.transform)).is_ok()
            && !material.is_some_and(|m| {
                m.program.is_some() || m.effective_alpha_mode() == AlphaMode::Blend
            })
        {
            primitives
                .entry((
                    lod_by_id.get(instance.id.as_str()).copied(),
                    instance.material.clone(),
                    !mesh.tangents.is_empty(),
                ))
                .or_default()
                .push(instance);
        }
    }
    let mut replacements = Vec::new();
    let mut discard = BTreeSet::new();
    let mut aliases = BTreeMap::new();
    for (index, ((_, _, _), parts)) in primitives
        .into_iter()
        .filter(|(_, parts)| parts.len() > 1)
        .enumerate()
    {
        let prototype = &model.meshes[&parts[0].mesh];
        let mut combined = LocalMesh {
            positions: Vec::new(),
            normals: Vec::new(),
            uvs: Vec::new(),
            colors: Vec::new(),
            indices: Vec::new(),
            tangents: Vec::new(),
            vertex_attributes: Default::default(),
        };
        for part in &parts {
            let mesh = &model.meshes[&part.mesh];
            let datum = affine(part.transform);
            let base = combined.positions.len() as u32;
            combined
                .positions
                .extend(mesh.positions.iter().map(|p| datum.point(*p)));
            combined
                .normals
                .extend(mesh.normals.iter().map(|p| datum.direction(*p)));
            combined
                .indices
                .extend(mesh.indices.iter().map(|i| base + i));
            combined.uvs.extend_from_slice(&mesh.uvs);
            combined.colors.extend_from_slice(&mesh.colors);
            combined
                .tangents
                .extend(mesh.tangents.iter().map(|&[x, y, z, w]| {
                    let [x, y, z] = datum.direction([x, y, z]);
                    [x, y, z, w]
                }));
        }
        debug_assert_eq!(prototype.tangents.is_empty(), combined.tangents.is_empty());
        if combined.positions.len() > superspec_types::limits::MAX_BATCH_VERTICES
            || combined.indices.len() > superspec_types::limits::MAX_BATCH_INDICES
            || combined.validate().is_err()
        {
            continue;
        }
        let id = format!("$curtain-wall-primitive-{index}");
        for part in &parts {
            discard.insert(part.id.clone());
            aliases.insert(part.id.clone(), id.clone());
        }
        replacements.push((
            combined,
            Instance {
                id: id.clone(),
                mesh: id,
                transform: IDENTITY,
                ..parts[0].clone()
            },
        ));
    }
    for group in &mut model.geometry_lods {
        for level in &mut group.levels {
            let mut seen = BTreeSet::new();
            level.meshes.retain_mut(|id| {
                if let Some(alias) = aliases.get(id) {
                    id.clone_from(alias);
                }
                seen.insert(id.clone())
            });
        }
    }
    model.instances.retain(|i| !discard.contains(&i.id));
    model
        .material_receivers
        .retain(|id, _| !discard.contains(id));
    for (mesh, instance) in replacements {
        model.meshes.insert(instance.mesh.clone(), Arc::new(mesh));
        model.instances.push(instance);
    }
}

pub(super) struct NamedVertexInputs {
    pub scalars: BTreeMap<String, Vec<f32>>,
    pub vectors: BTreeMap<String, Vec<[f32; 3]>>,
}

/// Batch attributes use camelCase internally and exact upper snake case in GLB.
/// A custom GLB accessor which cannot round-trip this convention remains an
/// ordinary draw, as do attributes with unsupported component counts.
pub(super) fn named_vertex_inputs(mesh: &LocalMesh) -> Option<NamedVertexInputs> {
    if mesh.vertex_attributes.len() > MAX_ATTRIBUTES {
        return None;
    }
    let mut scalars = BTreeMap::new();
    let mut vectors = BTreeMap::new();
    for (semantic, attribute) in &mesh.vertex_attributes {
        let semantic = semantic.strip_prefix('_')?;
        let mut words = semantic.split('_');
        let mut name = words.next()?.to_ascii_lowercase();
        for word in words {
            let mut chars = word.bytes();
            let start = chars.next()?;
            if !start.is_ascii_uppercase() {
                return None;
            }
            name.push(char::from(start));
            name.extend(chars.map(|b| char::from(b.to_ascii_lowercase())));
        }
        let mut exported = String::new();
        for b in name.bytes() {
            if b.is_ascii_uppercase() {
                exported.push('_');
            }
            exported.push(char::from(b.to_ascii_uppercase()));
        }
        if exported != semantic
            || name.len() > 32
            || name.is_empty()
            || !name.as_bytes()[0].is_ascii_lowercase()
            || ["instance", "tint"].contains(&name.as_str())
        {
            return None;
        }
        match attribute.components {
            1 => {
                scalars.insert(name, attribute.values.to_vec());
            }
            3 => {
                vectors.insert(name, attribute.values.as_chunks::<3>().0.to_vec());
            }
            _ => return None,
        }
    }
    Some(NamedVertexInputs { scalars, vectors })
}

#[cfg(test)]
mod tests {
    use super::*;
    use superspec_model::attributes::VertexAttribute;

    #[test]
    fn batch_inputs_preserve_scalar_and_vector_values_and_decline_other_formats() {
        let scalar = VertexAttribute {
            components: 1,
            values: Arc::from([0.3, 0.7]),
        };
        let vector = VertexAttribute {
            components: 3,
            values: Arc::from([0., 1., 0., 1., 0., 0.]),
        };
        let mut mesh = LocalMesh {
            positions: Vec::new(),
            normals: Vec::new(),
            uvs: Vec::new(),
            colors: Vec::new(),
            indices: Vec::new(),
            tangents: Vec::new(),
            vertex_attributes: [("_FADE".into(), scalar), ("_FACE_NORMAL".into(), vector)].into(),
        };
        let input = named_vertex_inputs(&mesh).unwrap();
        assert_eq!(input.scalars["fade"], [0.3, 0.7]);
        assert_eq!(input.vectors["faceNormal"], [[0., 1., 0.], [1., 0., 0.]]);
        mesh.vertex_attributes.insert(
            "_CONTROL_UV".into(),
            VertexAttribute {
                components: 2,
                values: Arc::from([0., 1., 1., 0.]),
            },
        );
        assert!(named_vertex_inputs(&mesh).is_none());
    }
}
