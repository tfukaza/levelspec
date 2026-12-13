//! Feed prefab model components into the shared prototype and material composition stage.
use serde::Deserialize;
use serde_json::{Map, Value as Json};
use std::collections::BTreeMap;
use superspec_aml::architecture::{Node, Value};
use superspec_model::prefab::Component;
use superspec_types::{
    asset::{ImportBase, resolve},
    diagnostic::Diagnostic,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Repeat {
    count: usize,
    step: [f64; 3],
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Segment {
    to: [f64; 2],
    controls: Option<[[f64; 2]; 2]>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Guide {
    start: [f64; 2],
    closed: bool,
    segments: Vec<Segment>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Model {
    guide: Option<Guide>,
    lighting: Option<String>,
    src: String,
    #[serde(default)]
    parameters: Map<String, Json>,
    #[serde(default, rename = "localBatch")]
    local_batch: bool,
    repeat: Option<Repeat>,
}

pub(super) fn placement(
    owner: &str,
    object: &Node,
    component: &Component,
    mutable: bool,
) -> Result<(Node, usize, Option<Node>), Diagnostic> {
    let fail = |detail: String| {
        object.fail(
            "AML_PREFAB",
            format!("{}/{}: {detail}", object.id, component.id),
        )
    };
    let model = Model::deserialize(Json::Object(component.config.clone()))
        .map_err(|e| fail(e.to_string()))?;
    let src = resolve(owner, &model.src, ImportBase::Owner)
        .ok_or_else(|| fail(format!("Invalid model source {}", model.src)))?;
    let mut attributes = BTreeMap::from([
        ("src".into(), Value::Text(src)),
        ("studiospec-model".into(), Value::Boolean(true)),
    ]);
    if let Some(mode) = model.lighting {
        if mode != "probes" && mode != "surface" {
            return Err(fail("Invalid model lighting mode.".into()));
        }
        attributes.insert("baked-lighting".into(), Value::Text(mode));
    }
    if model.local_batch && !mutable {
        attributes.insert("building-local-batch".into(), Value::Boolean(true));
    }
    if mutable {
        attributes.insert("dynamic".into(), Value::Boolean(true));
        attributes.insert("batch".into(), Value::Text("separate".into()));
        attributes.insert("baked-lighting".into(), Value::Text("probes".into()));
    }
    if !model.parameters.is_empty() {
        attributes.insert(
            "parameters".into(),
            Value::Text(Json::Object(model.parameters).to_string()),
        );
    }
    let mut count = 1;
    if let Some(repeat) = model.repeat {
        if repeat.count == 0
            || repeat.count > crate::budgets::limits().expanded_elements
            || repeat.step == [0.; 3]
        {
            return Err(fail(
                "Model repeat count exceeds the placement range.".into(),
            ));
        }
        count = repeat.count;
        attributes.insert("building-repeat-count".into(), Value::Number(count as f64));
        attributes.insert(
            "building-repeat-step".into(),
            Value::Vector(repeat.step.to_vec()),
        );
    }
    let mut path = None;
    if let Some(guide) = model.guide {
        if guide.segments.is_empty()
            || guide.segments.len() > 4096
            || guide.closed && guide.segments.last().unwrap().to != guide.start
        {
            return Err(fail("Invalid model guide or open seam.".into()));
        }
        let id = format!("{}/{}/guide", object.id, component.id);
        let point = |[x, y]: [f64; 2]| [x, y, 0.];
        let mut declaration = super::child(object, "path", id.clone());
        declaration
            .attributes
            .insert("points".into(), Value::Points(vec![point(guide.start)]));
        declaration
            .attributes
            .insert("closed".into(), Value::Boolean(guide.closed));
        for segment in guide.segments {
            let kind = if segment.controls.is_some() {
                "cubic"
            } else {
                "line"
            };
            let mut node = super::child(object, kind, String::new());
            node.attributes
                .insert("to".into(), Value::Vector(point(segment.to).to_vec()));
            if let Some(controls) = segment.controls {
                node.attributes.insert(
                    "controls".into(),
                    Value::Points(controls.map(point).to_vec()),
                );
            }
            declaration.children.push(node);
        }
        attributes.insert("path".into(), Value::Text(id));
        path = Some(declaration);
    }
    Ok((
        Node {
            kind: "visual-item".into(),
            id: format!("{}/{}", object.id, component.id),
            source: object.source.clone(),
            attributes,
            children: Vec::new(),
        },
        count,
        path,
    ))
}
