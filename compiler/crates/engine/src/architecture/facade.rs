//! Extract compiled wall geometry for render-only catalog attachments.
use super::*;

pub(crate) struct Attachment {
    pub path: Vec<V3>,
    pub joints: Vec<usize>,
    source_face: Option<Vec<V3>>,
    pub matrix: Matrix,
    pub wall_height: Option<f64>,
    pub apertures: Vec<(String, [f64; 2])>,
}

impl Attachment {
    pub(crate) fn crosses_host(&self, fitted_path: &[V3]) -> bool {
        self.source_face
            .as_ref()
            .is_some_and(|face| guides_cross(fitted_path, face))
    }
}

const TOLERANCE: f64 = 1e-6;

impl Compiler<'_> {
    pub(super) fn facade_attachment(&self, node: &Resolved) -> Result<Attachment, Diagnostic> {
        let source = &node.source;
        let fail = |message: &str| source.fail("AML_FACADE", message);
        let Some(reference) = source.text("host") else {
            let path = self.path(source, "path")?;
            flat_path(&path).map_err(fail)?;
            return Ok(Attachment {
                path,
                joints: self.resolution.path_joints[source.text("path").unwrap()].clone(),
                source_face: None,
                matrix: node.matrix,
                wall_height: None,
                apertures: Vec::new(),
            });
        };

        let owner = self.resolution.ids[&node.id];
        let host_index = self.resolution.reference(owner, reference)?;
        let host = &self.resolution.nodes[host_index];
        let axis = self
            .wall_paths
            .get(&host_index)
            .ok_or_else(|| fail("A hosted facade needs a compiled AML wall."))?;
        if host.source.boolean("dynamic", false) {
            return Err(fail("A hosted facade needs a static AML wall."));
        }
        let outline = &self.wall_silhouettes[&host_index];
        let (lower, upper) = outline.split_at(outline.len() / 2);
        let elevation = |section: &[V3], reverse: bool| {
            let mut z = (0..section.len()).map(|i| {
                let entry = if reverse { section.len() - 1 - i } else { i };
                section[entry][1] + axis[i / 2][2]
            });
            let first = z.next().unwrap_or_default();
            z.all(|z| (z - first).abs() <= TOLERANCE).then_some(first)
        };
        let (Some(base), Some(top)) = (elevation(lower, false), elevation(upper, true)) else {
            return Err(fail(
                "A facade run needs constant sill and head elevations. Split a stepped wall at its changes in level.",
            ));
        };
        let back = source.text("face") == Some("back");
        let thickness = host.source.number("thickness", 0.22);
        let front = match host.source.text("alignment") {
            Some("left") => 0.,
            Some("right") => -thickness,
            _ => -thickness / 2.,
        };
        let out = source.number("offset", 0.);
        if out < 0. {
            return Err(fail(
                "A facade offset must extend outward from its selected wall face.",
            ));
        }
        let selected = if back {
            front + thickness + out
        } else {
            front - out
        };
        let mut path: Vec<_> = axis
            .iter()
            .zip(&self.wall_offsets[&host_index])
            .map(|(point, offset)| {
                [
                    point[0] + offset[0] * selected,
                    point[1] + offset[1] * selected,
                    base,
                ]
            })
            .collect();
        if is_closed(axis) && !is_closed(&path) {
            return Err(fail(
                "The native wall face has an open seam at its loop closure. Split the host into joined wall runs.",
            ));
        }
        flat_path(&path).map_err(fail)?;
        let axis_id = host.source.text("path").unwrap();
        let mut joints: Vec<_> = self.resolution.path_joints[axis_id]
            .iter()
            .filter_map(|&i| {
                let authored = self.resolution.paths[axis_id][i];
                axis.iter()
                    .position(|p| hypot(p[0] - authored[0], p[1] - authored[1]) <= TOLERANCE)
            })
            .collect();

        let mut source_face = None;
        if let Some(guide_id) = source.text("facade-path") {
            let mut guide = self.path(source, "facade-path")?;
            flat_path(&guide).map_err(fail)?;
            if is_closed(&guide) != is_closed(&path) {
                return Err(fail(
                    "The wall face and independent facade path must both be open or both be closed.",
                ));
            }
            if !is_closed(&guide) {
                let ends = |points: &[V3]| (points[0], points[points.len() - 1]);
                let distance = |a: V3, b: V3| hypot(a[0] - b[0], a[1] - b[1]);
                let (a, b) = ends(&path);
                let (c, d) = ends(&guide);
                if distance(a, c) + distance(b, d) > distance(a, d) + distance(b, c) + TOLERANCE {
                    return Err(fail(
                        "The independent facade path must follow the wall path's authored direction.",
                    ));
                }
            } else if winding(&path) * winding(&guide) <= 0. {
                return Err(fail(
                    "The independent facade loop must follow the wall loop's authored direction.",
                ));
            }
            if guides_cross(&guide, &path) {
                return Err(fail("The independent facade guide crosses its wall face."));
            }
            for point in &mut guide {
                point[2] = base;
            }
            source_face = Some(std::mem::replace(&mut path, guide));
            joints.clone_from(&self.resolution.path_joints[guide_id]);
        }
        if back {
            path.reverse();
            for joint in &mut joints {
                *joint = path.len() - 1 - *joint;
            }
        }
        joints.sort_unstable();
        joints.dedup();

        let mut apertures = Vec::new();
        for (index, opening) in self.resolution.nodes.iter().enumerate() {
            if opening.source.kind != "opening"
                || self
                    .resolution
                    .reference(index, opening.source.text("host").unwrap())
                    .ok()
                    != Some(host_index)
            {
                continue;
            }
            if opening.source.text("mode") == Some("recess") {
                continue;
            }
            let placement = self.resolution.node_placement(&opening.source)?;
            let points = opening_shape(&opening.source, &self.resolution).at(&opening.source)?;
            let opening_base = axis[0][2];
            let bounds =
                points
                    .into_iter()
                    .fold([f64::INFINITY, f64::NEG_INFINITY], |[lo, hi], p| {
                        let z = placement.point([p[0], 0., p[1]])[2] + opening_base - base;
                        [lo.min(z), hi.max(z)]
                    });
            apertures.push((opening.id.clone(), bounds));
        }
        Ok(Attachment {
            path,
            joints,
            source_face,
            matrix: host.matrix,
            wall_height: Some(top - base),
            apertures,
        })
    }
}

fn guides_cross(a: &[V3], b: &[V3]) -> bool {
    a.windows(2)
        .any(|a| b.windows(2).any(|b| crossing(a[0], a[1], b[0], b[1])))
}

fn is_closed(path: &[V3]) -> bool {
    length(sub(path[0], path[path.len() - 1])) <= TOLERANCE
}

fn winding(path: &[V3]) -> f64 {
    path.windows(2)
        .map(|p| p[0][0] * p[1][1] - p[1][0] * p[0][1])
        .sum()
}

fn flat_path(path: &[V3]) -> Result<(), &'static str> {
    if path.len() < 2 || path.iter().any(|p| (p[2] - path[0][2]).abs() > TOLERANCE) {
        return Err("A facade guide needs at least two points at a constant elevation.");
    }
    if path.windows(2).any(|p| length(sub(p[0], p[1])) < TOLERANCE) {
        return Err("Facade guide has a zero-length segment.");
    }

    // Only compare segments whose horizontal bounds overlap. Adjacent segments
    // share an endpoint; the fitter separately checks their turn angles.
    let closed = is_closed(path);
    let x_min = |i: usize| path[i][0].min(path[i + 1][0]);
    let mut edges: Vec<_> = (0..path.len() - 1).collect();
    edges.sort_by(|&i, &j| x_min(i).total_cmp(&x_min(j)));
    for (position, &i) in edges.iter().enumerate() {
        let [a, b] = [path[i], path[i + 1]];
        for &j in &edges[position + 1..] {
            if x_min(j) > a[0].max(b[0]) + TOLERANCE {
                break;
            }
            if i.abs_diff(j) == 1 || closed && i.abs_diff(j) == path.len() - 2 {
                continue;
            }
            let [c, d] = [path[j], path[j + 1]];
            let point_on = |p, start, end| {
                let span = sub(end, start);
                let t = dot(sub(p, start), span) / dot(span, span);
                (0. ..=1.).contains(&t) && length(sub(p, lerp(start, end, t))) <= TOLERANCE
            };
            if crossing(a, b, c, d)
                || point_on(a, c, d)
                || point_on(b, c, d)
                || point_on(c, a, b)
                || point_on(d, a, b)
            {
                return Err("Facade guide self-intersects.");
            }
        }
    }
    Ok(())
}
