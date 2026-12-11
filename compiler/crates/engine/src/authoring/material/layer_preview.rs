//! Project the canonical checked stack into fragment, relief and cutout bindings.

use super::{CheckedLayerStack, STACK_BASE};
use crate::authoring::MaterialAssignment;
use crate::materialspec::program::{WgslPlan, wgsl_seed_values};
use std::collections::{BTreeMap, BTreeSet};
use superspec_types::material::shader::{
    WgslChannel, WgslInput, WgslRenderInput, WgslStackProjection, WgslStackStep,
};

pub(in crate::authoring) struct LinkedStack {
    pub base: WgslPlan,
    pub relief: Option<WgslStackProjection>,
    pub shadow_mask: Option<WgslStackProjection>,
}

pub(in crate::authoring) fn linked_stack(
    assignment: &MaterialAssignment,
    stack: &CheckedLayerStack,
    described: &serde_json::Value,
) -> Result<LinkedStack, String> {
    if let Some(reason) = described
        .as_array()
        .expect("described material layers")
        .iter()
        .find_map(|layer| layer["wgslError"].as_str())
    {
        return Err(reason.to_owned());
    }
    let base = &stack.programs[0];
    let shader = base.wgsl_shader().map_err(|reason| reason.to_string())?;
    if shader.painted == Some(true) {
        return Err(format!(
            "{}: WGSL preview needs a lit base for a material layer stack.",
            assignment.entry
        ));
    }
    let relief = projection(stack, "height")?;
    let shadow_mask = if shader.alpha_cutoff.is_some_and(|threshold| threshold > 0.0)
        && shader
            .entry
            .outputs
            .iter()
            .any(|output| output.name == WgslChannel::Opacity)
    {
        projection(stack, "opacity")?
    } else {
        None
    };
    let seeds = wgsl_seed_values(&shader, assignment.seed);
    Ok(LinkedStack {
        base: WgslPlan { shader, seeds },
        relief,
        shadow_mask,
    })
}

/// Trace only channels that can affect the requested result, from its writer backwards.
/// Each participating leaf is emitted once with just those outputs.
pub(super) fn projection(
    stack: &CheckedLayerStack,
    output: &str,
) -> Result<Option<WgslStackProjection>, String> {
    let Some(producer) = stack
        .channels
        .get(output)
        .filter(|producer| producer.as_str() != STACK_BASE)
    else {
        return Ok(None);
    };
    let mut required = BTreeMap::from([(producer.clone(), BTreeSet::from([output.to_owned()]))]);
    let mut steps = Vec::new();
    for (index, program) in stack.programs.iter().enumerate().rev() {
        let id = if index == 0 {
            STACK_BASE.to_owned()
        } else {
            format!("stack.{index}")
        };
        let Some(channels) = required.remove(&id) else {
            continue;
        };
        let outputs = channels.iter().map(String::as_str).collect::<Vec<_>>();
        let shader = if index == 0 {
            program.wgsl_fragment_entry(&outputs)
        } else {
            let reads = &stack.reads[&id];
            let dependencies = program.dependency_table();
            for input in outputs
                .iter()
                .filter_map(|channel| dependencies.outputs.get(*channel))
                .flat_map(|depends| &depends.externals)
            {
                if let Some((previous, channel)) = reads.get(input) {
                    required
                        .entry(previous.clone())
                        .or_default()
                        .insert(channel.clone());
                }
            }
            program.wgsl_layer_entry(&reads.keys().cloned().collect(), Some(&outputs))
        }
        .map_err(|reason| reason.to_string())?;
        if output == "opacity"
            && shader.inputs.iter().any(|input| {
                matches!(
                    input,
                    WgslInput::Render {
                        name: WgslRenderInput::CastShadow,
                        ..
                    }
                )
            })
        {
            return Err(format!(
                "{}: A layered cutout shadow mask cannot depend on its own cast shadow map.",
                program.metadata().entry
            ));
        }
        steps.push(WgslStackStep {
            producer: id,
            shader,
        });
    }
    debug_assert!(
        required.is_empty(),
        "checked stack inputs are earlier producers"
    );
    steps.reverse();
    Ok(Some(WgslStackProjection {
        producer: producer.clone(),
        steps,
    }))
}
