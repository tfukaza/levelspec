//! Walking clearance follows the furnished slot in the local frame, independently of its visual LOD.
//! Proxy bodies include the parked vehicle, its two lowered forks, and each café stool separately.
use super::*;
use superspec_geometry::math::{cos, sin};
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum Body {
    Box { size: V3 },
    Round { radius: f64, height: f64 },
}

#[derive(serde::Deserialize)]
struct Part {
    part: String,
    position: V3,
    #[serde(flatten)]
    body: Body,
}

static BODIES: std::sync::LazyLock<std::collections::BTreeMap<String, Vec<Part>>> =
    std::sync::LazyLock::new(|| {
        serde_json::from_str(include_str!("furniture-bodies.json"))
            .expect("invalid shipped plaza collision bodies")
    });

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
    for body in BODIES.get(slot).into_iter().flatten() {
        let part = &body.part;
        let local = body.position;
        let mut p = add(origin, add(scale(x, local[0]), scale(normal(x), local[1])));
        p[2] += local[2];
        let (kind, dimensions) = match body.body {
            Body::Box { size: [w, d, h] } => (
                "box",
                vec![
                    ("anchor", text("bottom-center")),
                    ("width", Value::Number(w)),
                    ("depth", Value::Number(d)),
                    ("height", Value::Number(h)),
                ],
            ),
            Body::Round { radius, height } => (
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
    }
}
