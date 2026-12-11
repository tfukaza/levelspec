//! Bounded lookahead over cold receivers that can evaluate their material fields independently.

use super::{
    FieldPlan, Groups,
    artifacts::BakeRun,
    bake::{BakedMaps, bake_groups},
    session::{finish_receiver_layout, prepare_receiver_layout},
};
use crate::{
    authoring::{Artifact, Diagnostic, Receiver, Request, receiver::Atlas},
    materialspec::program::{FieldPlane, Inputs, Program},
    runtime::{
        dependencies::{Plan, Runtime},
        dispatch,
        store::ContentKey,
    },
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

const ATLAS_PIXELS: usize = 16 * 1024;
const RECEIVER_INDICES: usize = 768;
const WORKING_BYTES: usize = 32 * 1024 * 1024;

type Maps = Result<(BakedMaps, Vec<(ContentKey, FieldPlane, bool)>), Diagnostic>;

enum PreparedLayout {
    Sized(Box<Atlas>),
    Ready(Arc<Atlas>, usize),
}

pub(super) struct ReceiverBatch<'a> {
    runtime: &'a Runtime<Artifact>,
    request: &'a Request,
    receivers: &'a [Receiver],
    threads: usize,
    max_pixels: usize,
    order: BatchOrder,
    layouts: BTreeMap<usize, Result<PreparedLayout, String>>,
    finished: BTreeMap<usize, Maps>,
}

pub(super) struct BatchOrder {
    ordered: Vec<usize>,
    position: Vec<Option<usize>>,
    layout_keys: Vec<ContentKey>,
}

impl BatchOrder {
    pub(super) fn new(plans: &[Plan], keys: &[ContentKey], dirty: &[Groups]) -> Self {
        let mut ordered = Vec::new();
        let mut position = vec![None; dirty.len()];
        let mut layout_keys = vec![[0; 32]; dirty.len()];
        let mut seen = BTreeSet::new();
        for plan in plans {
            for id in plan.ordered_ids() {
                let Some((index, _)) = id.strip_prefix("bake/").and_then(|id| id.split_once('/'))
                else {
                    continue;
                };
                let index: usize = index.parse().expect("numbered receiver");
                // With one shared material and its inputs, identical bake keys represent the
                // same work. The runtime will coalesce the corresponding map producers.
                // A warm group can be evicted before its producer runs. Leave partially
                // retained receivers to the graph so it can request any missing group.
                if dirty[index] == Groups::MAPS && seen.insert(keys[index]) {
                    position[index] = Some(ordered.len());
                    layout_keys[index] = plan.key(&format!("layout/{index}")).expect("layout node");
                    ordered.push(index);
                }
            }
        }
        Self {
            ordered,
            position,
            layout_keys,
        }
    }
}

impl<'a> ReceiverBatch<'a> {
    pub(super) fn new(
        runtime: &'a Runtime<Artifact>,
        request: &'a Request,
        receivers: &'a [Receiver],
        threads: usize,
        live_fields: usize,
        order: BatchOrder,
    ) -> Self {
        // Allow for transient samples, row/output buffers and live values on each worker.
        let max_pixels = WORKING_BYTES / (512 + 16 * live_fields);
        Self {
            runtime,
            request,
            receivers,
            threads,
            max_pixels,
            order,
            layouts: BTreeMap::new(),
            finished: BTreeMap::new(),
        }
    }

    pub(super) fn layout(
        &mut self,
        index: usize,
        run: &BakeRun,
    ) -> Option<Result<(Artifact, usize), String>> {
        self.layouts.remove(&index).map(|layout| {
            let (atlas, bytes) = match layout? {
                PreparedLayout::Sized(atlas) => {
                    let _timer = run.time(|stats| &mut stats.layout_seconds);
                    finish_receiver_layout(*atlas)
                }
                PreparedLayout::Ready(atlas, bytes) => (atlas, bytes),
            };
            Ok((Artifact::Receiver(atlas), bytes))
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn bake(
        &mut self,
        index: usize,
        atlas: &Arc<Atlas>,
        program: &Program,
        inputs: &Inputs,
        fields: &[FieldPlan],
        capture_budget: &mut usize,
        compact: bool,
        run: &BakeRun,
        cancelled: &dyn Fn() -> bool,
    ) -> Option<Maps> {
        if let Some(result) = self.finished.remove(&index) {
            return Some(result);
        }
        let position = self.order.position[index]?;
        let mut pixels = atlas.width * atlas.height;
        if pixels > ATLAS_PIXELS || self.receivers[index].indices.len() > RECEIVER_INDICES {
            return None;
        }
        // Intrinsic rasters are filled and read in receiver order. Other fields are
        // independent across layouts and can share the run's remaining capture allowance.
        let reservation = |index: usize, pixels: usize, remaining: usize| {
            let plan = fields.get(index)?;
            let plane_bytes = pixels * size_of::<[f64; 4]>();
            let count =
                (remaining / plane_bytes.max(1)).min(plan.capture.len() + plan.completing.len());
            if plan
                .capture
                .iter()
                .take(count)
                .any(|(field, _, _)| plan.intrinsic.contains_key(field))
            {
                return None;
            }
            Some(count * plane_bytes)
        };
        let first_budget = reservation(index, pixels, *capture_budget)?;
        let mut remaining = *capture_budget - first_budget;
        let mut jobs = vec![(index, atlas.clone(), first_budget)];
        for &next in &self.order.ordered[position + 1..] {
            if jobs.len() == self.threads
                || self.receivers[next].indices.len() > RECEIVER_INDICES
                || self.layouts.contains_key(&next)
                || self
                    .runtime
                    .holds(&self.order.layout_keys[next])
                    .unwrap_or(true)
                || cancelled()
            {
                break;
            }
            // Hand the prepared layout (including any error) back to its existing graph producer.
            let _timer = run.time(|stats| &mut stats.layout_seconds);
            let atlas = match prepare_receiver_layout(&self.receivers[next], self.request) {
                Ok(atlas) => atlas,
                Err(error) => {
                    self.layouts.insert(next, Err(error));
                    break;
                }
            };
            let size = atlas.width * atlas.height;
            let budget = reservation(next, size, remaining)
                .filter(|_| size <= ATLAS_PIXELS && pixels + size <= self.max_pixels);
            let Some(budget) = budget else {
                self.layouts
                    .insert(next, Ok(PreparedLayout::Sized(Box::new(atlas))));
                break;
            };
            let (atlas, bytes) = finish_receiver_layout(atlas);
            pixels += size;
            remaining -= budget;
            jobs.push((next, atlas.clone(), budget));
            self.layouts
                .insert(next, Ok(PreparedLayout::Ready(atlas, bytes)));
        }
        if jobs.len() < 2 {
            return None;
        }
        let _timer = run.time(|stats| &mut stats.atlas_batch_seconds);
        let job_run = run.batch_job();
        let count = jobs.len();
        let results = dispatch::authoring_tasks(
            jobs.into_iter(),
            |(index, atlas, mut budget), stopped| {
                // Nested jobs keep the ordinary row blocks and run them on this worker.
                let maps = bake_groups(
                    program,
                    inputs,
                    &atlas,
                    None,
                    self.threads,
                    compact,
                    [Groups::MAPS; 2],
                    None,
                    fields.get(index),
                    &[],
                    &mut budget,
                    &mut Default::default(),
                    &job_run,
                    stopped,
                );
                (index, maps, budget)
            },
            cancelled,
        );
        let Some(results) = results else {
            return Some(Err(Diagnostic::message(
                &self.request.entry,
                "Material authoring cancelled.",
            )));
        };
        run.record(|stats| stats.batched_receivers += count as u64);
        for (index, maps, unused_budget) in results {
            remaining += unused_budget;
            self.finished.insert(index, maps);
        }
        *capture_budget = remaining;
        self.finished.remove(&index)
    }
}
