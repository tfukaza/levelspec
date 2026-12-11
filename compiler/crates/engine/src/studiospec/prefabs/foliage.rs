//! TreeSpec contributes an ordinary foliage placement before collision and visual compilation.
use serde::Deserialize;
use superspec_aml::architecture::{Node, Value};
use superspec_model::prefab::Component;
use superspec_types::{
    asset::{ImportBase, resolve},
    diagnostic::Diagnostic,
};

pub(super) const KIND: &str = "treespec.plant";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Plant {
    src: String,
    width: Option<f64>,
    depth: Option<f64>,
}

pub(super) fn lower(owner: &str, node: &Node, component: &Component) -> Result<Node, Diagnostic> {
    let fail = |message: String| {
        node.fail(
            "AML_PREFAB",
            format!("{}/{}: {message}", node.id, component.id),
        )
    };
    let plant = Plant::deserialize(serde_json::Value::Object(component.config.clone()))
        .map_err(|error| fail(error.to_string()))?;
    let key = resolve(owner, &plant.src, ImportBase::Owner)
        .filter(|key| key.ends_with(".tree.json") || key.ends_with(".grass.json"))
        .ok_or_else(|| fail(format!("Invalid TreeSpec source {}.", plant.src)))?;
    let mut output = super::child(node, "foliage", format!("{}/{}", node.id, component.id));
    if key.ends_with(".grass.json") {
        for (name, value) in [("width", plant.width), ("depth", plant.depth)] {
            let meters = value
                .filter(|v| v.is_finite() && *v > 0.)
                .ok_or_else(|| fail(format!("Grass requires a positive {name} in metres.")))?;
            output.attributes.insert(name.into(), Value::Number(meters));
        }
    } else if plant.width.is_some() || plant.depth.is_some() {
        return Err(fail("Width and depth describe a grass patch.".into()));
    }
    output.attributes.insert("src".into(), Value::Text(key));
    Ok(output)
}
