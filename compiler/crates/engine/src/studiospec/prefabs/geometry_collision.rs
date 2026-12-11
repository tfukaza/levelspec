use serde::Deserialize;
use superspec_aml::architecture::{Node, Value};
use superspec_model::prefab::Component;
use superspec_types::{
    asset::{ImportBase, resolve},
    diagnostic::Diagnostic,
};

pub(super) const KIND: &str = "collision.geometry";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    src: String,
    enabled: Option<bool>,
    #[serde(default)]
    parameters: crate::geometry_recipes::definition::Values,
}

pub(super) fn placement(
    owner: &str,
    object: &Node,
    component: &Component,
    mutable: bool,
) -> Result<Option<Node>, Diagnostic> {
    let id = format!("{}/{}", object.id, component.id);
    let fail = |message: String| object.fail("AML_PREFAB", format!("{id}: {message}"));
    let config = Source::deserialize(serde_json::Value::Object(component.config.clone()))
        .map_err(|error| fail(error.to_string()))?;
    if config.enabled == Some(false) {
        return Ok(None);
    }
    if mutable {
        return Err(fail(
            "Baked geometry collision requires a fixed transform.".into(),
        ));
    }
    let src = resolve(owner, &config.src, ImportBase::Owner)
        .filter(|key| key.ends_with(".geometry.json"))
        .ok_or_else(|| {
            fail(format!(
                "Expected a .geometry.json source, received {}.",
                config.src
            ))
        })?;
    let parameters = serde_json::to_string(&config.parameters).map_err(|e| fail(e.to_string()))?;
    let mut node = super::child(object, KIND, id);
    node.attributes.insert("src".into(), Value::Text(src));
    node.attributes
        .insert("parameters".into(), Value::Text(parameters));
    node.attributes
        .insert("visible".into(), Value::Boolean(false));
    node.attributes
        .insert("collidable".into(), Value::Boolean(true));
    Ok(Some(node))
}
