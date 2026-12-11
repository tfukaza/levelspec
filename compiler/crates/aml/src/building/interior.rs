//! Authored ground-floor layout inputs owned by a building.
use super::{components, number, read_loop};
use crate::{
    architecture::{Node, Value, quantize},
    diagnostic::Diagnostic,
    extensions::Element,
    source::{AmlSource, valid_id},
};

const CODE: &str = "AML_BUILDING_INTERIOR";
const EXTERIOR: &str = "exterior";

fn required(node: &Node, key: &str) -> Result<(), Diagnostic> {
    if !node.attributes.contains_key(key) {
        return Err(node.fail(CODE, format!("<{}> requires {key}.", node.kind)));
    }
    Ok(())
}

fn text(raw: &str) -> Value {
    Value::Text(raw.into())
}

fn blank_node(element: Element<'_, '_>, source: &AmlSource<'_>) -> Node {
    Node {
        kind: element.tag_name().name().into(),
        id: element.attribute("id").unwrap_or_default().into(),
        source: source.location(element),
        attributes: Default::default(),
        children: Vec::new(),
    }
}

fn member(element: Element<'_, '_>, source: &AmlSource<'_>) -> Result<Node, Diagnostic> {
    let mut node = blank_node(element, source);
    let kind = node.kind.as_str();
    if !matches!(kind, "room" | "join" | "door" | "window") {
        return Err(node.fail(
            CODE,
            "An interior accepts rooms, joins, doors, and windows.",
        ));
    }
    if !valid_id(&node.id) || node.id == EXTERIOR {
        return Err(node.fail(
            CODE,
            "An interior member needs a local ID other than exterior.",
        ));
    }
    if element.children().any(|child| {
        child.is_element() || child.is_text() && child.text().is_some_and(|t| !t.trim().is_empty())
    }) {
        return Err(node.fail(CODE, format!("<{kind}> cannot contain children or text.")));
    }
    for attribute in element.attributes() {
        let (key, raw) = (attribute.name(), attribute.value());
        let invalid = || node.fail(CODE, format!("Invalid {key} on interior <{kind}>."));
        let value = match (kind, key) {
            (_, "id") => continue,
            ("room", "role") if matches!(raw, "lobby" | "commons") => text(raw),
            ("room", "footprint") => Value::PlanPoints(read_loop(raw).ok_or_else(invalid)?),
            ("room", "ceiling-height") | ("door" | "window", "width" | "height") => Value::Number(
                number(raw)
                    .map(quantize)
                    .filter(|value| *value > 0.)
                    .ok_or_else(invalid)?,
            ),
            ("join" | "door" | "window", "from" | "to") if valid_id(raw) => text(raw),
            ("door" | "window", "slot") if valid_id(raw) => text(raw),
            ("door" | "window", "at") => Value::Vector(
                components(raw)
                    .map(|component| number(component).map(quantize))
                    .collect::<Option<Vec<_>>>()
                    .filter(|points| points.len() == 2)
                    .ok_or_else(invalid)?,
            ),
            ("window", "sill") => Value::Number(
                number(raw)
                    .filter(|value| *value >= 0.)
                    .map(quantize)
                    .ok_or_else(invalid)?,
            ),
            ("door", "open") if matches!(raw, "true" | "false") => Value::Boolean(raw == "true"),
            _ => return Err(invalid()),
        };
        node.attributes.insert(key.into(), value);
    }
    if kind == "room" {
        required(&node, "role")?;
        required(&node, "footprint")?;
        return Ok(node);
    }

    required(&node, "from")?;
    required(&node, "to")?;
    let from = node.text("from").unwrap_or_default();
    let to = node.text("to").unwrap_or_default();
    if from == to {
        return Err(node.fail(CODE, "The from and to sides must be different."));
    }
    let exterior = from == EXTERIOR || to == EXTERIOR;
    if kind == "join" {
        if exterior {
            return Err(node.fail(CODE, "An open-plan join connects two rooms."));
        }
    } else if exterior {
        required(&node, "slot")?;
        if ["at", "width", "height", "sill"]
            .iter()
            .any(|key| node.attributes.contains_key(*key))
        {
            return Err(node.fail(CODE, "A façade slot supplies the opening dimensions."));
        }
    } else {
        if node.attributes.contains_key("slot") {
            return Err(node.fail(CODE, "Use an exterior side with a façade slot."));
        }
        for key in ["at", "width", "height"] {
            required(&node, key)?;
        }
        if kind == "window" {
            required(&node, "sill")?;
        }
    }
    Ok(node)
}

pub(crate) fn read(element: Element<'_, '_>, source: &AmlSource<'_>) -> Result<Node, Diagnostic> {
    let mut node = blank_node(element, source);
    let theme = element.attribute("theme");
    if element.attribute("storey") != Some("ground")
        || !matches!(theme, Some("graphic-pop" | "sculpted-white" | "blue-glass"))
    {
        return Err(node.fail(
            CODE,
            "Use storey=\"ground\" with theme=\"graphic-pop\", \"sculpted-white\", or \"blue-glass\".",
        ));
    }
    node.attributes.insert("storey".into(), text("ground"));
    node.attributes.insert("theme".into(), text(theme.unwrap()));
    for attribute in element.attributes() {
        match (attribute.name(), attribute.value()) {
            ("storey" | "theme", _) => {}
            ("casework-display", "klali") if theme == Some("graphic-pop") => {
                node.attributes
                    .insert("casework-display".into(), text("klali"));
            }
            (key, _) => return Err(node.fail(CODE, format!("Invalid {key} on interior."))),
        }
    }
    for child in element.children() {
        if child.is_element() {
            node.children.push(member(child, source)?);
        } else if child.is_text() && child.text().is_some_and(|t| !t.trim().is_empty()) {
            return Err(node.fail(CODE, "Unexpected text in the interior layout."));
        }
    }
    if !node.children.iter().any(|child| child.kind == "room") {
        return Err(node.fail(CODE, "An interior needs at least one room."));
    }
    Ok(node)
}
