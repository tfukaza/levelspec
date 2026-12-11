use std::collections::BTreeMap;
use superspec_aml::architecture::Document;
use superspec_types::architecture::Node;

struct Road {
    origin: [f64; 3],
    direction: [f64; 2],
    length: f64,
    width: f64,
}

pub(crate) struct StreetLayout(Vec<Road>);

impl StreetLayout {
    pub(crate) fn new<'a>(nodes: impl Iterator<Item = &'a Node>) -> Self {
        let mut roads = Vec::new();
        for node in nodes.filter(|node| matches!(node.kind.as_str(), "road" | "avenue")) {
            let origin = node.vector("position", [0.; 3]);
            let step = node.vector("step", [0.; 3]);
            let (sin, cos) = node.number("heading", 0.).to_radians().sin_cos();
            for i in 0..node.number("count", 1.) as usize {
                roads.push(Road {
                    origin: std::array::from_fn(|axis| origin[axis] + i as f64 * step[axis]),
                    direction: [cos, sin],
                    length: node.number("length", 32.),
                    width: node.number("width", if node.kind == "avenue" { 8.2 } else { 7.3 }),
                });
            }
        }
        Self(roads)
    }

    pub(crate) fn sides(&self, lot: &Node) -> Vec<usize> {
        if self.0.is_empty() || lot.kind != "building" || lot.text("street-sides").is_some() {
            return Vec::new();
        }
        let [x, y, z] = lot.vector("position", [0.; 3]);
        let (sin, cos) = lot.number("heading", 0.).to_radians().sin_cos();
        let footprint = super::city::footprint(lot);
        let world = |[a, b]: [f64; 2]| [x + a * cos - b * sin, y + a * sin + b * cos];
        let mut found = Vec::new();
        for edge in 0..footprint.len() {
            let [ax, ay] = world(footprint[edge]);
            let [bx, by] = world(footprint[(edge + 1) % footprint.len()]);
            let length = (bx - ax).hypot(by - ay);
            if length < 1.2 {
                continue;
            }
            let [dx, dy] = [(bx - ax) / length, (by - ay) / length];
            let score = self
                .0
                .iter()
                .filter_map(|road| {
                    let [rx, ry] = road.direction;
                    if (z - road.origin[2]).abs() > 2. || (dx * rx + dy * ry).abs() < 0.75 {
                        return None;
                    }
                    let mut hits = [0.; 3];
                    for (hit, t) in hits.iter_mut().zip([0.25, 0.5, 0.75]) {
                        let px = ax + (bx - ax) * t - road.origin[0];
                        let py = ay + (by - ay) * t - road.origin[1];
                        *hit = [0.5, 1.5, 3., 4.5]
                            .into_iter()
                            .find(|distance| {
                                let x = px + dy * distance;
                                let y = py - dx * distance;
                                let u = x * rx + y * ry;
                                let v = y * rx - x * ry;
                                (0. ..=road.length).contains(&u) && (-road.width..=0.).contains(&v)
                            })
                            .unwrap_or(f64::INFINITY);
                    }
                    hits.sort_by(f64::total_cmp);
                    hits[1].is_finite().then_some(hits[1])
                })
                .min_by(f64::total_cmp);
            if let Some(distance) = score {
                found.push((distance, edge));
            }
        }
        found.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        found.into_iter().map(|(_, edge)| edge).collect()
    }
}

/// Inferred, one-based frontage edges for a publisher that compiles local prototypes.
pub(crate) fn lot_frontages(document: &Document) -> BTreeMap<String, Vec<usize>> {
    let nodes = document
        .metadata
        .iter()
        .filter(|n| n.kind == "city")
        .flat_map(|n| &n.children);
    let roads = StreetLayout::new(nodes.clone());
    nodes
        .filter_map(|node| {
            let sides = roads.sides(node);
            (!sides.is_empty()).then(|| {
                (
                    node.id.clone(),
                    sides.into_iter().map(|side| side + 1).collect(),
                )
            })
        })
        .collect()
}
