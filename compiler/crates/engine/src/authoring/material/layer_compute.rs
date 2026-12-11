//! Project a checked layer stack onto the channels staged for one compute pass.

use super::{BoundPlanes, Diagnostic, Request, STACK_BASE, Session, receiver};
use crate::materialspec::program::{self, BASE_PLANE};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_types::material::shader::MaterialBakeOutput;

pub(super) struct LayerCompute {
    pub request: Request,
    pub bound: BoundPlanes,
    pub follow: BTreeMap<String, program::Follow>,
}

impl Session {
    pub(super) fn layer_compute(
        &mut self,
        request: &Request,
        output: MaterialBakeOutput,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    ) -> Result<LayerCompute, Vec<Diagnostic>> {
        let (composite, mut chain, programs) = self.layered(request)?.expect("a layered request");
        let writers: BTreeSet<_> = output
            .channels()
            .iter()
            .filter_map(|channel| chain.entry.get(&format!("{BASE_PLANE}{channel}")))
            .map(|(writer, _)| writer.as_str())
            .collect();
        if writers.len() > 1 {
            return Err(vec![Diagnostic::message(
                &request.entry,
                "Roughness and metalness use separate layer producers. Stage their component passes on the same receiver.",
            )]);
        }
        let writer = writers.first().copied().unwrap_or(STACK_BASE);
        let slot = chain
            .materials
            .iter()
            .position(|(name, _, _)| name == writer)
            .expect("a selected writer in the checked stack");
        let active = &programs[slot];
        let (_, leaf, follow) = &chain.materials[slot];
        let follow = follow.clone();
        // Use the stack's original source modules, even when the active recipe is a layer.
        let source = composite.modules[&leaf.entry].clone();
        let configured = Request {
            entry: leaf.entry.clone(),
            source,
            parameters: leaf.parameters.clone(),
            seed: leaf.seed,
            modules: composite.modules,
            layers: Vec::new(),
            ..request.clone()
        };
        let dependencies = active.dependency_table();
        let selected: BTreeSet<String> = output
            .channels()
            .iter()
            .filter_map(|channel| dependencies.outputs.get(*channel))
            .flat_map(|reads| reads.externals.iter().cloned())
            .collect();
        // At the leaf, an external reads the output of the earlier layer named by the
        // canonical stack. Bound plane planning follows only those selected inputs.
        chain.entry = chain.reads.get(writer).cloned().unwrap_or_default();
        let swatch;
        let receivers = if configured.receivers.is_empty() {
            swatch = receiver::swatch(configured.domain);
            std::slice::from_ref(&swatch)
        } else {
            &configured.receivers
        };
        let bound = self.bound_planes(
            active,
            &configured,
            receivers,
            assets,
            Some(&chain),
            Some(&selected),
        )?;
        Ok(LayerCompute {
            request: configured,
            bound,
            follow,
        })
    }
}
