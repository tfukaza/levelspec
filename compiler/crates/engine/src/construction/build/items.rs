//! Item placement operations on an already reviewed world. Only the build coordinator
//! can open or finish this scope.
use crate::Scene;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_model::{
    batches::Collision,
    composition::SceneAppender,
    instances::{LocalMesh, Model},
    validation,
};
use superspec_types::bake::BakeReceiver;

mod catalog;
mod windows;
pub(crate) use catalog::catalog_assets;

pub(crate) struct ItemOutput {
    draws: SceneAppender,
    revision: u32,
    hosts: BTreeMap<String, Option<BakeReceiver>>,
    validation: Option<validation::Report>,
    geometry_status: &'static str,
    navigation_status: &'static str,
    world_space_owners: Option<BTreeSet<String>>,
    local_meshes: BTreeMap<String, Arc<LocalMesh>>,
}

impl ItemOutput {
    pub(crate) fn new(mut scene: Scene) -> Result<Self, String> {
        let hosts = scene
            .manifest
            .architecture
            .as_ref()
            .ok_or("The scene is missing visual attachment provenance.")?
            .objects
            .iter()
            .map(|object| (object.id.clone(), None))
            .collect();
        Ok(Self {
            hosts,
            revision: scene.manifest.revision,
            validation: scene.manifest.validation.take(),
            geometry_status: scene.manifest.geometry_validation,
            navigation_status: scene.manifest.navigation_validation,
            world_space_owners: None,
            local_meshes: BTreeMap::new(),
            draws: SceneAppender::new(scene)?,
        })
    }

    pub(crate) fn retain_local_draws(mut self, world_space_owners: BTreeSet<String>) -> Self {
        self.world_space_owners = Some(world_space_owners);
        self
    }

    pub(crate) fn finish(self) -> Scene {
        let mut scene = self.draws.finish();
        if let Some(context) = &mut scene.manifest.architecture {
            for object in &mut context.objects {
                if let Some(Some(receiver)) = self.hosts.get(&object.id)
                    && !object.attributes.contains_key("baked-lighting")
                {
                    object.baked_lighting = Some(*receiver);
                }
            }
        }
        scene.manifest.validation = self.validation;
        scene.manifest.geometry_validation = self.geometry_status;
        scene.manifest.navigation_validation = self.navigation_status;
        scene
    }

    /// The AML host already owns collision and provenance. A hosted item may add
    /// visible draws for that owner without invalidating a physical review.
    pub(crate) fn attach_visual(self, host: &str, model: Model) -> Result<Self, String> {
        self.attach_visuals(&BTreeSet::from([host.to_owned()]), model, BTreeMap::new())
    }

    fn attach_visuals(
        mut self,
        hosts: &BTreeSet<String>,
        model: Model,
        batch_owners: BTreeMap<String, Vec<String>>,
    ) -> Result<Self, String> {
        if let Some(host) = hosts.iter().find(|host| !self.hosts.contains_key(*host)) {
            return Err(format!("Unknown visual attachment host {host}."));
        }
        if model
            .instances
            .iter()
            .any(|m| !hosts.contains(&m.object_id) || m.collidable || !m.visible)
            || model.batches.iter().any(|b| {
                !hosts.contains(&b.object_id) || b.collision != Collision::None || !b.visible
            })
        {
            return Err(
                "Visual attachments must contain only visible, render-only parts of their hosts."
                    .into(),
            );
        }
        for instance in &model.instances {
            if let Some(receiver) = instance.baked_lighting {
                *self
                    .hosts
                    .get_mut(&instance.object_id)
                    .expect("checked host") = Some(receiver);
            }
        }
        let mut visual = model.scene_with_local_draws(self.revision, &|instance| {
            self.world_space_owners
                .as_ref()
                .is_some_and(|world| !world.contains(&instance.object_id))
                && instance
                    .material
                    .as_ref()
                    .and_then(|id| model.materials.get(id))
                    .is_none_or(|material| {
                        material.live.is_empty()
                            && material.program.is_none()
                            && material.wgsl.is_none()
                    })
        })?;
        if self.world_space_owners.is_some() {
            for mesh in visual
                .manifest
                .meshes
                .iter()
                .filter(|mesh| mesh.vertex_count == 0)
            {
                let Some((id, placement)) = mesh
                    .mesh_artifact_id
                    .as_ref()
                    .zip(visual.local_placements.get_mut(&mesh.id))
                else {
                    continue;
                };
                let shared = self
                    .local_meshes
                    .entry(id.clone())
                    .or_insert_with(|| placement.mesh.clone());
                if !Arc::ptr_eq(shared, &placement.mesh) {
                    if **shared != *placement.mesh {
                        return Err(format!(
                            "Local geometry identity {id} has inconsistent mesh data."
                        ));
                    }
                    placement.mesh = shared.clone();
                }
            }
        }
        visual.manifest.architecture = None;
        visual.manifest.batch_placement_owners = batch_owners;
        self.draws = self.draws.append(visual)?;
        Ok(self)
    }
}
