//! Item placement operations on an already reviewed world. Only the build coordinator
//! can open or finish this scope.
use crate::Scene;
use std::collections::{BTreeMap, BTreeSet};
use superspec_model::{
    batches::Collision, composition::SceneAppender, instances::Model, validation,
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
            draws: SceneAppender::new(scene)?,
        })
    }

    pub(crate) fn finish(self) -> Result<Scene, String> {
        let mut scene = self.draws.finish()?;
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
        Ok(scene)
    }

    pub(crate) fn revision(&self) -> u32 {
        self.revision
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
        let mut visual = model.scene(self.revision())?;
        visual.manifest.architecture = None;
        visual.manifest.batch_placement_owners = batch_owners;
        self.draws = self.draws.append(visual)?;
        Ok(self)
    }
}
