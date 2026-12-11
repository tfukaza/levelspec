//! Surfacing that rests on a lower layer is cut into it instead of stacked on it.
//!
//! A depth buffer resolves two parallel faces only while they are several depth steps
//! apart, and a step grows with the square of the viewing distance. Asphalt laid 4 mm
//! over a yard slab is lost at overview distances. So where a surfacing layer rests on
//! a lower one (its underside within `CONTACT` of the lower top), the lower layer gives
//! up that footprint and the upper layer extends down to the lower layer's underside.
//! The visible tops keep their heights, no visible face overlaps another in plan, and
//! no face lies hidden against the one below it. Layers that float above their receiver
//! (painted lines) keep their authored separation.
//!
//! Collision, navigation and floor validation are unchanged: when a collidable layer
//! gives up area, that area is kept as an invisible collider with the layer's original
//! heights, flags and floor area.
use super::*;
use superspec_geometry::clipping::{inset_profile, intersect_profiles};

/// An underside within this distance of a lower top rests on it.
const CONTACT: f64 = 0.0005;
/// Clipped components below this area (m²) are rounding residue at shared edges.
const RESIDUE: f64 = 1e-5;
/// Widening that separates pinched cut boundaries, far below a pixel at any view.
const SEAM: f64 = 1e-5;

struct Layer {
    child: usize,
    plot: Plot,
    bottom: f64,
    top: f64,
    bounds: [f64; 4],
    ground: bool,
    original: Node,
}

fn bounds(plot: &Plot) -> [f64; 4] {
    plot[0].iter().fold(
        [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ],
        |[x0, y0, x1, y1], p| [x0.min(p[0]), y0.min(p[1]), x1.max(p[0]), y1.max(p[1])],
    )
}

fn overlaps(a: [f64; 4], b: [f64; 4]) -> bool {
    a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
}

/// A profile declaration for a plot with holes, in the floor frame.
pub(super) fn outline(source: &Node, id: String, plot: &Plot) -> Node {
    let mut outline = generated(
        source,
        "profile",
        id,
        [("points", Value::Points(plot[0].clone()))],
    );
    outline.children.extend(plot.iter().skip(1).map(|hole| {
        generated(
            source,
            "hole",
            String::new(),
            [("points", Value::Points(hole.clone()))],
        )
    }));
    outline
}

fn reshape(source: &Node, node: &mut Node, id: String, plot: &Plot, profiles: &mut Vec<Node>) {
    let profile = format!("{id}/outline");
    let shape = outline(source, profile.clone(), plot);
    match profiles.iter_mut().find(|p| p.id == profile) {
        Some(existing) => *existing = shape,
        None => profiles.push(shape),
    }
    node.id = id;
    node.attributes.insert("profile".into(), text(&profile));
}

fn valid(plot: &Plot) -> bool {
    crate::runtime::profiles::triangulate(plot.clone(), &[], &[]).is_ok()
}

/// Removes `cutters` (widened by `widen`) from `plot`. Returns the remaining and removed
/// components, largest first, and which cutters touched the plot; `None` if a component
/// that would be emitted is not a valid profile.
fn carve(
    plot: &Plot,
    cutters: &[&Plot],
    widen: f64,
    keep_removed: bool,
) -> Option<(Vec<Plot>, Vec<Plot>, Vec<bool>)> {
    let mut remaining = vec![plot.clone()];
    let mut removed = Vec::new();
    let mut hits = Vec::new();
    for cutter in cutters {
        let shapes = if widen > 0. {
            inset_profile(cutter, -widen)
        } else {
            vec![(*cutter).clone()]
        };
        let mut hit = false;
        for shape in &shapes {
            let mut next = Vec::new();
            for part in remaining {
                let covered: Vec<_> = intersect_profiles(&part, shape)
                    .into_iter()
                    .filter(|p| surface_area(p) > RESIDUE)
                    .collect();
                if covered.is_empty() {
                    next.push(part);
                    continue;
                }
                hit = true;
                removed.extend(covered);
                next.extend(
                    difference_profile(&part, shape)
                        .into_iter()
                        .filter(|p| surface_area(p) > RESIDUE),
                );
            }
            remaining = next;
        }
        hits.push(hit);
    }
    if !remaining.iter().all(valid) || (keep_removed && !removed.iter().all(valid)) {
        return None;
    }
    remaining.sort_by(|a, b| surface_area(b).total_cmp(&surface_area(a)));
    Some((remaining, removed, hits))
}

fn set_range(node: &mut Node, bottom: f64, top: f64) {
    let mut p = node.vector("position", [0.; 3]);
    p[2] = bottom;
    node.attributes.insert("position".into(), vector(p));
    node.attributes
        .insert("distance".into(), Value::Number(top - bottom));
}

/// Cuts the floor's ground slab and the surfacing `pieces` (child id and plot) into
/// one another. `ring` is the floor boundary in the floor frame.
pub(super) fn cut_in(
    source: &Node,
    ring: &[V3],
    children: &mut Vec<Node>,
    profiles: &mut Vec<Node>,
    pieces: &[(String, Plot)],
) {
    let ground_id = format!("{}/ground", source.id);
    let mut layers = Vec::new();
    if let Some(child) = children
        .iter()
        .position(|n| n.id == ground_id && n.kind == "slab")
    {
        let plot = vec![ring.to_vec()];
        layers.push(Layer {
            child,
            bounds: bounds(&plot),
            plot,
            bottom: -children[child].number("thickness", 0.2),
            top: 0.,
            ground: true,
            original: children[child].clone(),
        });
    }
    for (id, plot) in pieces {
        let Some(child) = children
            .iter()
            .position(|n| &n.id == id && n.kind == "extrusion")
        else {
            continue;
        };
        let node = &children[child];
        let bottom = node.vector("position", [0.; 3])[2];
        layers.push(Layer {
            child,
            bounds: bounds(plot),
            plot: plot.clone(),
            bottom,
            top: bottom + node.number("distance", 0.),
            ground: false,
            original: node.clone(),
        });
    }
    // Highest first; of two equal tops the later surfacing is laid over the earlier.
    let mut order: Vec<_> = (0..layers.len()).collect();
    order.sort_by(|&a, &b| {
        layers[b]
            .top
            .total_cmp(&layers[a].top)
            .then(layers[b].child.cmp(&layers[a].child))
    });
    let mut cuts = Vec::new();
    for (rank, &lower) in order.iter().enumerate() {
        let resting: Vec<_> = order[..rank]
            .iter()
            .copied()
            .filter(|&upper| {
                layers[upper].bottom <= layers[lower].top + CONTACT
                    && overlaps(layers[upper].bounds, layers[lower].bounds)
            })
            .collect();
        if resting.is_empty() {
            continue;
        }
        let collidable = layers[lower].original.boolean("collidable", true);
        let cutters: Vec<_> = resting.iter().map(|&u| &layers[u].plot).collect();
        // Exact cuts can pinch a hole against a boundary. Widening the cutters by a
        // hundredth of a millimetre opens such pinches; failing that, the layer stays whole.
        let Some((remaining, removed, hits)) = [0., SEAM]
            .into_iter()
            .find_map(|widen| carve(&layers[lower].plot, &cutters, widen, collidable))
        else {
            continue;
        };
        if removed.is_empty() {
            continue;
        }
        for (&upper, hit) in resting.iter().zip(hits) {
            if hit {
                layers[upper].bottom = layers[upper].bottom.min(layers[lower].bottom);
            }
        }
        cuts.push((lower, remaining, removed));
    }
    for layer in layers.iter().filter(|l| !l.ground) {
        if layer.bottom < layer.original.vector("position", [0.; 3])[2] {
            set_range(&mut children[layer.child], layer.bottom, layer.top);
        }
    }
    let mut added = Vec::new();
    let mut dropped = Vec::new();
    for (index, remaining, removed) in cuts {
        let layer = &layers[index];
        let id = layer.original.id.clone();
        let collidable = layer.original.boolean("collidable", true);
        let area = layer.original.string("area", &id);
        if remaining.is_empty() {
            // Completely covered: a collider keeps its volume unseen.
            if collidable {
                children[layer.child]
                    .attributes
                    .insert("visible".into(), Value::Boolean(false));
            } else {
                dropped.push(id);
            }
            continue;
        }
        let current = children[layer.child].clone();
        for (k, plot) in remaining.iter().enumerate() {
            let mut node = current.clone();
            let part = if k == 0 {
                id.clone()
            } else {
                format!("{id}/part-{k}")
            };
            reshape(source, &mut node, part, plot, profiles);
            if layer.ground {
                node.attributes.insert("area".into(), text(&area));
            }
            if k == 0 {
                children[layer.child] = node;
            } else {
                added.push(node);
            }
        }
        if !collidable {
            continue;
        }
        for (k, plot) in removed.iter().enumerate() {
            let mut node = layer.original.clone();
            reshape(
                source,
                &mut node,
                format!("{id}/covered-{k}"),
                plot,
                profiles,
            );
            node.attributes
                .insert("visible".into(), Value::Boolean(false));
            if layer.ground {
                node.attributes.insert("area".into(), text(&area));
            }
            added.push(node);
        }
    }
    children.retain(|n| !dropped.contains(&n.id));
    children.extend(added);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x0: f64, y0: f64, x1: f64, y1: f64) -> Plot {
        vec![vec![[x0, y0, 0.], [x1, y0, 0.], [x1, y1, 0.], [x0, y1, 0.]]]
    }

    fn slab(source: &Node, id: &str, extra: Option<(&str, Value)>) -> Node {
        let mut node = generated(
            source,
            "slab",
            id.to_owned(),
            [("thickness", Value::Number(0.05))],
        );
        if let Some((k, v)) = extra {
            node.attributes.insert(k.into(), v);
        }
        node
    }

    fn piece(source: &Node, id: &str, bottom: f64, top: f64, collidable: bool) -> Node {
        generated(
            source,
            "extrusion",
            id.to_owned(),
            [
                ("position", vector([0., 0., bottom])),
                ("distance", Value::Number(top - bottom)),
                ("collidable", Value::Boolean(collidable)),
            ],
        )
    }

    fn area_of(profiles: &[Node], node: &Node) -> f64 {
        let id = node.text("profile").unwrap();
        let p = profiles.iter().find(|p| p.id == id).unwrap();
        let mut plot = vec![p.points("points")];
        plot.extend(p.children.iter().map(|h| h.points("points")));
        surface_area(&plot)
    }

    #[test]
    fn resting_surfacing_replaces_what_it_covers_and_floating_paint_keeps_its_gap() {
        let source = Node {
            kind: "floor".into(),
            id: "yard".into(),
            source: superspec_types::diagnostic::SourceLocation {
                line: 1,
                column: 1,
                offset: 0,
                end: None,
            },
            attributes: Default::default(),
            children: Vec::new(),
        };
        let mut children = vec![
            slab(
                &source,
                "yard/ground",
                Some(("building-roadbed", Value::Boolean(true))),
            ),
            piece(&source, "yard/route", 0., 0.004, false),
            piece(&source, "yard/route/line", 0.010, 0.012, false),
            piece(&source, "yard/kerb", 0., 0.16, true),
            piece(&source, "yard/kerb/soil", 0.16, 0.164, false),
        ];
        let pieces = vec![
            ("yard/route".to_owned(), rect(0., 4., 10., 6.)),
            ("yard/route/line".to_owned(), rect(0., 4.1, 10., 4.2)),
            ("yard/kerb".to_owned(), rect(1., 0., 3., 2.)),
            ("yard/kerb/soil".to_owned(), rect(1.2, 0.2, 2.8, 1.8)),
        ];
        let mut profiles = Vec::new();
        for (id, plot) in &pieces {
            let profile = format!("{id}/outline");
            profiles.push(outline(&source, profile.clone(), plot));
            let child = children.iter_mut().find(|n| &n.id == id).unwrap();
            child.attributes.insert("profile".into(), text(&profile));
        }
        let ring = rect(0., 0., 10., 10.).remove(0);
        cut_in(&source, &ring, &mut children, &mut profiles, &pieces);
        let node = |id: &str| children.iter().find(|n| n.id == id).unwrap();
        let range = |id: &str| {
            let n = node(id);
            let z = n.vector("position", [0.; 3])[2];
            let mm = |v: f64| (v * 1e4).round() / 1e4;
            (mm(z), mm(z + n.number("distance", 0.)))
        };
        // The road splits the ground. The visible ground keeps everything the road
        // and kerb do not cover, and the covered area stays a hidden collider.
        let visible: f64 = children
            .iter()
            .filter(|n| n.id.starts_with("yard/ground") && n.boolean("visible", true))
            .map(|n| area_of(&profiles, n))
            .sum();
        assert!((visible - (100. - 20. - 4.)).abs() < 1e-6, "{visible}");
        let hidden: Vec<_> = children
            .iter()
            .filter(|n| n.id.starts_with("yard/ground/covered-"))
            .collect();
        let hidden_area: f64 = hidden.iter().map(|n| area_of(&profiles, n)).sum();
        assert!((hidden_area - 24.).abs() < 1e-6);
        for n in &hidden {
            assert!(!n.boolean("visible", true));
            assert!(n.boolean("collidable", true));
            assert!(n.boolean("building-roadbed", false));
            assert_eq!(n.text("area"), Some("yard/ground"));
        }
        assert!(children.iter().any(|n| n.id == "yard/ground/part-1"));
        // Resting layers reach the ground's underside; their tops are unchanged.
        assert_eq!(range("yard/route"), (-0.05, 0.004));
        assert_eq!(range("yard/kerb/soil"), (-0.05, 0.164));
        assert!((area_of(&profiles, node("yard/kerb")) - (4. - 1.6 * 1.6)).abs() < 1e-6);
        let covered = node("yard/kerb/covered-0");
        assert!(!covered.boolean("visible", true));
        assert_eq!(range("yard/kerb/covered-0"), (0., 0.16));
        // The painted line floats above the asphalt and leaves it whole.
        assert_eq!(range("yard/route/line"), (0.010, 0.012));
        assert!((area_of(&profiles, node("yard/route")) - 20.).abs() < 1e-6);
    }
}
