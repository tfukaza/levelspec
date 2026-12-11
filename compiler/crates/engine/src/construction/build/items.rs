//! Item placement operations on an already reviewed world. Only the build coordinator
//! can open or finish this scope.
use crate::Scene;
use std::collections::{BTreeMap, BTreeSet};
use superspec_model::{batches::Collision, composition, instances::Model};

mod catalog;
mod windows;
pub(crate) use catalog::catalog_assets;

pub(crate) struct ItemOutput {
    scene: Scene,
}

impl ItemOutput {
    pub(crate) fn new(scene: Scene) -> Self {
        Self { scene }
    }

    pub(crate) fn finish(self) -> Scene {
        self.scene
    }

    pub(crate) fn revision(&self) -> u32 {
        self.scene.manifest.revision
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
        let context = self
            .scene
            .manifest
            .architecture
            .as_ref()
            .ok_or("The scene is missing visual attachment provenance.")?;
        if let Some(host) = hosts.iter().find(|host| context.source(host).is_none()) {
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
        let preferences: std::collections::BTreeMap<_, _> = model
            .instances
            .iter()
            .filter_map(|instance| Some((instance.object_id.as_str(), instance.baked_lighting?)))
            .collect();
        if !preferences.is_empty() {
            for object in &mut self
                .scene
                .manifest
                .architecture
                .as_mut()
                .expect("checked context")
                .objects
            {
                if let Some(receiver) = preferences.get(object.id.as_str())
                    && !object.attributes.contains_key("baked-lighting")
                {
                    object.baked_lighting = Some(*receiver);
                }
            }
        }
        let mut visual = model.scene(self.revision())?;
        visual.manifest.architecture = None;
        visual.manifest.batch_placement_owners = batch_owners;
        let validation = self.scene.manifest.validation.take();
        let geometry_status = self.scene.manifest.geometry_validation;
        let navigation_status = self.scene.manifest.navigation_validation;
        self.scene = composition::append(self.scene, visual)?;
        self.scene.manifest.validation = validation;
        self.scene.manifest.geometry_validation = geometry_status;
        self.scene.manifest.navigation_validation = navigation_status;
        Ok(self)
    }
}
