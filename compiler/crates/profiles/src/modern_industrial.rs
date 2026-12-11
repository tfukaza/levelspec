//! Authored parameters for the shipped Modern Industrial building kits.
use superspec_aml::{
    architecture::{Document, Node, Value, quantize},
    diagnostic::Diagnostic,
    extensions::{Check, Element, Extension, Tag},
    source::{AmlSource, valid_id},
};

pub static EXTENSION: Extension = Extension {
    id: "modern-industrial",
    version: 1,
    aml_versions: &[1],
    tags: &[Tag {
        name: "industrial-building",
        parent: "architecture",
        selector: None,
    }],
    decode: read_legacy,
    checks: &[Check {
        id: "industrial-building-theme",
        run: check,
    }],
};

fn check(document: &Document) -> Result<(), Diagnostic> {
    let enabled = document
        .root
        .text("theme")
        .and_then(crate::standard_theme)
        .is_some_and(|theme| theme.industrial_buildings);
    for node in &document.root.children {
        if !enabled && node.kind == "industrial-building" {
            return Err(node.fail(
                "AML_THEME",
                "<industrial-building> requires the modern-industrial or modern-industrial-photographic theme.",
            ));
        }
    }
    Ok(())
}

fn read_legacy(element: Element<'_, '_>, source: &AmlSource<'_>) -> Result<Node, Diagnostic> {
    let mut node = Node {
        kind: "industrial-building".into(),
        id: element.attribute("id").unwrap_or_default().into(),
        source: source.location(element),
        attributes: Default::default(),
        children: vec![],
    };
    if !valid_id(&node.id) {
        return Err(node.fail("AML_ID", "Missing or invalid source id."));
    }
    for attribute in element.attributes() {
        let (key, raw) = (attribute.name(), attribute.value());
        let invalid = || {
            node.fail(
                "AML_BUILDING",
                format!("Invalid {key} on <industrial-building>."),
            )
        };
        let number = |input: &str| {
            input
                .parse::<f64>()
                .ok()
                .filter(|value| value.is_finite() && value.abs() <= 1e7)
                .ok_or_else(invalid)
        };
        let value = match key {
            "id" => continue,
            "kit" if matches!(raw, "courtyard" | "massing") => Value::Text(raw.into()),
            "clerestory" if matches!(raw, "east" | "west" | "both") => Value::Text(raw.into()),
            "label" | "material" | "frame" => Value::Text(raw.into()),
            "width" | "depth" | "height" => Value::Number(quantize(number(raw)?)),
            "storeys" => Value::Number(number(raw)?),
            "position" | "rotation" => {
                let coordinates = raw
                    .split(|c: char| c.is_whitespace() || c == ',')
                    .filter(|word| !word.is_empty())
                    .map(number)
                    .collect::<Result<Vec<_>, _>>()?;
                if coordinates.len() != 3 {
                    return Err(invalid());
                }
                Value::Vector(if key == "position" {
                    coordinates.into_iter().map(quantize).collect()
                } else {
                    coordinates
                })
            }
            _ => return Err(invalid()),
        };
        node.attributes.insert(key.into(), value);
    }
    let courtyard = node.text("kit").unwrap_or("courtyard") == "courtyard";
    let fail = |message| node.fail("AML_BUILDING", message);
    let minimum = if courtyard { 9. } else { 1. };
    if ["width", "depth"].iter().any(|key| {
        !node
            .optional_number(key)
            .is_some_and(|value| (minimum..=80.).contains(&value))
    }) {
        return Err(fail(if courtyard {
            "Courtyard width and depth must be 9 to 80 meters."
        } else {
            "Massing width and depth must be 1 to 80 meters."
        }));
    }
    if courtyard {
        if node.text("clerestory").is_some() {
            return Err(fail("Clerestory side is a massing option."));
        }
        if !(2.65..=5.25).contains(&node.number("height", 3.55)) {
            return Err(fail("Courtyard storey height must be 2.65 to 5.25 meters."));
        }
        if ![1., 2., 3.].contains(&node.number("storeys", 2.)) {
            return Err(fail("Courtyard storeys must be 1, 2 or 3."));
        }
    } else if node.optional_number("storeys").is_some()
        || !node
            .optional_number("height")
            .is_some_and(|value| (1. ..=80.).contains(&value))
    {
        return Err(fail(
            "Massing requires a height of 1 to 80 meters and uses no storey count.",
        ));
    }
    Ok(node)
}
