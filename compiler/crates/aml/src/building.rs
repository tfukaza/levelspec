//! Core AML building envelope and placement.
use crate::{
    architecture::{Node, Value, quantize},
    diagnostic::Diagnostic,
    extensions::Element,
    source::{AmlSource, valid_id},
};
use superspec_types::asset::{ImportBase, resolve};

mod interior;
pub(super) use interior::read as read_interior;

pub(super) fn asset_reference(reference: &str) -> bool {
    resolve("", reference, ImportBase::Project).is_some_and(|key| key.ends_with(".prefab.json"))
}

fn number(raw: &str) -> Option<f64> {
    raw.parse::<f64>()
        .ok()
        .filter(|n| n.is_finite() && n.abs() <= 1e7)
}

fn components(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(|c: char| c.is_whitespace() || c == ',')
        .filter(|s| !s.is_empty())
}

fn read_loop(raw: &str) -> Option<Vec<[f64; 2]>> {
    let mut points = raw
        .split(';')
        .filter(|point| !point.trim().is_empty())
        .map(|point| {
            let mut xy = components(point);
            let point = [quantize(number(xy.next()?)?), quantize(number(xy.next()?)?)];
            xy.next().is_none().then_some(point)
        })
        .collect::<Option<Vec<_>>>()?;
    if points.len() > 1 && points.first() == points.last() {
        points.pop();
    }
    if points.len() < 3
        || points
            .iter()
            .zip(points.iter().cycle().skip(1))
            .any(|(a, b)| a == b)
    {
        return None;
    }
    Some(points)
}

fn read_collision_box(
    element: Element<'_, '_>,
    source: &AmlSource<'_>,
) -> Result<Node, Diagnostic> {
    let mut node = Node {
        kind: "collision-box".into(),
        id: element.attribute("id").unwrap_or_default().into(),
        source: source.location(element),
        attributes: Default::default(),
        children: vec![],
    };
    let fail = || {
        node.fail(
            "AML_BUILDING_COLLISION",
            "A collision box needs a local ID, positive width/depth/height, and optional local position and rotation.",
        )
    };
    if !valid_id(&node.id)
        || element.children().any(|n| {
            n.is_element() || n.is_text() && n.text().is_some_and(|t| !t.trim().is_empty())
        })
    {
        return Err(fail());
    }
    let mut attributes = std::collections::BTreeMap::new();
    for attribute in element.attributes() {
        let (key, raw) = (attribute.name(), attribute.value());
        let value = match key {
            "id" => continue,
            "width" | "depth" | "height" => Value::Number(
                number(raw)
                    .map(quantize)
                    .filter(|n| *n > 0.)
                    .ok_or_else(&fail)?,
            ),
            "position" | "rotation" => {
                let mut values = components(raw)
                    .map(number)
                    .collect::<Option<Vec<_>>>()
                    .filter(|values| values.len() == 3)
                    .ok_or_else(&fail)?;
                if key == "position" {
                    values.iter_mut().for_each(|n| *n = quantize(*n));
                }
                Value::Vector(values)
            }
            _ => return Err(fail()),
        };
        attributes.insert(key.to_owned(), value);
    }
    if ["width", "depth", "height"]
        .iter()
        .any(|key| !attributes.contains_key(*key))
    {
        return Err(fail());
    }
    node.attributes = attributes;
    Ok(node)
}

pub(super) fn read(element: Element<'_, '_>, source: &AmlSource<'_>) -> Result<Node, Diagnostic> {
    let mut node = Node {
        kind: "building".into(),
        id: element.attribute("id").unwrap_or_default().into(),
        source: source.location(element),
        attributes: Default::default(),
        children: vec![],
    };
    if !valid_id(&node.id) {
        return Err(node.fail("AML_ID", "Missing or invalid source id."));
    }
    if element
        .ancestors()
        .skip(1)
        .filter(Element::is_element)
        .any(|parent| {
            !matches!(
                parent.tag_name().name(),
                "architecture" | "group" | "assembly"
            )
        })
    {
        return Err(node.fail(
            "AML_BUILDING",
            "Place a building under <architecture> or inside groups and ordinary assemblies.",
        ));
    }
    for attribute in element.attributes() {
        let (key, raw) = (attribute.name(), attribute.value());
        let invalid = || node.fail("AML_BUILDING", format!("Invalid {key} on <building>."));
        let value = match key {
            "id" => continue,
            "label" | "material" | "frame" => Value::Text(raw.into()),
            "src" if asset_reference(raw) => Value::Text(raw.into()),
            "collidable" | "entrance" => Value::Boolean(match raw {
                "true" | "1" => true,
                "false" | "0" => false,
                _ => return Err(invalid()),
            }),
            "subtheme" if valid_id(raw) => Value::Text(raw.into()),
            "shell" if matches!(raw, "solid" | "ground-access" | "upper-storeys") => {
                Value::Text(raw.into())
            }
            "massing" if matches!(raw, "auto" | "stepped" | "split") => Value::Text(raw.into()),
            "width" | "depth" | "height" => {
                let length = number(raw)
                    .map(quantize)
                    .filter(|n| *n > 0.)
                    .ok_or_else(invalid)?;
                Value::Number(length)
            }
            "floors" | "seed" | "front-edge" => {
                let integer = raw
                    .parse::<u32>()
                    .ok()
                    .filter(|n| key != "floors" || *n > 0)
                    .ok_or_else(invalid)?;
                Value::Number(f64::from(integer))
            }
            "position" | "rotation" | "scale" => {
                let mut values = components(raw)
                    .map(number)
                    .collect::<Option<Vec<_>>>()
                    .ok_or_else(invalid)?;
                if key == "scale" && values.len() == 1 {
                    values.resize(3, values[0]);
                }
                if values.len() != 3 {
                    return Err(invalid());
                }
                if key == "position" {
                    values.iter_mut().for_each(|n| *n = quantize(*n));
                }
                Value::Vector(values)
            }
            "footprint" => Value::PlanPoints(read_loop(raw).ok_or_else(invalid)?),
            _ => return Err(invalid()),
        };
        node.attributes.insert(key.into(), value);
    }
    let dimensions = [node.optional_number("width"), node.optional_number("depth")];
    let outer_corners = match node.attributes.get("footprint") {
        Some(Value::PlanPoints(points)) if dimensions == [None, None] => points.len(),
        None if dimensions.iter().all(Option::is_some) => 4,
        _ => return Err(node.fail("AML_BUILDING", "Supply footprint or both width and depth.")),
    };
    if node.number("front-edge", 0.) as usize >= outer_corners {
        return Err(node.fail("AML_BUILDING", "Front edge must index the outer footprint."));
    }
    for child in element.children() {
        if child.is_text() && child.text().is_some_and(|text| !text.trim().is_empty()) {
            return Err(node.fail(
                "AML_BUILDING",
                "Unexpected text in the building declaration.",
            ));
        }
        if !child.is_element() {
            continue;
        }
        if child.tag_name().name() == "collision-box" {
            if !node.boolean("collidable", true) {
                return Err(node.fail(
                    "AML_BUILDING_COLLISION",
                    "Enable building collision before adding collision boxes.",
                ));
            }
            node.children.push(read_collision_box(child, source)?);
            continue;
        }
        let mut hole = Node {
            kind: "hole".into(),
            id: String::new(),
            source: source.location(child),
            attributes: Default::default(),
            children: vec![],
        };
        if child.tag_name().name() != "hole"
            || child.attributes().len() != 1
            || child.children().any(|n| {
                n.is_element()
                    || n.text()
                        .is_some_and(|t| n.is_text() && !t.trim().is_empty())
            })
        {
            return Err(hole.fail(
                "AML_BUILDING",
                "A building accepts courtyard holes and collision boxes.",
            ));
        }
        let points = child
            .attribute("points")
            .and_then(read_loop)
            .ok_or_else(|| {
                hole.fail(
                    "AML_BUILDING",
                    "A courtyard hole needs at least three distinct local XY corners.",
                )
            })?;
        hole.attributes
            .insert("points".into(), Value::PlanPoints(points));
        node.children.push(hole);
    }
    Ok(node)
}
