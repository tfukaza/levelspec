//! Walking clearance follows the furnished slot in the local frame, independently of its visual LOD.
//! Proxy bodies include the parked vehicle, its two lowered forks, and each café stool separately.
use super::*;
use superspec_geometry::math::{cos, sin};
enum Body {
    Box(V3),
    Round(f64, f64),
}

pub(super) fn collision(
    source: &Node,
    children: &mut Vec<Node>,
    name: &str,
    slot: &str,
    origin: V3,
    yaw: f64,
) {
    let angle = yaw.to_radians();
    let x = [cos(angle), sin(angle), 0.];
    let mut emit = |part: &str, local: V3, shape: Body| {
        let mut p = add(origin, add(scale(x, local[0]), scale(normal(x), local[1])));
        p[2] += local[2];
        let (kind, dimensions) = match shape {
            Body::Box([w, d, h]) => (
                "box",
                vec![
                    ("anchor", text("bottom-center")),
                    ("width", Value::Number(w)),
                    ("depth", Value::Number(d)),
                    ("height", Value::Number(h)),
                ],
            ),
            Body::Round(radius, height) => (
                "cylinder",
                vec![
                    ("radius", Value::Number(radius)),
                    ("height", Value::Number(height)),
                    ("segments", Value::Number(12.)),
                ],
            ),
        };
        children.push(generated(
            source,
            kind,
            format!("{}/{name}/collision/{part}", source.id),
            dimensions.into_iter().chain([
                ("visible", Value::Boolean(false)),
                ("collidable", Value::Boolean(true)),
                ("position", vector(p)),
                ("rotation", vector([0., 0., yaw])),
            ]),
        ));
    };
    match slot {
        "freight-container" => emit("shell", [0.; 3], Body::Box([6.058, 2.438, 2.591])),
        "pallets" => emit("stack", [0.; 3], Body::Box([2.05, 1.18, 0.462])),
        "bench" => emit("seat", [0.; 3], Body::Box([1.8, 0.48, 0.46])),
        "bollard" => emit("post", [0.; 3], Body::Round(0.106, 0.91)),
        "forklift" => {
            emit("vehicle", [-0.4975, 0., 0.], Body::Box([2.355, 1.60, 2.26]));
            for (label, y) in [("left-fork", -0.33), ("right-fork", 0.33)] {
                emit(label, [1.1375, y, 0.08], Body::Box([1.075, 0.12, 0.045]));
            }
        }
        "cafe-table" => {
            emit("table", [0.; 3], Body::Round(0.48, 0.78));
            for (label, x, y) in [
                ("west", -0.778, 0.),
                ("east", 0.778, 0.),
                ("north", 0., 0.778),
                ("south", 0., -0.778),
            ] {
                emit(label, [x, y, 0.], Body::Round(0.197, 0.475));
            }
        }
        _ => {}
    }
}
