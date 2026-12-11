//! Decode and bind the checked inputs of one receiver atlas.

use super::session::{
    decoded_assets, decoded_image, json, layout_node, receiver_layout, source_assets, source_nodes,
};
use super::{
    Artifact, Atlas, BakedReceiver, Bound, BoundPlanes, Diagnostic, LAYER_PLANES, PlaneNode,
    Request, RowSet, Session, StackContext, StackPlanes, bake_source_planes, baked_plane,
    decoded_plane, followed, layer_compute::LayerCompute, plane_components, plane_nodes, receiver,
    stack_sources,
};
use crate::{
    materialspec::program::{self, Inputs, Program},
    runtime::{dependencies::Plan, store::ContentKey},
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};
use superspec_types::material::shader::MaterialBakeOutput;

pub(super) struct ReceiverFields<'a> {
    pub(super) program: Arc<Program>,
    pub(super) inputs: Inputs,
    receiver: super::super::Receiver,
    request: &'a Request,
    layer: Option<&'a LayerCompute>,
    ordinary: BoundPlanes,
    plan: Plan,
    complete: BTreeMap<String, Arc<Artifact>>,
}

impl Session {
    pub(super) fn receiver_fields<'a>(
        &mut self,
        request: &'a Request,
        program: Arc<Program>,
        layer: Option<&'a LayerCompute>,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ReceiverFields<'a>, Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        let receiver = request
            .receivers
            .first()
            .cloned()
            .unwrap_or_else(|| receiver::swatch(request.domain));
        // The program, decoded images and atlas are the artifacts a build of this request
        // plans, under the same keys: whichever runs first decodes and lays out for both.
        let (mut nodes, image_bytes) = source_nodes(&program, request, assets).map_err(&fail)?;
        nodes.push(layout_node(0, &receiver, request));
        // Planes bound to the program's external inputs, as a build of the request binds them.
        let ordinary = if layer.is_some() {
            BoundPlanes::default()
        } else {
            self.bound_planes(
                &program,
                request,
                std::slice::from_ref(&receiver),
                assets,
                None,
                None,
            )?
        };
        let bound = layer.map_or(&ordinary, |layer| &layer.bound);
        let planes = &bound[0];
        let mut targets: Vec<String> = vec!["program".into(), "assets".into(), "layout/0".into()];
        let mut source_images: BTreeMap<String, Arc<[u8]>> = BTreeMap::new();
        plane_nodes(
            bound,
            0,
            assets,
            &mut nodes,
            &mut source_images,
            layer.is_some(),
        )
        .map_err(&fail)?;
        if layer.is_some() {
            targets.extend(
                nodes
                    .iter()
                    .filter(|node| node.id.starts_with("assets:"))
                    .map(|node| node.id.clone()),
            );
        } else {
            targets.extend(planes.iter().map(|(_, id)| id.clone()));
        }
        let plan = Plan::new(nodes, targets).map_err(|e| fail(e.to_string()))?;
        let mips = self.mips.clone();
        let complete = self
            .runtime
            .run(
                self.build_epoch(),
                &plan,
                cancelled,
                |node, dependencies, _| match node.id.as_str() {
                    "program" => Ok((Artifact::Program(program.clone()), program.retained_bytes())),
                    id if id.starts_with("image/") => {
                        let name = &id["image/".len()..];
                        decoded_image(
                            image_bytes
                                .get(name)
                                .unwrap_or_else(|| &source_images[name]),
                        )
                    }
                    id if id.starts_with("program:") => {
                        let program = &bound.sources[&id["program:".len()..]].program;
                        Ok((Artifact::Program(program.clone()), program.retained_bytes()))
                    }
                    id if id.starts_with("assets:") => source_assets(dependencies, &mips),
                    "assets" => decoded_assets(&image_bytes, dependencies, &mips),
                    "layout/0" => receiver_layout(&receiver, request),
                    id if id.starts_with("plane/0/") => {
                        let name = bound.nodes[id].name.as_str();
                        let Artifact::Receiver(atlas) = dependencies["mapping"].as_ref() else {
                            unreachable!()
                        };
                        match &bound.nodes[id].bound {
                            Bound::Seams { channel, overlays } => super::seam_plane_artifact(
                                *channel, overlays, name, atlas, None, cancelled,
                            ),
                            Bound::Asset(bytes) => {
                                let components = plane_components(&program, bound, name);
                                decoded_plane(components, name, bytes, atlas)
                            }
                            Bound::Material { material, value } => {
                                let Artifact::Inputs(decoded) =
                                    dependencies["source-assets"].as_ref()
                                else {
                                    unreachable!()
                                };
                                let mut baked = bake_source_planes(
                                    &bound.sources[material],
                                    decoded,
                                    atlas,
                                    &[(name, value.as_str())],
                                    None,
                                    cancelled,
                                )
                                .map_err(|error| error.message)?;
                                let plane = baked_plane(&program, name, baked.remove(0))?;
                                let bytes = plane.bytes();
                                Ok((Artifact::Material(plane), bytes))
                            }
                        }
                    }
                    _ => Ok((Artifact::Source, node.inputs.len())),
                },
            )
            .map_err(&fail)?;
        let Artifact::Inputs(decoded) = complete["assets"].as_ref() else {
            unreachable!()
        };
        let inputs = Inputs {
            parameters: request.parameters.clone(),
            seed: request.seed,
            images: decoded.images.clone(),
            edges: request.edges.clone(),
            features: Vec::new(),
            mips: decoded.mips.clone(),
            render: None,
        };
        Ok(ReceiverFields {
            program,
            inputs,
            receiver,
            request,
            layer,
            ordinary,
            plan,
            complete,
        })
    }
}

impl ReceiverFields<'_> {
    pub(super) fn atlas(&self) -> &Atlas {
        let Artifact::Receiver(atlas) = self.complete["layout/0"].as_ref() else {
            unreachable!("a planned atlas")
        };
        atlas
    }

    fn bound(&self) -> &BoundPlanes {
        self.layer.map_or(&self.ordinary, |layer| &layer.bound)
    }

    pub(super) fn bindings(&self) -> &[(String, String)] {
        &self.bound()[0]
    }

    pub(super) fn key(&self, id: &str) -> ContentKey {
        self.plan.key(id).expect("a planned field dependency")
    }

    pub(super) fn atlas_key(&self) -> String {
        super::share::format_key(&self.key("layout/0"))
    }

    pub(super) fn sample_key(&self, output: MaterialBakeOutput) -> String {
        let mut digest = Sha256::new();
        digest.update(b"material-compute-samples-v1");
        for id in ["layout/0", "program", "assets"] {
            digest.update(self.key(id));
        }
        for (_, id) in self.bindings() {
            digest.update(self.key(id));
        }
        digest.update(json(&(
            output,
            &self.request.parameters,
            self.request.seed,
            &self.request.edges,
            self.layer.map(|layer| &layer.follow),
        )));
        super::share::format_key(&digest.finalize().into())
    }

    pub(super) fn named_override(&self) -> Result<Option<program::NamedFeatures>, Vec<Diagnostic>> {
        self.layer
            .filter(|layer| !layer.follow.is_empty())
            .map(|layer| {
                let features = self
                    .request
                    .features
                    .get(&self.receiver.id)
                    .map_or(&[][..], Vec::as_slice);
                followed(features, &layer.follow)
                    .map_err(|message| vec![Diagnostic::message(&self.request.entry, message)])
            })
            .transpose()
    }

    pub(super) fn layer_planes(
        &self,
        session: &Session,
        wanted: &[String],
        only: Option<&RowSet>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<StackPlanes, Vec<Diagnostic>> {
        let fail = |message: String| vec![Diagnostic::message(&self.request.entry, message)];
        let mut stack = StackPlanes {
            keep: self.layer.is_some() && only.is_none(),
            ..StackPlanes::default()
        };
        if let Some(layer) = self.layer {
            for id in layer.bound.nodes.keys().filter(|id| PlaneNode::layered(id)) {
                let key = self.key(id);
                let retained = session
                    .runtime
                    .lookup(LAYER_PLANES, &key)
                    .map_err(|error| fail(error.into()))?;
                if let Some(Artifact::Material(plane)) = retained.as_deref() {
                    stack.made.insert(id.clone(), plane.clone());
                }
            }
            let context = StackContext {
                planes: &layer.bound,
                compiled: &self.program,
                request: self.request,
                receivers: std::slice::from_ref(&self.receiver),
                threads: self.request.profile.threads(),
            };
            context
                .make(
                    &mut stack,
                    0,
                    self.atlas(),
                    &stack_sources(&self.complete, "assets:"),
                    wanted,
                    only,
                    cancelled,
                )
                .map_err(|error| vec![error])?;
        }
        Ok(stack)
    }

    pub(super) fn externals<'a>(&'a self, stack: &'a StackPlanes) -> Vec<&'a program::Plane> {
        self.bindings()
            .iter()
            .filter_map(|(_, id)| {
                let baked = if self.layer.is_some() {
                    stack.made.get(id)?.as_ref()
                } else if let Artifact::Material(baked) = self.complete[id].as_ref() {
                    baked.as_ref()
                } else {
                    return None;
                };
                match baked {
                    BakedReceiver::Plane(plane) => Some(plane),
                    _ => None,
                }
            })
            .collect()
    }
}
