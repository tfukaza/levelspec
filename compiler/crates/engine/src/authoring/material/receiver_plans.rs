//! Bounded plans for independent publication receivers sharing one material assignment.

use crate::authoring::{Receiver, receiver::MAX_RECEIVER_INDICES};
use crate::runtime::dependencies::{ContentKey, GraphError, InputProjection, Node, Plan, PlanSize};
use std::collections::BTreeMap;

const MAX_PLAN_RECEIVERS: usize = 256;
const RECEIVER_ALLOWANCE: &str = "Selected receivers exceed the authoring triangle allowance.";

#[derive(Clone, Copy, Default)]
struct ReceiverSize {
    count: usize,
    indices: usize,
}

impl ReceiverSize {
    fn one(receiver: &Receiver) -> Self {
        Self {
            count: 1,
            indices: receiver.indices.len(),
        }
    }

    fn plus(self, other: Self) -> Self {
        Self {
            count: self.count.saturating_add(other.count),
            indices: self.indices.saturating_add(other.indices),
        }
    }

    fn fits(self) -> bool {
        self.count <= MAX_PLAN_RECEIVERS && self.indices <= MAX_RECEIVER_INDICES
    }
}

/// Receiver work stays attached to the same numbered layout, bake and plane nodes in each plan.
pub(super) struct ReceiverWork<'a> {
    receivers: &'a [Receiver],
    total: ReceiverSize,
    partition: bool,
}

impl<'a> ReceiverWork<'a> {
    pub(super) fn new(receivers: &'a [Receiver], partition: bool) -> Result<Self, String> {
        let mut total = ReceiverSize::default();
        for receiver in receivers {
            let size = ReceiverSize::one(receiver);
            if partition && !size.fits() {
                return Err(format!(
                    "Receiver '{}' exceeds the authoring triangle allowance ({} indices, maximum {MAX_RECEIVER_INDICES}).",
                    receiver.id, size.indices
                ));
            }
            total = total.plus(size);
        }
        if !partition && !total.fits() {
            return Err(RECEIVER_ALLOWANCE.into());
        }
        Ok(Self {
            receivers,
            total,
            partition,
        })
    }

    fn size(&self, id: &str) -> ReceiverSize {
        let index: usize = id.parse().expect("numbered receiver node");
        ReceiverSize::one(&self.receivers[index])
    }
}

#[derive(Default)]
struct Graph {
    nodes: Vec<Node>,
    targets: Vec<String>,
}

impl Graph {
    fn measure(&self) -> PlanSize {
        PlanSize::measure(&self.nodes, &self.targets)
    }

    fn with_shared(
        self,
        shared: &Self,
        projection: &InputProjection<'_>,
    ) -> Result<Plan, GraphError> {
        let nodes = shared.nodes.iter().cloned().chain(self.nodes).collect();
        let targets = shared.targets.iter().cloned().chain(self.targets).collect();
        Plan::projected(nodes, targets, projection)
    }
}

fn receiver(id: &str) -> Option<&str> {
    let (family, rest) = id.split_once('/')?;
    matches!(family, "layout" | "bake" | "plane").then(|| rest.split('/').next().unwrap())
}

pub(super) struct ReceiverPlans(Vec<Plan>);

impl ReceiverPlans {
    pub(super) fn new(
        nodes: Vec<Node>,
        targets: Vec<String>,
        work: &ReceiverWork<'_>,
    ) -> Result<Self, GraphError> {
        Self::projected(nodes, targets, work, &|_, _| None)
    }

    pub(super) fn projected(
        nodes: Vec<Node>,
        targets: Vec<String>,
        work: &ReceiverWork<'_>,
        projection: &InputProjection<'_>,
    ) -> Result<Self, GraphError> {
        if !work.partition
            || work.total.fits() && PlanSize::measure(&nodes, &targets).check().is_ok()
        {
            return Plan::projected(nodes, targets, projection).map(|plan| Self(vec![plan]));
        }

        let mut shared = Graph::default();
        let mut receivers = BTreeMap::<String, Graph>::new();
        for node in nodes {
            match receiver(&node.id) {
                Some(id) => receivers.entry(id.into()).or_default().nodes.push(node),
                None => shared.nodes.push(node),
            }
        }
        for target in targets {
            match receiver(&target) {
                Some(id) => receivers.entry(id.into()).or_default().targets.push(target),
                None => shared.targets.push(target),
            }
        }

        let base = shared.measure();
        base.check()?;
        let mut graph_size = base;
        let mut receiver_size = ReceiverSize::default();
        let mut batch = Graph::default();
        let mut plans = Vec::new();
        // The path order matches the ordinary plan's receiver IDs. A complete
        // receiver, including all its planes, belongs to exactly one batch.
        for (id, receiver) in receivers {
            let next = receiver.measure();
            let geometry = work.size(&id);
            if !receiver_size.plus(geometry).fits() || graph_size.plus(next).check().is_err() {
                base.plus(next).check()?;
                plans.push(batch.with_shared(&shared, projection)?);
                batch = Graph::default();
                graph_size = base;
                receiver_size = ReceiverSize::default();
            }
            graph_size = graph_size.plus(next);
            receiver_size = receiver_size.plus(geometry);
            batch.nodes.extend(receiver.nodes);
            batch.targets.extend(receiver.targets);
        }
        plans.push(batch.with_shared(&shared, projection)?);
        Ok(Self(plans))
    }

    pub(super) fn key(&self, id: &str) -> Option<ContentKey> {
        self.0.iter().find_map(|plan| plan.key(id))
    }

    pub(super) fn plans(&self) -> &[Plan] {
        &self.0
    }

    pub(super) fn scope_gpu_maps(&mut self, fingerprint: &str) -> BTreeMap<ContentKey, ContentKey> {
        let mut cpu_keys = BTreeMap::new();
        for plan in &mut self.0 {
            let ids: Vec<_> = plan
                .ordered_ids()
                .iter()
                .filter(|id| {
                    id.strip_prefix("bake/")
                        .is_some_and(|receiver| receiver.contains('/'))
                })
                .cloned()
                .collect();
            for id in ids {
                let (cpu, gpu) = plan
                    .scope_terminal(&id, fingerprint.as_bytes())
                    .expect("planned material output");
                cpu_keys.insert(gpu, cpu);
            }
        }
        cpu_keys
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        authoring::{
            material::session::{dependency, node},
            receiver::swatch,
        },
        runtime::dependencies::{PlanCapacity, Runtime},
    };
    use std::cell::Cell;

    #[test]
    fn publication_graphs_keep_receiver_keys_and_reuse_shared_producers() {
        let shared = node("assets".into(), "shared", vec![40], vec![]);
        let receiver = |index| {
            let mut nodes = (0..1400)
                .map(|plane| {
                    node(
                        format!("plane/{index}/{plane}"),
                        "plane",
                        vec![index],
                        vec![dependency("assets", "assets")],
                    )
                })
                .collect::<Vec<_>>();
            let target = format!("bake/{index}/color");
            nodes.push(node(
                target.clone(),
                "color",
                vec![1],
                vec![dependency("plane", format!("plane/{index}/1399"))],
            ));
            (nodes, target)
        };
        let parts = [0, 2, 10].map(receiver);
        let nodes = std::iter::once(shared.clone())
            .chain(parts.iter().flat_map(|(nodes, _)| nodes.iter().cloned()))
            .collect::<Vec<_>>();
        let targets = parts
            .iter()
            .map(|(_, target)| target.clone())
            .collect::<Vec<_>>();
        let receivers = vec![swatch([1.; 2]); 11];
        let interactive = ReceiverWork::new(&receivers, false).unwrap();
        let offline = ReceiverWork::new(&receivers, true).unwrap();
        assert_eq!(
            PlanSize::measure(&nodes, &targets).check(),
            Err(PlanCapacity::Count)
        );
        assert_eq!(
            ReceiverPlans::new(nodes.clone(), targets.clone(), &interactive)
                .err()
                .unwrap()
                .message,
            "Build graph exceeds its node/target allowance."
        );
        let plans = ReceiverPlans::new(nodes, targets, &offline).unwrap();
        assert_eq!(plans.plans().len(), 2);
        for (mut nodes, target) in parts {
            nodes.push(shared.clone());
            let independent = Plan::new(nodes, vec![target.clone()]).unwrap();
            assert_eq!(plans.key(&target), independent.key(&target));
        }

        let runs = Cell::new(0);
        let produced = Runtime::new(1)
            .run_plans(1, plans.plans(), &|| false, |node, inputs, _| {
                if node.id == "assets" {
                    runs.set(runs.get() + 1);
                }
                Ok((
                    node.inputs[0] + inputs.values().map(|value| **value).sum::<u8>(),
                    2,
                ))
            })
            .unwrap();
        assert_eq!(
            runs.get(),
            1,
            "an evicted shared input is reused within the build"
        );
        assert_eq!(*produced["bake/0/color"], 41);
        assert_eq!(*produced["bake/2/color"], 43);
        assert_eq!(*produced["bake/10/color"], 51);

        let stop = Cell::new(false);
        let cancelled =
            Runtime::new(1).run_plans(1, plans.plans(), &|| stop.get(), |node, _, _| {
                stop.set(node.id == "bake/0/color");
                Ok((0, 2))
            });
        assert_eq!(cancelled.unwrap_err(), "Build cancelled or superseded.");
    }

    #[test]
    fn publications_batch_receivers_at_the_interactive_index_and_count_limits() {
        let small = swatch([1.; 2]);
        let mut large = small.clone();
        large.indices.resize(98_304 - small.indices.len(), 0);
        let receivers = [large.clone(), small.clone(), small.clone()];
        let make_plans = |receivers: &[Receiver], offline| {
            let work = ReceiverWork::new(receivers, offline)?;
            let targets: Vec<_> = (0..receivers.len())
                .map(|i| format!("layout/{i}"))
                .collect();
            let nodes = targets
                .iter()
                .map(|id| node(id.clone(), "layout", id.as_bytes().to_vec(), vec![]))
                .collect();
            ReceiverPlans::new(nodes, targets, &work).map_err(|error| error.message)
        };

        let normal = make_plans(&receivers[..2], false).unwrap();
        assert_eq!(normal.plans().len(), 1);
        assert_eq!(
            make_plans(&receivers, false).err().unwrap(),
            RECEIVER_ALLOWANCE
        );
        let publication = make_plans(&receivers, true).unwrap();
        assert_eq!(publication.plans().len(), 2);
        assert_eq!(
            publication.plans()[0].key("layout/1"),
            normal.key("layout/1")
        );
        assert!(publication.plans()[0].key("layout/2").is_none());
        assert!(publication.plans()[1].key("layout/2").is_some());

        let many = vec![small; 257];
        let normal = make_plans(&many[..256], false).unwrap();
        assert_eq!(normal.plans().len(), 1);
        assert_eq!(make_plans(&many, false).err().unwrap(), RECEIVER_ALLOWANCE);
        let publication = make_plans(&many, true).unwrap();
        assert_eq!(publication.plans().len(), 2);
        for i in 0..256 {
            let id = format!("layout/{i}");
            assert_eq!(publication.key(&id), normal.key(&id));
        }

        large.id = "authored-roof".into();
        large.indices.resize(98_307, 0);
        assert_eq!(
            make_plans(&[large], true).err().unwrap(),
            "Receiver 'authored-roof' exceeds the authoring triangle allowance (98307 indices, maximum 98304)."
        );
    }
}
