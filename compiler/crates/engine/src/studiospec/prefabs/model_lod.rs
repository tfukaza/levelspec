use serde::Deserialize;
use std::collections::BTreeSet;
use superspec_aml::architecture::{Node, Value};
use superspec_model::prefab::{Component, Object};
use superspec_types::diagnostic::Diagnostic;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lod {
    near: Vec<String>,
    far: String,
    distance: f64,
    terminal: Option<bool>,
}

pub(super) fn declaration(
    host: &Node,
    object: &Object,
    component: &Component,
) -> Result<Node, Diagnostic> {
    let fail = |message: String| host.fail("AML_PREFAB", format!("{}: {message}", component.id));
    let lod = Lod::deserialize(serde_json::Value::Object(component.config.clone()))
        .map_err(|error| fail(error.to_string()))?;
    if !(lod.distance > 0. && lod.distance <= 1e6)
        || lod.near.is_empty()
        || lod.near.iter().collect::<BTreeSet<_>>().len() != lod.near.len()
        || lod.near.contains(&lod.far)
    {
        return Err(fail(
            "Expected distinct near and far models and a positive distance in metres.".into(),
        ));
    }
    let model = |id: &str| -> Result<String, Diagnostic> {
        let child = object
            .children
            .iter()
            .find(|child| child.id == id)
            .ok_or_else(|| fail(format!("Unknown LOD child {id}.")))?;
        if !child.children.is_empty()
            || child.components.len() != 1
            || child.components[0].kind != "render.model"
        {
            return Err(fail(format!(
                "LOD child {id} must be one fixed render.model."
            )));
        }
        let path = format!("{}/{id}/{}", host.id, child.components[0].id);
        if path.contains(char::is_whitespace) {
            return Err(fail("LOD references cannot contain whitespace.".into()));
        }
        Ok(path)
    };
    let near = lod
        .near
        .iter()
        .map(|id| model(id))
        .collect::<Result<Vec<_>, _>>()?;
    let mut group = super::child(
        host,
        "assembly-lod",
        format!("{}/{}", host.id, component.id),
    );
    group
        .attributes
        .insert("host".into(), Value::Text(host.id.clone()));
    group
        .attributes
        .insert("covers".into(), Value::Text(near.join(" ")));
    group.attributes.insert(
        "building-terminal-lod".into(),
        Value::Boolean(lod.terminal.unwrap_or(true)),
    );
    let mut level = super::child(host, "lod", String::new());
    level
        .attributes
        .insert("distance".into(), Value::Number(lod.distance));
    level
        .attributes
        .insert("parts".into(), Value::Text(model(&lod.far)?));
    group.children.push(level);
    Ok(group)
}
