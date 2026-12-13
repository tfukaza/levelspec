//! Read-only geometry views. Keep shared local buffers until after planning;
//! testing individual triangles preserves openings between disconnected parts.
use super::*;
use std::sync::Arc;
use superspec_geometry::Geometry;
use superspec_model::instances::LocalMesh;

enum Mesh {
    Imported(Arc<Geometry>),
    Placed(Arc<LocalMesh>),
}
impl Mesh {
    fn key(&self) -> usize {
        match self {
            Self::Imported(g) => Arc::as_ptr(g) as usize,
            Self::Placed(g) => Arc::as_ptr(g) as usize,
        }
    }
    fn valid_indices(&self) -> bool {
        match self {
            Self::Imported(g) => g.triangles.iter().flatten().all(|&i| i < g.points.len()),
            Self::Placed(g) => {
                g.indices.len() % 3 == 0
                    && g.indices.iter().all(|&i| (i as usize) < g.positions.len())
            }
        }
    }
    fn vertices(&self) -> &[V3] {
        match self {
            Self::Imported(g) => &g.points,
            Self::Placed(g) => &g.positions,
        }
    }
}

pub(super) struct Placement {
    mesh: Mesh,
    frame: Matrix,
    bounds: [Run; 3],
    collidable: bool,
}
impl Placement {
    fn new(mesh: Mesh, frame: Matrix, collidable: bool, local: [Run; 3]) -> Self {
        let bounds = extents(
            (0..8).map(|i| frame.point(std::array::from_fn(|axis| local[axis][(i >> axis) & 1]))),
        );
        Self {
            mesh,
            frame,
            bounds,
            collidable,
        }
    }
    fn triangles(&self, mut visit: impl FnMut([V3; 3])) {
        match &self.mesh {
            Mesh::Imported(g) => {
                for t in &g.triangles {
                    visit(t.map(|i| self.frame.point(g.points[i])));
                }
            }
            Mesh::Placed(g) => {
                for t in g.indices.as_chunks::<3>().0 {
                    visit(t.map(|i| self.frame.point(g.positions[i as usize])));
                }
            }
        }
    }
}

fn extents(points: impl Iterator<Item = V3>) -> [Run; 3] {
    let mut bounds = [[f64::INFINITY, f64::NEG_INFINITY]; 3];
    for point in points {
        for (b, x) in bounds.iter_mut().zip(point) {
            b[0] = b[0].min(x);
            b[1] = b[1].max(x);
        }
    }
    bounds
}

pub(super) fn collect(
    inputs: SurveyInputs<'_>,
    resolution: &Resolution,
) -> Result<Vec<Placement>, Diagnostic> {
    let mut placements = vec![];
    // Each placement keeps its Arc alive for the entire survey. Validate and
    // measure each shared artifact once, independent of its transforms.
    let mut local = BTreeMap::new();
    let mut place = |mesh: Mesh, frame: Matrix, collidable: bool, source: &Node, id: &str| {
        let bounds = match local.entry(mesh.key()) {
            std::collections::btree_map::Entry::Occupied(e) => *e.get(),
            std::collections::btree_map::Entry::Vacant(e) => {
                if !mesh.valid_indices() {
                    return Err(
                        source.fail("AML_GEOMETRY", format!("Invalid mesh indices on {id}."))
                    );
                }
                if mesh.vertices().is_empty() {
                    return Ok(());
                }
                *e.insert(extents(mesh.vertices().iter().copied()))
            }
        };
        placements.push(Placement::new(mesh, frame, collidable, bounds));
        Ok(())
    };
    let mut triangles = 0usize;
    for node in &resolution.nodes {
        let n = &node.source;
        if n.kind != "visual-mesh" || !n.boolean("visible", true) || n.boolean("collidable", false)
        {
            continue;
        }
        let Some(key) = n
            .text("src")
            .filter(|k| k.to_ascii_lowercase().ends_with(".glb"))
        else {
            continue;
        };
        let mesh = inputs
            .meshes
            .load(inputs.sources, key, inputs.cancelled)
            .map_err(|e| n.fail("AML_GEOMETRY", e))?;
        triangles = triangles.saturating_add(mesh.triangles.len());
        if triangles > crate::budgets::limits().generated_triangles {
            return Err(n.fail("AML_COMPLEXITY", "Compilation triangle budget exceeded."));
        }
        place(Mesh::Imported(mesh), node.matrix, false, n, &node.id)?;
    }
    for model in inputs.placements {
        for instance in &model.instances {
            if !instance.collidable && (!instance.visible || model.decals.contains(&instance.id)) {
                continue;
            }
            let frame = Matrix(std::array::from_fn(|i| {
                std::array::from_fn(|j| instance.transform[4 * i + j])
            }));
            let root = &resolution.document.root;
            let mesh = model.meshes.get(&instance.mesh).ok_or_else(|| {
                root.fail("AML_GEOMETRY", format!("Missing mesh on {}.", instance.id))
            })?;
            place(
                Mesh::Placed(mesh.clone()),
                frame,
                instance.collidable,
                root,
                &instance.id,
            )?;
        }
    }
    Ok(placements)
}

/// Clip before projecting so elevated crosspieces and slopes are tested only
/// where they actually occupy the clearance envelope.
fn clip(points: &[V3], level: f64, above: bool, out: &mut Vec<V3>) {
    out.clear();
    for (&a, &b) in points.iter().zip(points.iter().cycle().skip(1)) {
        let keep = |p: V3| if above { p[2] >= level } else { p[2] <= level };
        if keep(a) {
            out.push(a);
        }
        if keep(a) != keep(b) {
            out.push(add(a, scale(sub(b, a), (level - a[2]) / (b[2] - a[2]))));
        }
    }
}

pub(super) fn visit(
    placements: &[Placement],
    survey: [Run; 2],
    z: f64,
    mut accept: impl FnMut(&Patch),
) {
    let mut patch = Patch {
        bounds: survey,
        bottom: 0.,
        top: 0.,
        kind: Kind::Solid,
        points: vec![],
    };
    let mut scratch = Vec::new();
    for p in placements {
        if p.bounds[2][0] >= z + HEAD
            || p.bounds[2][1] < z - STEP
            || (0..2).any(|i| p.bounds[i][1] < survey[i][0] || p.bounds[i][0] > survey[i][1])
        {
            continue;
        }
        p.triangles(|points| {
            patch.bottom = points.iter().map(|v| v[2]).fold(f64::INFINITY, f64::min);
            patch.top = points
                .iter()
                .map(|v| v[2])
                .fold(f64::NEG_INFINITY, f64::max);
            if patch.bottom >= z + HEAD || patch.top < z - STEP {
                return;
            }
            if patch.top <= z + STEP {
                // Visual-only terrain cannot establish walkable support.
                if !p.collidable || patch.bottom < z - STEP {
                    return;
                }
                patch.kind = Kind::Floor;
                patch.points.clear();
                patch.points.extend(points);
            } else {
                patch.kind = Kind::Solid;
                clip(&points, z + STEP, true, &mut scratch);
                clip(&scratch, z + HEAD, false, &mut patch.points);
            }
            patch.bounds = bounds(&patch.points);
            accept(&patch);
        });
    }
}
