//! Adapt authored AML flights to the shipped stair model's local layout.
use crate::construction::STAIR_ITEM;
use super::*;
use crate::geometry_recipes::{definition::Values, stair::StairLayout};
use serde_json::json;

#[derive(Clone)]
pub(crate) struct StairItem {
    pub matrix: Matrix,
    pub parameters: Values,
}

impl Compiler<'_> {
    pub(super) fn styled_flight(&self, node: &Resolved) -> Result<Flight, Diagnostic> {
        let source = &node.source;
        let fail = |message: &str| source.fail("AML_STAIR", message);
        let style = source
            .text("src")
            .ok_or_else(|| fail("Select a stair catalog asset with src."))?;
        if style != STAIR_ITEM {
            return Err(source.fail(
                "AML_STAIR",
                format!("Expected the compatible stair asset {STAIR_ITEM}, got {style}."),
            ));
        }
        if std::iter::successors(node.parent, |&index| self.resolution.nodes[index].parent).any(
            |index| {
                matches!(
                    self.resolution.nodes[index].source.kind.as_str(),
                    "union" | "subtract" | "intersect"
                )
            },
        ) {
            return Err(fail(
                "Explicit booleans require a native stair without a catalog finish.",
            ));
        }
        if node.matrix.0[0][2].abs() > 1e-8
            || node.matrix.0[1][2].abs() > 1e-8
            || node.matrix.0[2][2] <= 0.
        {
            return Err(fail(
                "Stair placement must preserve horizontal treads and upward local Z.",
            ));
        }
        let mut parameters = stair_appearance(source)?;
        let spiral = match source.text("layout").unwrap_or("straight") {
            "straight" => false,
            "spiral" => true,
            _ => return Err(fail("Choose straight or spiral stair layout.")),
        };
        let spiral_keys = [
            "inner-radius",
            "outer-radius",
            "start-angle",
            "sweep-angle",
            "rise",
        ];
        let profile = source.points("tread-profile");
        let has_profile = source.attributes.contains_key("tread-profile");
        if has_profile && profile.len() < 2 {
            return Err(fail(
                "A measured tread profile requires at least two tread rows.",
            ));
        }
        if source.optional_number("count").is_some()
            && source.optional_number("maximum-riser").is_some()
        {
            return Err(fail("Choose count or maximum-riser."));
        }
        if has_profile && source.optional_number("maximum-riser").is_some() {
            return Err(fail("A measured tread profile sets its own risers."));
        }
        let (matrix, run, rise, base) = if spiral {
            if [
                "path",
                "width",
                "width-profile",
                "left",
                "right",
                "end-width",
            ]
            .iter()
            .any(|key| source.attributes.contains_key(*key))
            {
                return Err(fail(
                    "A spiral uses radii, angles and rise in place of path or width controls.",
                ));
            }
            let inner = positive(source, "inner-radius", 0.)?;
            let outer = positive(source, "outer-radius", 0.)?;
            let sweep = source
                .optional_number("sweep-angle")
                .ok_or_else(|| fail("A spiral requires a signed sweep-angle."))?;
            let rise = source
                .optional_number("rise")
                .ok_or_else(|| fail("A spiral requires rise."))?;
            parameters.extend([
                ("layout".into(), json!("spiral")),
                ("innerRadius".into(), json!(inner)),
                ("outerRadius".into(), json!(outer)),
                ("startAngle".into(), json!(source.number("start-angle", 0.))),
                ("sweepAngle".into(), json!(sweep)),
                ("minimumHeadroom".into(), json!(2. / node.matrix.0[2][2])),
            ]);
            (
                node.matrix,
                (inner + outer) * 0.5 * sweep.to_radians().abs(),
                rise,
                0.,
            )
        } else {
            if spiral_keys
                .iter()
                .any(|key| source.attributes.contains_key(*key))
            {
                return Err(fail(
                    "Radii, angles and explicit rise require layout=spiral.",
                ));
            }
            let ([left, right], run) = self.flight_rails(source)?;
            let start = scale(add(left[0], right[0]), 0.5);
            let end = scale(add(*left.last().unwrap(), *right.last().unwrap()), 0.5);
            if (left[0][2] - right[0][2]).abs() > 1e-7
                || (left.last().unwrap()[2] - right.last().unwrap()[2]).abs() > 1e-7
            {
                return Err(fail("Flight rails must share landing elevations."));
            }
            let forward = sub(end, start);
            let direction = if hypot(forward[0], forward[1]) > 1e-8 {
                unit([forward[0], forward[1], 0.]).at(source)?
            } else {
                let initial = sub(left[1], left[0]);
                unit([initial[0], initial[1], 0.]).at(source)?
            };
            let frame = Matrix([
                [direction[1], -direction[0], 0.],
                direction,
                [0., 0., 1.],
                start,
            ]);
            let local = frame.inverse().at(source)?;
            let [left, right] = [left, right]
                .map(|side| side.into_iter().map(|p| local.point(p)).collect::<Vec<_>>());
            let aligns = |point: V3, station: f64| (point[1] - station).abs() < 1e-8;
            let width = right[0][0] - left[0][0];
            let regular = left.len() == 2
                && right.len() == 2
                && width > 0.
                && aligns(left[0], 0.)
                && aligns(right[0], 0.)
                && aligns(left[1], run)
                && aligns(right[1], run)
                && (left[0][0] + right[0][0]).abs() < 1e-8
                && (left[1][0] + right[1][0]).abs() < 1e-8;
            if regular {
                parameters.insert("width".into(), json!(width));
                parameters.insert("endWidth".into(), json!(right[1][0] - left[1][0]));
            } else {
                parameters.extend([
                    ("leftGuide".into(), json!(left)),
                    ("rightGuide".into(), json!(right)),
                    ("guideLength".into(), json!(run)),
                ]);
            }
            (node.matrix.then(frame), run, end[2] - start[2], start[2])
        };
        let maximum = positive(source, "maximum-riser", 0.18)?;
        let default_count = if has_profile {
            profile.len() as f64
        } else {
            (rise.abs() * node.matrix.0[2][2] / maximum - 1e-9).ceil()
        };
        let count = source.number("count", default_count);
        if has_profile && count != default_count {
            return Err(fail(
                "The tread profile must contain exactly one row for each tread.",
            ));
        }
        if has_profile {
            parameters.insert("treadProfile".into(), json!(profile));
        }
        if source.text("underside-profile").is_some() {
            let soffit = self
                .path(source, "underside-profile")?
                .into_iter()
                .map(|[station, height, _]| [station, height - base, 0.])
                .collect::<Vec<_>>();
            parameters.insert("soffitProfile".into(), json!(soffit));
        }
        parameters.extend([
            ("run".into(), json!(run)),
            ("rise".into(), json!(rise)),
            ("steps".into(), json!(count)),
            (
                "thickness".into(),
                json!(positive(source, "thickness", 0.20)?),
            ),
            (
                "endThickness".into(),
                json!(source.number("end-thickness", 0.)),
            ),
            (
                "underside".into(),
                json!(
                    source
                        .text("underside")
                        .unwrap_or(if spiral { "sloped" } else { "filled" })
                ),
            ),
            (
                "curveTolerance".into(),
                json!(
                    self.resolution
                        .document
                        .root
                        .number("curve-tolerance", 0.003)
                ),
            ),
        ]);
        let mut physical_parameters = parameters.clone();
        physical_parameters.insert("detail".into(), json!(2));
        let geometry = StairLayout::from_values(&physical_parameters)
            .and_then(|layout| layout.physical())
            .map_err(|error| source.fail("AML_STAIR", error))?;
        let transform_rails = |rails: [Vec<V3>; 2]| {
            rails.map(|side| side.into_iter().map(|p| matrix.point(p)).collect())
        };
        Ok(Flight {
            floor: geometry.floor.transformed(matrix),
            rails: transform_rails(geometry.rails),
            guide: transform_rails(geometry.guide),
            solids: geometry
                .bodies
                .into_iter()
                .chain(geometry.guards)
                .map(|solid| solid.transformed(matrix))
                .collect(),
            item: Some(StairItem { matrix, parameters }),
        })
    }
}

fn stair_appearance(node: &Node) -> Result<Values, Diagnostic> {
    let Some(value) = node.text("parameters") else {
        return Ok(Values::new());
    };
    let parameters: Values = serde_json::from_str(value).map_err(|error| {
        node.fail(
            "AML_STAIR",
            format!("Invalid stair item parameters: {error}"),
        )
    })?;
    for name in parameters.keys() {
        if !matches!(
            name.as_str(),
            "treadFinish"
                | "bodyFinish"
                | "bodyTint"
                | "treadTint"
                | "metalTint"
                | "endAccent"
                | "endTint"
                | "jointPitch"
                | "jointWidth"
                | "nosing"
                | "rails"
                | "support"
                | "treadRecess"
                | "detail"
        ) {
            return Err(node.fail(
                "AML_STAIR",
                format!("Unknown stair finish control {name}. Set flight dimensions on <stairs>."),
            ));
        }
    }
    Ok(parameters)
}

pub(super) fn styled_controls(source: &Node) -> bool {
    [
        "parameters",
        "layout",
        "end-width",
        "end-thickness",
        "inner-radius",
        "outer-radius",
        "start-angle",
        "sweep-angle",
        "rise",
        "tread-profile",
    ]
    .iter()
    .any(|key| source.attributes.contains_key(*key))
}
