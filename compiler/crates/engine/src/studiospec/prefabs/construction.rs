use serde::Deserialize;
use superspec_aml::architecture::{Node, Value};
use superspec_model::prefab::{Component, Construction};
use superspec_types::diagnostic::Diagnostic;

/// Attach an authored floorplan to its build component while retaining the original AML spans.
pub(super) fn attach_interior(
    placement: &mut Node,
    root: &mut Node,
    prefab: &superspec_model::prefab::Object,
) -> Result<(), Diagnostic> {
    let mut receivers = prefab.components.iter().filter(|c| {
        c.kind == superspec_model::prefab::CONSTRUCTION
            && c.config
                .get("settings")
                .and_then(|s| s.get("generator"))
                .and_then(|v| v.as_str())
                == Some("framed-floorplan")
    });
    let Some(receiver) = receivers.next().filter(|_| receivers.next().is_none()) else {
        return Err(placement.children[0].fail(
            "AML_INTERIOR",
            "This prefab needs exactly one fitted floorplan component to receive its interior.",
        ));
    };
    let id = format!("{}/{}", root.id, receiver.id);
    let target = root
        .children
        .iter_mut()
        .find(|n| n.id == id)
        .expect("construction component was expanded");
    target.children.append(&mut placement.children);
    Ok(())
}

/// Route a procedural object through the same AML parameter admission as an authored structure.
pub(super) fn placement(
    owner: &str,
    object: &Node,
    component: &Component,
    moving: bool,
) -> Result<Node, Diagnostic> {
    let fail = |message: String| {
        object.fail(
            "AML_PREFAB",
            format!("{}/{}: {message}", object.id, component.id),
        )
    };
    if moving {
        return Err(fail(
            "A baked construction component requires a fixed transform.".into(),
        ));
    }
    let config = Construction::deserialize(serde_json::Value::Object(component.config.clone()))
        .map_err(|error| fail(error.to_string()))?;
    let kind = config
        .settings
        .get("input")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    if !matches!(kind, "building" | "floor") {
        return Err(fail(
            "A composition profile belongs on the AML level or section.".into(),
        ));
    }
    let mut xml = format!("<architecture version=\"1\" id=\"scene\"><{kind} id=\"structure\"");
    for (key, value) in config.parameters {
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
            || matches!(
                key.as_str(),
                "src" | "id" | "position" | "rotation" | "scale" | "frame"
            )
        {
            return Err(fail(format!("Invalid construction parameter {key}.")));
        }
        let text = match value {
            serde_json::Value::String(s) => s,
            serde_json::Value::Number(n) => n.to_string(),
            serde_json::Value::Bool(b) => b.to_string(),
            _ => return Err(fail(format!("{key} requires an AML attribute value."))),
        };
        let escaped = text
            .replace('&', "&amp;")
            .replace('"', "&quot;")
            .replace('<', "&lt;");
        xml.push_str(&format!(" {key}=\"{escaped}\""));
    }
    xml.push_str("/></architecture>");
    let mut document =
        superspec_aml::architecture::parse(&xml).map_err(|e| fail(e.message.to_string()))?;
    let mut child = document.elements.remove(0);
    child.id = format!("{}/{}", object.id, component.id);
    if config.settings.get("generator").and_then(|v| v.as_str()) == Some("framed-floorplan") {
        // Room, portal and material hosts are referenced by other AML scene elements.
        let owner = object.id.strip_suffix("/__root").unwrap_or(&object.id);
        child
            .attributes
            .insert("floorplan-owner".into(), Value::Text(owner.to_owned()));
    }
    child.source = object.source.clone();
    // The dispatcher uses this path as the base for relative sub-assets. An inline
    // prefab belongs to the AML project root and supplies its own settings.
    let src = if owner.is_empty() {
        "inline.prefab.json"
    } else {
        owner
    };
    child
        .attributes
        .insert("src".into(), Value::Text(src.to_owned()));
    child.attributes.insert(
        "construction-config".into(),
        Value::Text(serde_json::Value::Object(config.settings).to_string()),
    );
    Ok(child)
}
