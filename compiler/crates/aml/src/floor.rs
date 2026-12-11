//! Source contract for a Construction floor placement. Physical fit is checked by its generator.
use crate::{
    architecture::{Node, Value},
    diagnostic::Diagnostic,
    source::valid_id,
};

pub(super) fn validate(node: &Node) -> Result<(), Diagnostic> {
    let fail = |message| node.fail("AML_FLOOR", message);
    let use_ = node.text("use");
    if !matches!(
        use_,
        None | Some("indoor" | "pedestrian" | "road" | "plaza")
    ) {
        return Err(fail("Choose indoor, pedestrian, road, or plaza floor use."));
    }
    let circulation = node.text("circulation").unwrap_or("open");
    match use_ {
        Some("road") if circulation != "crossing" => {
            return Err(fail("A road floor requires crossing circulation."));
        }
        Some("indoor" | "pedestrian") if circulation != "open" => {
            return Err(fail(
                "Indoor and pedestrian floors require open circulation.",
            ));
        }
        _ => {}
    }
    let road_controls = [
        "sidewalk-left",
        "sidewalk-right",
        "curb-height",
        "crossings",
        "bollards",
    ];
    if use_ != Some("road")
        && road_controls
            .iter()
            .any(|key| node.attributes.contains_key(*key))
    {
        return Err(fail(
            "Sidewalks, curbs, crossings and bollards require a road floor.",
        ));
    }
    for side in ["sidewalk-left", "sidewalk-right"] {
        if node
            .optional_number(side)
            .is_some_and(|w| w != 0. && !(0.9..=8.).contains(&w))
        {
            return Err(fail("Set each sidewalk width to zero or 0.9–8 metres."));
        }
    }
    if node
        .optional_number("curb-height")
        .is_some_and(|h| !(0. ..=0.18).contains(&h))
    {
        return Err(fail("Road curb height must be 0–0.18 metres."));
    }
    if let Some(Value::Points(crossings)) = node.attributes.get("crossings")
        && (crossings.is_empty() || crossings.len() > 32)
    {
        return Err(fail("Supply one to 32 road crossing points."));
    }
    if !matches!(node.text("paving"), None | Some("site" | "quay-stripe")) {
        return Err(fail("Choose site or quay-stripe paving."));
    }
    match (node.attributes.get("points"), node.text("profile")) {
        (Some(Value::Points(points)), None) => {
            if points.len() < 3
                || points.first() == points.last()
                || points.windows(2).any(|pair| pair[0] == pair[1])
            {
                return Err(fail(
                    "A floor outline needs at least three XY corners and positive-length edges.",
                ));
            }
        }
        (None, Some(reference)) if valid_id(reference) => {}
        _ => return Err(fail("Supply floor points or a profile reference.")),
    }
    if !matches!(node.text("program"), None | Some("industrial" | "garden")) {
        return Err(fail("Choose an industrial or garden floor program."));
    }
    if !matches!(
        node.text("density"),
        None | Some("none" | "sparse" | "standard" | "dense")
    ) {
        return Err(fail(
            "Choose a floor density of none, sparse, standard, or dense.",
        ));
    }
    if node
        .optional_number("thickness")
        .is_some_and(|width| width <= 0.)
    {
        return Err(fail("Floor thickness must be positive."));
    }
    if node
        .optional_number("path-width")
        .is_some_and(|width| !(2. ..=12.).contains(&width))
    {
        return Err(fail("Floor path-width must be between 2 and 12 meters."));
    }
    if let Some(Value::Points(corners)) = node.attributes.get("keep-clear") {
        if corners.is_empty()
            || corners.len() > 512
            || corners.len() % 2 != 0
            || corners
                .chunks_exact(2)
                .any(|r| r[0][0] >= r[1][0] || r[0][1] >= r[1][1])
        {
            return Err(fail(
                "Use up to 256 keep-clear rectangles, each given as its local minimum and maximum XY corners.",
            ));
        }
    }
    if let Some(Value::Points(endpoints)) = node.attributes.get("walk-gates")
        && (endpoints.is_empty()
            || endpoints.len() > 64
            || endpoints.len() % 2 != 0
            || endpoints.chunks_exact(2).any(|p| p[0] == p[1]))
    {
        return Err(fail(
            "Supply walk-gates as pairs of distinct XY endpoints on parcel edges.",
        ));
    }
    match circulation {
        "open" => {
            if node.attributes.contains_key("gates") || node.attributes.contains_key("centerline") {
                return Err(fail("Use crossing circulation for gates or a centerline."));
            }
        }
        "crossing" => {
            if node.text("density") == Some("none") {
                return Err(fail("The none density requires open circulation."));
            }
            let gates = node.points("gates");
            if gates.len() != 2 || gates[0] == gates[1] {
                return Err(fail("A crossing needs two distinct XY gates."));
            }
            if let Some(Value::Points(line)) = node.attributes.get("centerline") {
                let mut along = line.iter().filter(|p| gates.contains(p));
                if along.next() != gates.first()
                    || along.next() != gates.last()
                    || along.next().is_some()
                    || line.windows(2).any(|pair| pair[0] == pair[1])
                {
                    return Err(fail(
                        "The centerline must pass through the two gates once in order with positive-length segments.",
                    ));
                }
            }
        }
        _ => return Err(fail("Choose open or crossing floor circulation.")),
    }
    Ok(())
}
