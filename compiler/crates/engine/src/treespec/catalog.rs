//! Build the local foliage artifact from its definition, site and companion bytes.
use super::{grass::GrassSite, scene};
use crate::{
    Session,
    runtime::dependencies::{Dependency, Node, Plan},
    session::Artifact,
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};
use superspec_model::{
    composition::WorldModel,
    instances::{ImageResource, Model},
};

pub(crate) fn plant_model(
    session: &Session,
    key: &str,
    source: &str,
    site: Option<&GrassSite>,
    atlases: &mut BTreeMap<String, ImageResource>,
    read: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Arc<Model>, String> {
    let mut graph = Vec::new();
    let mut dependencies = Vec::new();
    let mut input = |role: &str, bytes: &[u8]| {
        let id = format!("plant-input/{}", graph.len());
        let node = Node {
            id: id.clone(),
            implementation: "plant-input-v1".into(),
            inputs: Sha256::digest(bytes).to_vec(),
            dependencies: vec![],
            source: None,
        };
        graph.push(node);
        dependencies.push(Dependency {
            role: role.into(),
            node: id,
        });
    };
    input("definition", source.as_bytes());
    let mut assets = BTreeMap::new();
    if let Some(site) = site {
        input(
            "site",
            &serde_json::to_vec(site).map_err(|error| error.to_string())?,
        );
        // Clump meshes and turf textures depend on the definition alone, so every site of a
        // definition shares them and a resized bed only scatters again.
        graph.push(Node {
            id: "grass-species".into(),
            implementation: "grass-species-v1".into(),
            inputs: vec![],
            dependencies: vec![Dependency {
                role: "definition".into(),
                node: "plant-input/0".into(),
            }],
            source: None,
        });
        dependencies.push(Dependency {
            role: "species".into(),
            node: "grass-species".into(),
        });
    } else {
        for path in scene::dependencies(key, source)? {
            if cancelled() {
                return Err("Foliage generation cancelled.".into());
            }
            let bytes = read(&path)?;
            input(&path, &bytes);
            assets.insert(path, bytes);
        }
    }
    graph.push(Node {
        id: "plant".into(),
        implementation: "plant-model-v4".into(),
        inputs: vec![u8::from(site.is_some())],
        dependencies,
        source: None,
    });
    let plan = Plan::new(graph, vec!["plant".into()]).map_err(|error| error.to_string())?;
    let artifacts = session.runtime.run(
        session.build_epoch(),
        &plan,
        cancelled,
        |node, inputs, stopped| {
            if node.id == "grass-species" {
                let species = scene::grass_species(key, source, stopped)?.map(Arc::new);
                let bytes = species
                    .as_ref()
                    .map_or(64, |species| species.retained_bytes());
                return Ok((Artifact::GrassSpecies(species), bytes));
            }
            if node.id != "plant" {
                return Ok((Artifact::Source, 64));
            }
            let mut model = if let Some(site) = site {
                let species = match inputs.get("species").map(AsRef::as_ref) {
                    Some(Artifact::GrassSpecies(species)) => species.as_deref(),
                    _ => None,
                };
                scene::grass_model_with_species(key, source, site, species, atlases, stopped)
            } else {
                scene::tree_visual_model(
                    key,
                    source,
                    &|path| {
                        assets
                            .get(path)
                            .cloned()
                            .ok_or_else(|| format!("Missing {path}."))
                    },
                    stopped,
                )
            }?;
            bind_material_identities(&mut model);
            let bytes =
                WorldModel::from_instances_with_limits(model.clone(), session.world_limits)?
                    .retained_bytes();
            Ok((Artifact::Plant(Arc::new(model)), bytes))
        },
    )?;
    let Artifact::Plant(model) = artifacts["plant"].as_ref() else {
        unreachable!()
    };
    Ok(model.clone())
}

/// A project can copy a stock plant and change its surface without changing
/// the material slot names. Equal surfaces still share one delivered material.
fn bind_material_identities(model: &mut Model) {
    let mut ids = BTreeMap::new();
    for (name, mut material) in std::mem::take(&mut model.materials) {
        for lod in &mut material.lods {
            let content = super::key("treespec-world-material-v1", &lod.material);
            lod.material.id = format!("{}/{content}", lod.material.id);
        }
        let content = super::key("treespec-world-material-v1", &material);
        material.id = format!("{name}/{content}");
        ids.insert(name, material.id.clone());
        model.materials.insert(material.id.clone(), material);
    }
    for batch in &mut model.batches {
        let foliage = batch
            .foliage
            .as_mut()
            .and_then(|look| look.material.as_mut());
        for binding in batch.material.as_mut().into_iter().chain(foliage) {
            if let Some(id) = ids.get(binding) {
                binding.clone_from(id);
            }
        }
    }
}
