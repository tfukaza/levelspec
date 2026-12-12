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

    /// Whether this output keeps the scene piece of each placement for the next build, and
    /// then whether `host` draws in world space, which the piece depends on.
    pub(crate) fn keeps(&self, host: &str) -> Option<bool> {
        self.world_space_owners
            .as_ref()
            .map(|world| world.contains(host))
    }

    /// Appends the piece an earlier build made of an unchanged placement of `host`, at this
    /// build's revision and the placement's current source range.
    pub(crate) fn append_kept(
        mut self,
        host: &str,
        source: &superspec_types::diagnostic::SourceLocation,
        mut kept: crate::authoring::item_memo::Placed,
    ) -> Result<Self, String> {
        let Some(receiver) = self.hosts.get_mut(host) else {
            return Err(format!("Unknown visual attachment host {host}."));
        };
        if kept.receiver.is_some() {
            *receiver = kept.receiver;
        }
        kept.scene.manifest.revision = self.revision;
        if kept.source != *source {
            for location in kept
                .scene
                .manifest
                .meshes
                .iter_mut()
                .map(|mesh| &mut mesh.source)
                .chain(
                    kept.scene
                        .manifest
                        .batches
                        .iter_mut()
                        .map(|b| &mut b.source),
                )
            {
                if *location == kept.source {
                    location.clone_from(source);
                }
            }
        }
        let owners = std::mem::take(&mut kept.scene.manifest.batch_placement_owners);
        self.append_visual(kept.scene, owners, true)
    }

    /// Attaches a render-only model of `host` and hands `keep` its piece of the scene with
    /// the lighting receiver it gave the host, for [`Self::append_kept`] in a later build.
    pub(crate) fn attach_keeping(
        mut self,
        host: &str,
        model: Model,
        keep: impl FnOnce(Scene, Option<BakeReceiver>),
    ) -> Result<Self, String> {
        let hosts = BTreeSet::from([host.to_owned()]);
        let visual = self.build_visual(&hosts, &model)?;
        let receiver = model
            .instances
            .iter()
            .filter_map(|instance| instance.baked_lighting)
            .next_back();
        keep(visual.clone(), receiver);
        self.append_visual(visual, BTreeMap::new(), false)
    }

    /// Attaches a render-only model of several hosts. A batch named in `batch_owners` (by its
    /// object) draws one placement per listed owner, in order. `keep` receives the piece, owners
    /// included, for [`Self::append_kept`] in a later build.
    pub(crate) fn attach_shared(
        mut self,
        hosts: &BTreeSet<String>,
        model: Model,
        batch_owners: BTreeMap<String, Vec<String>>,
        keep: Option<impl FnOnce(Scene)>,
    ) -> Result<Self, String> {
        let mut visual = self.build_visual(hosts, &model)?;
        if let Some(keep) = keep {
            visual
                .manifest
                .batch_placement_owners
                .clone_from(&batch_owners);
            keep(visual.clone());
        }
        self.append_visual(visual, batch_owners, false)
    }

    fn attach_visuals(
        mut self,
        hosts: &BTreeSet<String>,
        model: Model,
        batch_owners: BTreeMap<String, Vec<String>>,
    ) -> Result<Self, String> {
        let visual = self.build_visual(hosts, &model)?;
        self.append_visual(visual, batch_owners, false)
    }

    /// Checks a render-only model of `hosts` and builds its part of the scene.
    fn build_visual(&mut self, hosts: &BTreeSet<String>, model: &Model) -> Result<Scene, String> {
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
        model.scene_with_local_draws(self.revision, &|instance| {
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
        })
    }

    fn append_visual(
        mut self,
        mut visual: Scene,
        batch_owners: BTreeMap<String, Vec<String>>,
        admitted: bool,
    ) -> Result<Self, String> {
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
        self.draws = if admitted {
            self.draws.append_admitted(visual)?
        } else {
            self.draws.append(visual)?
        };
        Ok(self)
    }
}
