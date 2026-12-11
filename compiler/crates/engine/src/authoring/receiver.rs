use super::{Mapping, Receiver};
use crate::materialspec::program::{self, Sample, SharedPartEdge};
use std::{collections::BTreeMap, sync::Arc};
use superspec_geometry::math::{V3, add, cross, dot, length, scale, sub, unit};
use superspec_geometry::mesh::metric_plane_axes;
use superspec_model::instances::{LocalMesh, determinant};
use superspec_types::layout::METRIC_TURN;

/// Texels of the inner chart rectangle keep this margin on every side, so filtering and mipmaps
/// read texels of the same chart.
pub const GUTTER: usize = 2;
// Half- and quarter-scale delivery filters need the neighboring physical pattern
// for three filter lobes plus bilinear sampling at the page edge.
pub(super) const PAGE_GUTTER: usize = 16;
pub(super) type PartReceivers = BTreeMap<String, Vec<String>>;

/// World-space crease context for the render receivers of one verified procedural solid.
pub(super) struct PartEdges {
    pub(super) opposites: BTreeMap<program::EdgeKey, Arc<str>>,
    pub(super) edges: Vec<SharedPartEdge>,
}

pub(super) fn shared_part_edges(
    scene: &superspec_model::Scene,
    groups: &PartReceivers,
) -> BTreeMap<String, PartEdges> {
    if groups.values().all(|members| members.len() < 2) {
        return BTreeMap::new();
    }
    let meshes: BTreeMap<_, _> = scene
        .manifest
        .meshes
        .iter()
        .filter(|mesh| mesh.visible)
        .map(|mesh| (mesh.id.as_str(), mesh))
        .collect();
    let mut result = BTreeMap::new();
    for ids in groups.values().filter(|ids| ids.len() > 1) {
        let meshes: Vec<_> = ids
            .iter()
            .filter_map(|id| meshes.get(id.as_str()))
            .collect();
        let positions: Vec<Vec<f64>> = meshes
            .iter()
            .map(|mesh| {
                scene.positions[mesh.vertex_start * 3..(mesh.vertex_start + mesh.vertex_count) * 3]
                    .iter()
                    .map(|&value| f64::from(value))
                    .collect()
            })
            .collect();
        let geometry = meshes.iter().zip(&positions).map(|(mesh, positions)| {
            (
                positions.as_slice(),
                &scene.indices[mesh.index_start..mesh.index_start + mesh.index_count],
            )
        });
        let members: Vec<Arc<str>> = meshes
            .iter()
            .map(|mesh| Arc::from(mesh.id.as_str()))
            .collect();
        for (first, second, edge) in program::shared_receiver_edges(geometry) {
            for (index, opposite) in [(first, second), (second, first)] {
                let context = result
                    .entry(meshes[index].id.clone())
                    .or_insert_with(|| PartEdges {
                        opposites: BTreeMap::new(),
                        edges: Vec::new(),
                    });
                if context.edges.len() < program::MAX_FEATURES {
                    context
                        .opposites
                        .insert(edge.key(), Arc::clone(&members[opposite]));
                    context.edges.push(edge.clone());
                }
            }
        }
    }
    result
}

pub(super) fn apply_part_edges(features: &mut Vec<program::Feature>, shared: &[SharedPartEdge]) {
    if shared.is_empty() {
        return;
    }
    let replacements: BTreeMap<_, _> = shared.iter().map(|edge| (edge.key(), edge)).collect();
    features.retain_mut(|feature| {
        if feature.kind == program::FeatureKind::Boundary {
            match replacements.get(&program::feature_edge_key(feature)) {
                Some(SharedPartEdge::Crease(crease)) => *feature = crease.clone(),
                Some(SharedPartEdge::Coplanar { .. }) => return false,
                None => (),
            }
        }
        true
    });
}

pub(super) fn record_part_receiver(
    groups: &mut PartReceivers,
    node: &str,
    owner: Option<&str>,
    receiver: &str,
) {
    if let Some(owner) = owner {
        groups
            .entry(format!("{node}/{owner}"))
            .or_default()
            .push(receiver.to_owned());
    }
}

#[cfg(test)]
#[test]
fn coplanar_part_edges_remove_only_the_paired_receiver_boundary() {
    let left = [0., 0., 0., 1., 0., 0., 1., 1., 0.];
    let right = [0., 0., 0., 1., 1., 0., 0., 1., 0.];
    let indices = [0u32, 1, 2];
    let group_left = (left.as_slice(), indices.as_slice());
    let group_right = (right.as_slice(), indices.as_slice());
    let edges: Vec<_> = program::shared_receiver_edges([group_left, group_right])
        .map(|(_, _, edge)| edge)
        .collect();
    assert!(matches!(
        edges.as_slice(),
        [SharedPartEdge::Coplanar { .. }]
    ));
    let mut features = program::receiver_features(&left, &indices);
    assert_eq!(features.len(), 3);
    apply_part_edges(&mut features, &edges);
    assert_eq!(features.len(), 2);
    assert!(
        features
            .iter()
            .all(|edge| edge.kind == program::FeatureKind::Boundary)
    );
    // A third face or a duplicate with the same winding cannot repair the split.
    assert_eq!(
        program::shared_receiver_edges([group_left, group_right, group_left]).count(),
        0
    );
    assert_eq!(
        program::shared_receiver_edges([group_left, group_left]).count(),
        0
    );
}

pub(super) const MAX_RECEIVER_INDICES: usize = 98_304;
/// The smallest chart edge in texels, gutters included.
const MIN_CHART: usize = 8;
// Long anchored faces may use spare space in their existing atlas for complete blocks
// of the physical pattern. One block at either end bounds the speculative work.
const RESERVE_CELLS: usize = 16;

#[derive(Clone, Copy, PartialEq)]
enum FacePacking {
    Standard,
    Unsnapped,
    MetricFaces,
    PagedMetric,
}

/// One atlas rectangle: a triangle, or the two coplanar triangles of a quad.
///
/// The first triangle's chosen corner sits at the rectangle's upper-left inner texel, its first
/// leg runs along +x and its second along +y (image rows); a rotated chart turns that a quarter turn
/// (first leg along +y, second along -x) so every chart lies wider than tall and shelves pack
/// densely. The second triangle shares the first's hypotenuse and is turned a further half turn,
/// so together they fill the rectangle. Turns keep the tangent frame's handedness.
#[derive(Clone, Debug)]
pub struct Chart {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
    pub first: usize,
    pub second: Option<usize>,
    pub rotated: bool,
    /// Distinct samples along the chart's width and height. A chart at least the minimum size
    /// has one per inner texel. A smaller one is padded to the minimum size but sampled at the
    /// atlas's density, so its texels repeat those samples instead of evaluating finer detail
    /// than the rest of the receiver has.
    pub samples: [usize; 2],
    /// For a chart on a pattern anchor's texel lattice: along its width and its height, how
    /// far into the inner rectangle the visible face starts and how many cells its edge is long (both
    /// in texels, neither whole in general). Texel centers are then lattice points, inside the
    /// receiver or just beyond its edge.
    pub lattice: Option<[[f64; 2]; 2]>,
    metric: Option<MetricChart>,
    /// The other triangles of a chart that is a whole flat face on the lattice.
    pub others: Vec<usize>,
    /// For a face of several triangles, the triangle each texel of the chart samples, by rows.
    pub owners: Vec<u32>,
}

impl Chart {
    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    pub(super) fn rectangular_sites(&self) -> bool {
        self.lattice.is_some() || self.metric.is_some()
    }

    /// Every triangle drawn in this chart.
    pub fn triangles(&self) -> impl Iterator<Item = usize> + '_ {
        std::iter::once(self.first)
            .chain(self.second)
            .chain(self.others.iter().copied())
    }
}

#[derive(Clone, Debug)]
struct MetricChart {
    /// Offset and extent within the inner rectangle, in atlas texels.
    bounds: [[f64; 2]; 2],
    /// The shared diagonal's inward line in unit rectangle coordinates for a pair.
    diagonal: Option<[f64; 3]>,
}

fn framed_coordinates(point: V3, [start, across, down]: [V3; 3]) -> [f64; 2] {
    let delta = sub(point, start);
    [
        dot(delta, across) / dot(across, across),
        dot(delta, down) / dot(down, down),
    ]
}

fn whole_triangle_is_stretched(points: [V3; 3], spans: [f64; 2]) -> bool {
    let first = sub(points[1], points[0]);
    let second = sub(points[2], points[0]);
    let first_length = length(first);
    let second_x = dot(first, second) / first_length;
    let second_y = length(cross(first, second)) / first_length;
    let x = spans[0] / first_length;
    let y = spans[1] / second_y;
    let shear = x * second_x / second_y;
    // For singular values a and b, (a² + b²) / (a * b) = a/b + b/a.
    // Reframe when their ratio exceeds 2:1.
    x * x + y * y + shear * shear > 2.5 * x * y
}

fn metric_frame(first: [V3; 3], second: Option<[V3; 3]>, [x, y]: [V3; 2]) -> [V3; 3] {
    let extent = |axis: V3| {
        first
            .into_iter()
            .chain(second.into_iter().flatten())
            .map(|p| dot(sub(p, first[0]), axis))
            .fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], v| {
                [low.min(v), high.max(v)]
            })
    };
    let [low_x, high_x] = extent(x);
    let [low_y, high_y] = extent(y);
    [
        add(first[0], add(scale(x, low_x), scale(y, low_y))),
        scale(x, high_x - low_x),
        scale(y, high_y - low_y),
    ]
}

fn metric_chart(
    chart: &Chart,
    points: impl Fn(usize) -> [V3; 3],
    inner: [f64; 2],
    density: f64,
    world_frame: Option<[V3; 3]>,
) -> Result<Option<([V3; 3], MetricChart)>, String> {
    let first = points(chart.first);
    let second = chart.second.map(&points);
    let frame = if let Some(frame) = world_frame {
        frame
    } else {
        let mut spans = inner;
        if chart.rotated {
            spans.swap(0, 1);
        }
        if !whole_triangle_is_stretched(first, spans)
            && !second.is_some_and(|p| whole_triangle_is_stretched(p, spans))
        {
            return Ok(None);
        }
        let a = sub(first[1], first[0]);
        let b = sub(first[2], first[0]);
        let normal = unit(cross(a, b))?;
        let x = if chart.rotated {
            unit(scale(b, -1.))?
        } else {
            unit(a)?
        };
        metric_frame(first, second, [x, cross(normal, x)])
    };
    let size = [length(frame[1]), length(frame[2])];
    let density = density.min(inner[0] / size[0]).min(inner[1] / size[1]);
    if density <= 0. {
        return Ok(None);
    }
    let bounds = std::array::from_fn(|i| {
        let span = size[i] * density;
        [(inner[i] - span) * 0.5, span]
    });
    let diagonal = second.map(|_| {
        let [a, b, c] = first.map(|p| framed_coordinates(p, frame));
        let normal = [c[1] - b[1], b[0] - c[0]];
        let offset = -(normal[0] * b[0] + normal[1] * b[1]);
        let sign = (normal[0] * a[0] + normal[1] * a[1] + offset).signum();
        [normal[0] * sign, normal[1] * sign, offset * sign]
    });
    Ok(Some((frame, MetricChart { bounds, diagonal })))
}

fn pack_charts(
    charts: &mut [Chart],
    width: usize,
    order: &[usize],
    size: impl Fn(usize) -> [usize; 2],
) -> usize {
    let (mut x, mut y, mut row) = (0usize, 0usize, 0usize);
    for &index in order {
        let [w, h] = size(index);
        if x + w > width {
            x = 0;
            y = y.saturating_add(row);
            row = 0;
        }
        let chart = &mut charts[index];
        (chart.x, chart.y, chart.width, chart.height) = (x, y, w, h);
        x += w;
        row = row.max(h);
    }
    y.saturating_add(row)
}

pub struct Atlas {
    pub mesh: Arc<LocalMesh>,
    pub receiver: Receiver,
    pub width: usize,
    pub height: usize,
    /// Texels per meter along every chart.
    pub density: f64,
    pub charts: Vec<Chart>,
    /// Receiver vertex indices of each triangle, starting at its chart corner (winding kept).
    corners: Vec<[u32; 3]>,
    /// Inner chart texels along each triangle's two legs.
    spans: Vec<[f64; 2]>,
    /// Quarter turns from a triangle's legs to the atlas axes: 0 or 1 for a chart's first triangle
    /// (unrotated or rotated chart), 2 or 3 for its half-turned second.
    turns: Vec<u8>,
    mapping: Mapping,
    domain: [f64; 2],
    gravity: [f64; 3],
    /// Minimum corner of the receiver's world-space bounds.
    origin: [f64; 3],
    /// Maximum corner of the receiver's world-space bounds.
    extent: [f64; 3],
    /// See [`Self::features`].
    features: std::sync::OnceLock<(program::FeatureSet, bool)>,
    pub(super) part_edges: Vec<SharedPartEdge>,
    /// The features the receiver's owner named, each name with its own grid.
    pub named: program::NamedFeatures,
    /// The pattern anchor's origin and axes (u, v, normal), under [`Mapping::Anchored`].
    frame: Option<([f64; 3], [[f64; 3]; 3])>,
    /// Whether each triangle's chart is on the anchor's texel lattice, and the lattice step.
    snapped: Vec<bool>,
    step: f64,
    /// See [`Self::legs`].
    framed: Vec<Option<[[f64; 3]; 3]>>,
    metric_axes: Vec<[V3; 2]>,
}
fn vertex(values: &[f64], index: u32) -> [f64; 3] {
    let start = index as usize * 3;
    values[start..start + 3].try_into().unwrap()
}

/// UV at three common points determines a triangle's entire affine UV map. Reserve
/// texels outside a face may be filled from different triangles on CPU and GPU.
fn face_uvs_agree(
    receiver: &Receiver,
    corners: &[[u32; 3]],
    members: &[usize],
    frame: [[f64; 3]; 3],
) -> bool {
    if members.len() == 1 {
        return true;
    }
    let [origin, u, v] = frame;
    let project = |triangle: usize| {
        let [a, b, c] = corners[triangle];
        let at = vertex(&receiver.positions, a);
        let ab = sub(vertex(&receiver.positions, b), at);
        let ac = sub(vertex(&receiver.positions, c), at);
        let n = cross(ab, ac);
        let nn = dot(n, n);
        [origin, add(origin, u), add(origin, v)].map(|point| {
            let p = sub(point, at);
            let b_weight = dot(cross(p, ac), n) / nn;
            let c_weight = dot(cross(ab, p), n) / nn;
            std::array::from_fn::<_, 2, _>(|channel| {
                let uv = |index: u32| receiver.uvs[2 * index as usize + channel];
                uv(a) + b_weight * (uv(b) - uv(a)) + c_weight * (uv(c) - uv(a))
            })
        })
    };
    let first = project(members[0]);
    members[1..].iter().all(|&triangle| {
        project(triangle)
            .iter()
            .flatten()
            .zip(first.iter().flatten())
            .all(|(a, b)| (a - b).abs() <= 1e-10)
    })
}

pub(super) fn inverse_point(matrix: &[f64; 16], point: [f64; 3]) -> [f64; 3] {
    let a = [matrix[0], matrix[1], matrix[2]];
    let b = [matrix[4], matrix[5], matrix[6]];
    let c = [matrix[8], matrix[9], matrix[10]];
    let p = sub(point, [matrix[12], matrix[13], matrix[14]]);
    let determinant = dot(a, cross(b, c));
    [
        dot(p, cross(b, c)) / determinant,
        dot(p, cross(c, a)) / determinant,
        dot(p, cross(a, b)) / determinant,
    ]
}

pub(super) const SWATCH_ID: &str = "studio/swatch";

pub fn swatch(domain: [f64; 2]) -> Receiver {
    Receiver {
        vertex_attributes: Default::default(),
        id: SWATCH_ID.into(),
        object_id: SWATCH_ID.into(),
        positions: vec![
            0., 0., 0., domain[0], 0., 0., domain[0], 0., domain[1], 0., 0., domain[1],
        ],
        normals: vec![0., -1., 0., 0., -1., 0., 0., -1., 0., 0., -1., 0.],
        uvs: vec![0., 0., 1., 0., 1., 1., 0., 1.],
        indices: vec![0, 1, 2, 0, 2, 3],
        object_to_world: None,
        contacts: Vec::new(),
    }
}

pub(super) fn physical_features(receiver: &Receiver, part_edges: &[SharedPartEdge]) -> (Vec<program::Feature>, bool) {
    let mut features = program::receiver_features(&receiver.positions, &receiver.indices);
    // Deriving creases stops at the limit, so reaching it may have left some out.
    let mut dropped = features.len() == program::MAX_FEATURES;
    apply_part_edges(&mut features, part_edges);
    features.extend(program::receiver_seams(
        &receiver.positions,
        &receiver.uvs,
        &receiver.indices,
    ));
    features.extend(receiver.contacts.iter().map(|contact| program::Feature {
        start: contact.start,
        end: contact.end,
        kind: program::FeatureKind::Contact,
        angle: 0.,
        normal: None,
    }));
    dropped |= features.len() > program::MAX_FEATURES;
    features.truncate(program::MAX_FEATURES);
    (features, dropped)
}

impl Atlas {
    pub(super) fn material_receiver(
        &self,
        uv: bool,
    ) -> superspec_model::instances::MaterialReceiver {
        use superspec_types::material::receiver::Frame;
        let authored_uvs = uv.then(|| {
            self.corners
                .iter()
                .flatten()
                .flat_map(|&index| {
                    let start = index as usize * 2;
                    self.receiver.uvs[start..start + 2]
                        .iter()
                        .map(|uv| *uv as f32)
                })
                .collect()
        });
        superspec_model::instances::MaterialReceiver {
            frame: Frame {
                bounds_min: self.origin,
                bounds_max: self.extent,
                object_to_world: self.receiver.object_to_world,
                anchor: self
                    .frame
                    .map(|(origin, [u, v, _])| super::Anchor { origin, u, v }),
            },
            authored_uvs,
        }
    }
    /// The atlas a bake of `request` gives `receiver`: the request's resolution, mapping, domain,
    /// gravity, profile allowance and texel density, so every consumer sizes it by one rule.
    pub fn for_request(receiver: Receiver, request: &super::Request) -> Result<Self, String> {
        Self::layout_for_request(receiver, request).map(Self::with_pixel_owners)
    }

    /// The GPU needs chart records. It only asks for a per-pixel owner table
    /// when different triangles can give its three surface-map samples different values.
    pub(super) fn layout_for_request(
        receiver: Receiver,
        request: &super::Request,
    ) -> Result<Self, String> {
        let (resolution, density, fit_density) = request.chart_sizing(&receiver.id);
        let named = request.features.get(&receiver.id).cloned();
        let part_edges = request.part_edges.get(&receiver.id);
        if part_edges.is_some_and(|edges| {
            edges.len() > program::MAX_FEATURES
                || edges.iter().any(|edge| match edge {
                    SharedPartEdge::Crease(edge) => {
                        !matches!(
                            edge.kind,
                            program::FeatureKind::Convex | program::FeatureKind::Concave
                        ) || !(0. ..=180.).contains(&edge.angle)
                            || edge.start.iter().chain(&edge.end).any(|v| !v.is_finite())
                            || edge
                                .normal
                                .is_some_and(|normal| normal.iter().any(|v| !v.is_finite()))
                    }
                    SharedPartEdge::Coplanar { start, end } => {
                        start.iter().chain(end).any(|v| !v.is_finite())
                    }
                })
        }) {
            return Err("Invalid shared part creases.".into());
        }
        let anchor = request.anchors.get(&receiver.id).copied();
        let receiver_id = receiver.id.clone();
        let mut atlas = Self::build(
            receiver,
            resolution,
            request.mapping,
            request.domain,
            request.gravity,
            request.profile,
            density,
            fit_density,
            anchor.filter(|_| request.mapping == Mapping::Anchored),
            if request.page_contexts.contains_key(&receiver_id) && request.mapping == Mapping::Metric { FacePacking::PagedMetric } else { FacePacking::Standard },
        )?;
        if let Some(edges) = part_edges {
            atlas.part_edges.clone_from(edges);
        }
        if let Some(context) = request.page_contexts.get(&atlas.receiver.id) {
            [atlas.origin, atlas.extent] = context.bounds;
            atlas.features = std::sync::OnceLock::from((program::FeatureSet::new(context.features.clone()), context.dropped));
        }
        atlas.with_named(named.as_deref().unwrap_or(&[]))
    }

    pub(super) fn with_pixel_owners(mut self) -> Self {
        for index in 0..self.charts.len() {
            self.fill_chart_owners(index);
        }
        self
    }

    /// Which triangle owns each texel of a multi-triangle lattice chart. A seam
    /// prefers the first triangle, holes extend along the row then the column.
    pub(super) fn fill_chart_owners(&mut self, index: usize) {
        let point = |index: u32| vertex(&self.receiver.positions, index);
        let corners = &self.corners;
        let framed = &self.framed;
        let chart = &mut self.charts[index];
        let Some([[into_x, across], [into_y, down]]) = chart.lattice else {
            return;
        };
        if chart.others.is_empty() {
            return;
        }
        const NONE: u32 = u32::MAX;
        let mut owners = vec![NONE; chart.width * chart.height];
        let members: Vec<usize> = chart.triangles().collect();
        for triangle in members {
            let Some([start, edge_x, edge_y]) = framed[triangle] else {
                continue;
            };
            let at = corners[triangle].map(|index| {
                let from = sub(point(index), start);
                [
                    GUTTER as f64 + into_x + dot(from, edge_x) / dot(edge_x, edge_x) * across,
                    GUTTER as f64 + into_y + dot(from, edge_y) / dot(edge_y, edge_y) * down,
                ]
            });
            let range = |axis: usize, limit: usize| {
                let low = at.iter().map(|p| p[axis]).fold(f64::INFINITY, f64::min);
                let high = at.iter().map(|p| p[axis]).fold(f64::NEG_INFINITY, f64::max);
                (low.floor().max(0.) as usize)..(high.ceil().max(0.) as usize).min(limit)
            };
            let side = |a: [f64; 2], b: [f64; 2], p: [f64; 2]| {
                (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
            };
            let turn = side(at[0], at[1], at[2]).signum();
            for y in range(1, chart.height) {
                for x in range(0, chart.width) {
                    let center = [x as f64 + 0.5, y as f64 + 0.5];
                    let inside =
                        (0..3).all(|k| side(at[k], at[(k + 1) % 3], center) * turn >= -1e-9);
                    let owner = &mut owners[y * chart.width + x];
                    if inside && *owner == NONE {
                        *owner = triangle as u32;
                    }
                }
            }
        }
        let (w, h) = (chart.width, chart.height);
        for row in owners.chunks_exact_mut(w) {
            for x in 1..w {
                if row[x] == NONE {
                    row[x] = row[x - 1];
                }
            }
            for x in (0..w - 1).rev() {
                if row[x] == NONE {
                    row[x] = row[x + 1];
                }
            }
        }
        for y in (1..h).chain((0..h - 1).rev()) {
            let from = if owners[y * w] == NONE && y > 0 && owners[(y - 1) * w] != NONE {
                y - 1
            } else if owners[y * w] == NONE && y + 1 < h {
                y + 1
            } else {
                continue;
            };
            owners.copy_within(from * w..from * w + w, y * w);
        }
        for owner in &mut owners {
            if *owner == NONE {
                *owner = chart.first as u32;
            }
        }
        chart.owners = owners;
    }

    /// Receiver vertex indices of a triangle, starting at its chart corner.
    pub fn corners(&self, triangle: usize) -> [u32; 3] {
        self.corners[triangle]
    }

    pub(super) fn metric_frame_bytes(&self) -> usize {
        self.metric_axes.len() * std::mem::size_of::<[V3; 2]>()
    }

    pub(super) fn owner_bytes(&self) -> usize {
        self.charts
            .iter()
            .map(|chart| chart.owners.capacity() * size_of::<u32>())
            .sum()
    }

    /// Quarter turns from a triangle's legs to the atlas axes (see [`Chart`]).
    pub fn turn(&self, triangle: usize) -> u8 {
        self.turns[triangle]
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn new(
        receiver: Receiver,
        resolution: usize,
        mapping: Mapping,
        domain: [f64; 2],
        gravity: [f64; 3],
        profile: super::Profile,
        texel_density: Option<f64>,
    ) -> Result<Self, String> {
        Self::build(
            receiver,
            resolution,
            mapping,
            domain,
            gravity,
            profile,
            texel_density,
            false,
            None,
            FacePacking::Standard,
        )
        .map(Self::with_pixel_owners)
    }

    /// [`Self::new`] for a receiver with a pattern anchor or a metric face lattice.
    #[allow(clippy::too_many_arguments)]
    fn build(
        receiver: Receiver,
        resolution: usize,
        mapping: Mapping,
        domain: [f64; 2],
        gravity: [f64; 3],
        profile: super::Profile,
        texel_density: Option<f64>,
        fit_density: bool,
        anchor: Option<super::Anchor>,
        packing: FacePacking,
    ) -> Result<Self, String> {
        // The anchor's frame: its origin and unit axes u, v and their normal. Without an anchor
        // the frame is the world's, so anchored coordinates are world coordinates.
        let frame = match (mapping, anchor) {
            (Mapping::Anchored, Some(anchor)) => {
                let u = unit(anchor.u)?;
                let v = unit(sub(anchor.v, scale(u, dot(anchor.v, u))))?;
                if anchor
                    .origin
                    .iter()
                    .any(|c| !c.is_finite() || c.abs() > 1e9)
                {
                    return Err("A pattern anchor needs a finite origin.".into());
                }
                Some((anchor.origin, [u, v, cross(u, v)]))
            }
            (Mapping::Anchored, None) => {
                Some(([0.; 3], [[1., 0., 0.], [0., 1., 0.], [0., 0., 1.]]))
            }
            _ => None,
        };
        // Charts go on the lattice only at exactly the requested density.
        let lattice = frame
            .filter(|_| packing == FacePacking::Standard)
            .zip(texel_density);
        if texel_density.is_some_and(|density| {
            !superspec_types::material::receiver::valid_texel_density(density)
        }) {
            return Err("Texel density must be finite and positive.".into());
        }
        if domain
            .iter()
            .any(|v| !v.is_finite() || *v <= 0. || *v > 10000.)
        {
            return Err("Physical dimensions must be positive and bounded.".into());
        }
        if let Some(max) = profile.max_resolution() {
            if !(16..=max).contains(&resolution) {
                return Err(format!("Resolution must be 16–{max}."));
            }
        }
        unit(gravity)?;
        let count = receiver.positions.len() / 3;
        if !receiver.positions.len().is_multiple_of(3)
            || receiver.normals.len() != count * 3
            || receiver.uvs.len() != count * 2
            || !receiver.indices.len().is_multiple_of(3)
            || receiver.indices.is_empty()
            || receiver.indices.len() > MAX_RECEIVER_INDICES
            || receiver.indices.iter().any(|i| *i as usize >= count)
            || receiver
                .positions
                .iter()
                .chain(&receiver.normals)
                .chain(&receiver.uvs)
                .any(|v| !v.is_finite() || v.abs() > 1e9)
        {
            return Err("Invalid or excessive receiver triangle attributes.".into());
        }
        if let Some(transform) = receiver.object_to_world {
            determinant(&transform)?;
        }
        let paged = packing == FacePacking::PagedMetric;
        let packing = if paged { FacePacking::MetricFaces } else { packing };
        let triangles = receiver.indices.len() / 3;
        let point = |index: u32| vertex(&receiver.positions, index);
        // Start each triangle at its corner closest to a right angle, so its legs are the chart's
        // axes and texels stay square on rectangular faces. Rotating keeps the winding.
        let mut corners = Vec::with_capacity(triangles);
        for triangle in receiver.indices.chunks_exact(3) {
            let skew = |first: usize| {
                let a = point(triangle[first]);
                let u = sub(point(triangle[(first + 1) % 3]), a);
                let v = sub(point(triangle[(first + 2) % 3]), a);
                (dot(u, v) / (dot(u, u) * dot(v, v)).sqrt()).abs()
            };
            let first = (0..3)
                .min_by(|a, b| skew(*a).total_cmp(&skew(*b)))
                .unwrap_or(0);
            corners.push([0, 1, 2].map(|k| triangle[(first + k) % 3]));
        }
        let legs = |corner: &[u32; 3]| {
            let a = point(corner[0]);
            [
                dot(sub(point(corner[1]), a), sub(point(corner[1]), a)).sqrt(),
                dot(sub(point(corner[2]), a), sub(point(corner[2]), a)).sqrt(),
            ]
        };
        // Pair each triangle with a coplanar neighbor across its hypotenuse whose own legs end at
        // the hypotenuse's ends in reverse: the two halves of a quad. Vertices match by position and
        // UV, so split per-face vertices pair as well as shared ones.
        let key = |index: u32| {
            let at = index as usize;
            (
                point(index).map(f64::to_bits),
                [
                    receiver.uvs[at * 2].to_bits(),
                    receiver.uvs[at * 2 + 1].to_bits(),
                ],
            )
        };
        let face_normal = |corner: &[u32; 3]| {
            let a = point(corner[0]);
            unit(cross(sub(point(corner[1]), a), sub(point(corner[2]), a)))
        };
        let metric_axes = if mapping == Mapping::Metric {
            corners
                .iter()
                .map(|corners| {
                    let [a, b, c] = corners.map(point);
                    metric_plane_axes(cross(sub(b, a), sub(c, a)))
                        .map(|(_, axes)| axes)
                        .ok_or_else(|| "Metric mapping needs a geometric face plane.".to_owned())
                })
                .collect::<Result<Vec<_>, _>>()?
        } else {
            Vec::new()
        };
        let mut by_legs: std::collections::BTreeMap<_, Vec<usize>> = Default::default();
        for (triangle, corner) in corners.iter().enumerate() {
            by_legs
                .entry((key(corner[1]), key(corner[2])))
                .or_default()
                .push(triangle);
        }
        let mut partner = vec![None; triangles];
        let mut taken = vec![false; triangles];
        for triangle in 0..triangles {
            if taken[triangle] || packing == FacePacking::MetricFaces {
                continue;
            }
            let corner = corners[triangle];
            let normal = face_normal(&corner)?;
            let found = by_legs
                .get(&(key(corner[2]), key(corner[1])))
                .into_iter()
                .flatten()
                .copied()
                .find(|other| {
                    *other != triangle
                        && !taken[*other]
                        && face_normal(&corners[*other]).is_ok_and(|n| dot(n, normal) > 1. - 1e-9)
                });
            if let Some(other) = found {
                taken[triangle] = true;
                taken[other] = true;
                partner[triangle] = Some(other);
            }
        }
        let mut charts: Vec<Chart> = Vec::new();
        let mut sizes: Vec<[f64; 2]> = Vec::new();
        let mut reserve_offsets: Vec<[usize; 2]> = Vec::new();
        // For a triangle whose chart is not laid along its own legs: the corner and the two
        // edges of the chart's rectangle, which stand in for the triangle's.
        let mut framed: Vec<Option<[[f64; 3]; 3]>> = vec![None; triangles];
        // On a pattern anchor's lattice a chart is a whole flat face: every triangle in one
        // plane of the anchor's frame that connects to the others through shared edges, in
        // the bounding rectangle of them all along the two axes of that plane. Its texels are
        // lattice cells, one each, wherever on the lattice the rectangle's corner falls, so
        // the rectangle spans the cells its edges reach into (which may be one more than its
        // length), and no texel is spent on a triangle's empty half.
        let mut faced = vec![false; triangles];
        if let Some(density) =
            texel_density.filter(|_| lattice.is_some() || packing == FacePacking::MetricFaces)
        {
            let origin = frame.map_or([0.; 3], |(origin, _)| origin);
            // In the anchored case use the authored axes. Metric faces use each plane's
            // own world-space metric axes, including inclined or rotated surfaces.
            let plane = |triangle: usize| {
                let corner = &corners[triangle];
                let normal = face_normal(corner).ok()?;
                if let Some((_, axes)) = frame {
                    let across = axes
                        .iter()
                        .position(|axis| dot(normal, *axis).abs() > 1. - 1e-9)?;
                    let signed_axis = scale(axes[across], dot(normal, axes[across]).signum());
                    Some((
                        signed_axis,
                        [axes[(across + 1) % 3], axes[(across + 2) % 3]],
                    ))
                } else {
                    Some((normal, metric_axes[triangle]))
                }
            };
            let planes: Vec<_> = (0..triangles)
                .map(|triangle| {
                    plane(triangle).map(|(normal, _)| {
                        (
                            normal.map(|v| (v * 1e9).round() as i64),
                            (dot(sub(point(corners[triangle][0]), origin), normal) * 1e6).round()
                                as i64,
                        )
                    })
                })
                .collect();
            // Triangles of one plane that share an edge (by position) are one face.
            let mut face: Vec<usize> = (0..triangles).collect();
            fn root(face: &mut [usize], mut triangle: usize) -> usize {
                while face[triangle] != triangle {
                    face[triangle] = face[face[triangle]];
                    triangle = face[triangle];
                }
                triangle
            }
            let position = |index: u32| point(index).map(f64::to_bits);
            let mut edges: std::collections::BTreeMap<_, Vec<usize>> = Default::default();
            for (triangle, corner) in corners.iter().enumerate() {
                for k in 0..3 {
                    let (a, b) = (position(corner[k]), position(corner[(k + 1) % 3]));
                    edges
                        .entry((a.min(b), a.max(b)))
                        .or_default()
                        .push(triangle);
                }
            }
            for users in edges.values() {
                for other in &users[1..] {
                    if planes[users[0]].is_some() && planes[users[0]] == planes[*other] {
                        let (a, b) = (root(&mut face, users[0]), root(&mut face, *other));
                        // The lower triangle stands for the face, so the order is the mesh's.
                        face[a.max(b)] = a.min(b);
                    }
                }
            }
            let mut faces: std::collections::BTreeMap<usize, Vec<usize>> = Default::default();
            let mut page_planes = std::collections::BTreeMap::new();
            for triangle in 0..triangles {
                if let Some(plane) = planes[triangle] {
                    // A page already bounds this patch to one physical cell. Two
                    // triangles clipped from opposite sides of a diagonal can
                    // differ at the last f64 bit; their common plane and affine
                    // UV/normal checks below still prove they share one chart.
                    let of = if paged {
                        *page_planes.entry(plane).or_insert(triangle)
                    } else {
                        root(&mut face, triangle)
                    };
                    faces.entry(of).or_default().push(triangle);
                }
            }
            for (first, members) in faces {
                let (_, [p, q]) = plane(first).expect("a triangle of a frame plane");
                let normal = face_normal(&corners[first])?;
                let extent = |axis: [f64; 3]| {
                    let along = members
                        .iter()
                        .flat_map(|triangle| corners[*triangle])
                        .map(|index| dot(sub(point(index), origin), axis));
                    let (low, high) = along
                        .fold((f64::INFINITY, f64::NEG_INFINITY), |(l, h), v| {
                            (l.min(v), h.max(v))
                        });
                    (low, high - low)
                };
                // The longer extent runs along the chart's width; +y is a quarter turn from +x
                // about the face's normal, which keeps the tangent frame's handedness.
                let x = if extent(p).1 >= extent(q).1 { p } else { q };
                let y = cross(normal, x);
                let ((low_x, width), (low_y, height)) = (extent(x), extent(y));
                if !(width > 1e-9 && height > 1e-9) {
                    continue;
                }
                let a = point(corners[first][0]);
                let start = add(
                    add(origin, scale(normal, dot(sub(a, origin), normal))),
                    add(scale(x, low_x), scale(y, low_y)),
                );
                let fit = |low: f64, length: f64| {
                    let cells = low * density;
                    // A corner within a millionth of a cell of a boundary is on it.
                    [(cells - (cells + 1e-6).floor()).max(0.), length * density]
                };
                let fits = [fit(low_x, width), fit(low_y, height)];
                let first_normal = vertex(&receiver.normals, corners[first][0]);
                let flat = members.iter().all(|&triangle| {
                    corners[triangle]
                        .iter()
                        .all(|&index| vertex(&receiver.normals, index) == first_normal)
                });
                // A smooth normal extrapolated beyond its triangle can become invalid.
                // A UV seam would let a neighbor's pattern bleed into the reserved margin.
                let frame = [start, scale(x, width), scale(y, height)];
                let can_reserve = fits.iter().any(|fit| fit[1] >= (4 * RESERVE_CELLS) as f64);
                let uniform = flat
                    && (can_reserve || packing == FacePacking::MetricFaces)
                    && face_uvs_agree(&receiver, &corners, &members, frame);
                // Joined charts extrapolate across triangle boundaries. Different
                // normals or UV gradients must keep independent filter gutters.
                if packing == FacePacking::MetricFaces && (!uniform || members.len() == 1 && !paged) {
                    continue;
                }
                let mut fits = fits;
                let size = std::array::from_fn(|axis| {
                    let [into, texels] = fits[axis];
                    if !paged {
                        return (into + texels - 1e-6).max(1e-6) / density;
                    }
                    // Both mip levels use the same world grid, even for a cell
                    // cropped by a jamb or the end of a wall.
                    let cell = ([low_x, low_y][axis] * density + 1e-6).floor();
                    let left = PAGE_GUTTER + cell.rem_euclid(4.) as usize;
                    fits[axis][0] += (left - GUTTER) as f64;
                    let occupied = (into + texels - 1e-6).ceil().max(1.) as usize;
                    let padded = (left + occupied + PAGE_GUTTER).next_multiple_of(4);
                    (padded as f64 - (2 * GUTTER) as f64 - 1e-6) / density
                });
                sizes.push(size);
                let reservable = can_reserve && uniform && !paged;
                reserve_offsets.push(std::array::from_fn(|axis| {
                    if reservable && fits[axis][1] >= (4 * RESERVE_CELLS) as f64 {
                        (([low_x, low_y][axis] * density + 1e-6)
                            .floor()
                            .rem_euclid(RESERVE_CELLS as f64)) as usize
                    } else {
                        RESERVE_CELLS
                    }
                }));
                for triangle in &members {
                    faced[*triangle] = true;
                    framed[*triangle] = Some(frame);
                }
                charts.push(Chart {
                    x: 0,
                    y: 0,
                    width: 0,
                    height: 0,
                    first,
                    second: None,
                    rotated: false,
                    samples: [1, 1],
                    lattice: Some(fits),
                    metric: None,
                    others: members[1..].to_vec(),
                    owners: Vec::new(),
                });
            }
        }
        for triangle in 0..triangles {
            if faced[triangle] || (taken[triangle] && partner[triangle].is_none()) {
                continue;
            }
            let [mut along, mut across] = legs(&corners[triangle]);
            // A partner that went to a face leaves this triangle a chart of its own.
            let partner = partner[triangle].filter(|other| !faced[*other]);
            if let Some(other) = partner {
                let [a, b] = legs(&corners[other]);
                along = along.max(a);
                across = across.max(b);
            }
            // Charts lie wider than tall: rotate when the first leg is the shorter one.
            // Legs equal up to rounding noise do not rotate, so a rigidly moved receiver keeps the
            // chart orientation of the original.
            let rotated = along < across * (1. - 1e-9);
            sizes.push(if rotated {
                [across, along]
            } else {
                [along, across]
            });
            charts.push(Chart {
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                first: triangle,
                second: partner,
                rotated,
                samples: [1, 1],
                lattice: None,
                metric: None,
                others: Vec::new(),
                owners: Vec::new(),
            });
        }
        // Metric material patterns use the same world plane for every coplanar
        // triangle. Pack the projected extents so both axes share the bake density.
        let world_charts = (mapping == Mapping::Metric).then(|| {
            charts
                .iter()
                .zip(&mut sizes)
                .map(|(chart, size)| {
                    if let Some(frame) = framed[chart.first] {
                        return frame;
                    }
                    let points = |triangle: usize| corners[triangle].map(point);
                    let first = points(chart.first);
                    let axes = if packing == FacePacking::MetricFaces {
                        // Orient a sliver's storage along its longest edge. Its
                        // material still samples the canonical metric plane.
                        let edge = [
                            sub(first[1], first[0]),
                            sub(first[2], first[1]),
                            sub(first[0], first[2]),
                        ]
                        .into_iter()
                        .max_by(|a, b| dot(*a, *a).total_cmp(&dot(*b, *b)))
                        .unwrap();
                        let along = unit(edge).expect("validated triangle");
                        let normal =
                            face_normal(&corners[chart.first]).expect("validated triangle");
                        [along, cross(normal, along)]
                    } else {
                        metric_axes[chart.first]
                    };
                    let [origin, u, v] = metric_frame(first, chart.second.map(points), axes);
                    let [width, height] = [length(u), length(v)];
                    if width < height * (1. - 1e-9) {
                        *size = [height, width];
                        [add(origin, u), v, scale(u, -1.)]
                    } else {
                        *size = [width, height];
                        [origin, u, v]
                    }
                })
                .collect::<Vec<_>>()
        });
        // One texel density for the whole receiver, the largest whose shelf packing fits the
        // requested square; tiny charts keep a minimum size, so a dense mesh may exceed it.
        let order = {
            let mut order: Vec<usize> = (0..charts.len()).collect();
            order.sort_by(|a, b| {
                sizes[*b][1]
                    .total_cmp(&sizes[*a][1])
                    .then(sizes[*b][0].total_cmp(&sizes[*a][0]))
                    .then(a.cmp(b))
            });
            order
        };
        let max_edge = superspec_codec::ktx2::MAX_EDGE;
        let pack = |width: usize, density: f64, charts: &mut [Chart]| -> usize {
            let extent = |length: f64| {
                ((length * density).ceil() as usize)
                    .saturating_add(2 * GUTTER)
                    .max(MIN_CHART)
            };
            pack_charts(charts, width, &order, |index| {
                let [w, h] = sizes[index].map(extent);
                [w.min(width), h]
            })
        };
        let longest = sizes.iter().flatten().copied().fold(0f64, f64::max);
        let ultra = profile == super::Profile::Ultra;
        let production_growth = profile.grows_production_atlas(texel_density, fit_density);
        let growth_budget = super::Profile::Ultra.atlas_pixel_allowance();
        let strict = profile != super::Profile::Preview && !fit_density;
        // Reuse the existing layout when it already meets the requested density.
        let sized = texel_density.and_then(|density| {
            let fits = |width: usize, budget: usize, charts: &mut [Chart]| {
                longest * density + (2 * GUTTER) as f64 <= width as f64
                    && pack(width, density, charts) <= width.min(budget / width)
            };
            if !ultra || fit_density {
                let candidates: Vec<usize> = std::iter::successors(Some(resolution), |width| {
                    Some(width / 2).filter(|half| *half >= 16)
                })
                .collect();
                if let Some(width) = candidates
                    .into_iter()
                    .rev()
                    .find(|&width| fits(width, profile.atlas_pixel_allowance(), &mut charts))
                {
                    return Some((width, density));
                }
            }
            if !strict {
                return None;
            }
            let power_of_two = std::iter::successors(Some(16usize), |width| {
                width.checked_mul(2).filter(|next| *next <= max_edge)
            })
            .find(|&width| fits(width, growth_budget, &mut charts));
            if let Some(width) = power_of_two {
                return Some((width, density));
            }
            // A long, narrow chart (or a collection of them) can fit a rectangular
            // texture even when no square packing reaches the authored density.
            let min_width = |length: f64| {
                ((length * density).ceil() as usize)
                    .saturating_add(2 * GUTTER)
                    .max(16)
            };
            let first = sizes.iter().map(|size| min_width(size[0])).max()?;
            if first > max_edge {
                return None;
            }
            let widths = std::iter::once(first).chain(std::iter::successors(
                Some(first.next_power_of_two()),
                |width| width.checked_mul(2).filter(|next| *next <= max_edge),
            ));
            widths
                .take_while(|&width| width <= max_edge)
                .find(|&width| {
                    sizes.iter().all(|size| min_width(size[1]) <= max_edge)
                        && pack(width, density, &mut charts) <= max_edge.min(growth_budget / width)
                })
                .map(|width| (width, density))
        });
        if let Some(density) = texel_density.filter(|_| strict && sized.is_none()) {
            // Boolean cuts can make dozens of slivers on one physical plane. Their
            // individual bounding rectangles greatly overestimate its storage.
            if mapping == Mapping::Metric && packing == FacePacking::Standard {
                return Self::build(
                    receiver,
                    resolution,
                    mapping,
                    domain,
                    gravity,
                    profile,
                    texel_density,
                    fit_density,
                    anchor,
                    FacePacking::MetricFaces,
                );
            }
            if lattice.is_none() {
                return Err(format!(
                    "Receiver {} cannot bake at {density} texels/m in one image ({} px per edge, {} decoded RGBA MiB). This receiver needs multiple texture pages or a shared metric repeat.",
                    receiver.id,
                    max_edge,
                    growth_budget * 4 / (1024 * 1024),
                ));
            }
        }
        if sized.is_none() && lattice.is_some() {
            // The receiver cannot be laid out at the requested density, so its texels are not
            // lattice cells. Use ordinary charts before fitting a reduced density.
            return Self::build(
                receiver.clone(),
                resolution,
                mapping,
                domain,
                gravity,
                profile,
                texel_density,
                fit_density,
                anchor,
                FacePacking::Unsnapped,
            );
        }
        let (width, density) = sized.unwrap_or_else(|| {
            let usable = if mapping == Mapping::Metric {
                resolution - 2 * GUTTER
            } else {
                resolution
            };
            let (mut low, mut high) = (0f64, usable as f64 / longest.max(1e-9));
            if fit_density && let Some(target) = texel_density {
                high = high.min(target);
            }
            // A receiver with many tiny charts can already need a rectangle taller
            // than the requested square just to hold its minimum allocations. Fit a
            // positive density in that same rectangle before checking the pixel budget.
            let height_limit = resolution
                .max(pack(resolution, 0., &mut charts))
                .min(max_edge)
                .min(profile.atlas_pixel_allowance() / resolution);
            for _ in 0..48 {
                let middle = (low + high) * 0.5;
                if pack(resolution, middle, &mut charts) <= height_limit {
                    low = middle;
                } else {
                    high = middle;
                }
            }
            (resolution, low)
        });
        let height = pack(width, density, &mut charts);
        let budget = if production_growth && sized.is_some() {
            growth_budget
        } else {
            profile.atlas_pixel_allowance()
        };
        if height > max_edge {
            return Err(format!(
                "The {width} × {height} material atlas exceeds the {max_edge} px delivery texture edge.",
            ));
        }
        if height > budget / width {
            return Err(format!(
                "The {width} × {height} material atlas exceeds the image allocation allowance."
            ));
        }
        // Complete blocks around the actual UV crop where they fit the same texture.
        // Prioritize both axes, then the long one, then the short one. If they don't fit
        // keep the tight layout, including its density and texture allocation.
        if reserve_offsets
            .iter()
            .flatten()
            .any(|&cells| cells < RESERVE_CELLS)
        {
            let tight: Vec<_> = charts
                .iter()
                .map(|chart| [chart.width, chart.height])
                .collect();
            for axes in [[true, true], [true, false], [false, true]] {
                let padded: Vec<_> = tight
                    .iter()
                    .enumerate()
                    .map(|(index, &size)| {
                        let candidate = std::array::from_fn::<_, 2, _>(|axis| {
                            let before = reserve_offsets
                                .get(index)
                                .map_or(RESERVE_CELLS, |o| o[axis]);
                            if !axes[axis] || before == RESERVE_CELLS {
                                return size[axis];
                            }
                            (size[axis] - 2 * GUTTER + before).next_multiple_of(RESERVE_CELLS)
                                + 2 * GUTTER
                        });
                        // Spare atlas space costs no texture memory, but its cells still need
                        // to be shaded. Limit speculative shading to 5% of this chart.
                        if candidate[0] * candidate[1] > size[0] * size[1] + size[0] * size[1] / 20
                        {
                            size
                        } else {
                            candidate
                        }
                    })
                    .collect();
                if padded == tight || padded.iter().any(|s| s[0] > width || s[1] > height) {
                    continue;
                }
                let mut order: Vec<_> = (0..padded.len()).collect();
                order.sort_by_key(|&i| (std::cmp::Reverse((padded[i][1], padded[i][0])), i));
                if pack_charts(&mut charts, width, &order, |i| padded[i]) > height {
                    pack(width, density, &mut charts);
                    continue;
                }
                for (i, chart) in charts.iter_mut().enumerate() {
                    if let Some(fits) = &mut chart.lattice {
                        for axis in 0..2 {
                            let before = reserve_offsets[i][axis];
                            if padded[i][axis] > tight[i][axis] {
                                fits[axis][0] += before as f64;
                            }
                        }
                    }
                }
                break;
            }
        }
        let width = if paged {
            charts.iter().map(|chart| chart.x + chart.width).max().unwrap_or(width)
        } else { width };
        for (i, (chart, size)) in charts.iter_mut().zip(&sizes).enumerate() {
            let inner = [chart.width - 2 * GUTTER, chart.height - 2 * GUTTER];
            chart.samples = std::array::from_fn(|axis| {
                ((size[axis] * density).ceil() as usize).clamp(1, inner[axis])
            });
            // Every texel of a chart on the lattice is its own lattice cell.
            if chart.lattice.is_some() {
                chart.samples = inner;
            } else if let Some((frame, metric)) = metric_chart(
                chart,
                |triangle| corners[triangle].map(point),
                inner.map(|span| span as f64),
                density,
                world_charts.as_ref().map(|frames| frames[i]),
            )? {
                let valid = |triangle: usize| {
                    let uvs = corners[triangle].map(|index| {
                        let p = framed_coordinates(point(index), frame);
                        let [[x, w], [y, h]] = metric.bounds;
                        [
                            ((chart.x + GUTTER) as f64 + x + p[0] * w) / width as f64,
                            1. - ((chart.y + GUTTER) as f64 + y + p[1] * h) / height as f64,
                        ]
                    });
                    superspec_geometry::mesh::mapped_triangle(uvs)
                };
                if chart.triangles().all(valid) {
                    for triangle in chart.triangles() {
                        framed[triangle] = Some(frame);
                    }
                    chart.metric = Some(metric);
                }
            }
        }
        let mut spans = vec![[1., 1.]; triangles];
        let mut turns = vec![0u8; triangles];
        let mut snapped = vec![false; triangles];
        for chart in &charts {
            // Samples per leg: footprints and height steps follow the samples, not the padding.
            let mut inner = chart.samples.map(|count| count as f64);
            if let Some(fits) = chart.lattice {
                // On the lattice a leg is as many texels long as it is cells long.
                inner = fits.map(|[_, texels]| texels);
                for triangle in chart.triangles() {
                    snapped[triangle] = true;
                    spans[triangle] = inner;
                }
                continue;
            }
            if let Some(metric) = &chart.metric {
                for triangle in chart.triangles() {
                    spans[triangle] = metric.bounds.map(|[_, span]| span);
                    turns[triangle] = METRIC_TURN;
                }
                continue;
            }
            if chart.rotated {
                inner.swap(0, 1);
            }
            let turn = u8::from(chart.rotated);
            spans[chart.first] = inner;
            turns[chart.first] = turn;
            if let Some(second) = chart.second {
                spans[second] = inner;
                turns[second] = turn + 2;
            }
        }
        let mut mesh = LocalMesh {
            vertex_attributes: Default::default(),
            positions: vec![],
            normals: vec![],
            uvs: vec![],
            colors: vec![],
            indices: vec![],
            tangents: vec![],
        };
        let mut origin = [f64::INFINITY; 3];
        let mut extent = [f64::NEG_INFINITY; 3];
        for point in receiver.positions.chunks_exact(3) {
            for axis in 0..3 {
                origin[axis] = origin[axis].min(point[axis]);
                extent[axis] = extent[axis].max(point[axis]);
            }
        }
        // Each triangle's chart corner in atlas texels, where its unit rectangle starts past
        // the gutter, and that rectangle's size in texels.
        let mut placement = vec![(0usize, 0usize, [0f64; 2], [0f64; 2]); triangles];
        for chart in &charts {
            let chart_bounds = chart
                .lattice
                .or_else(|| chart.metric.as_ref().map(|m| m.bounds));
            let (into, inner) = match chart_bounds {
                Some([[x, width], [y, height]]) => ([x, y], [width, height]),
                None => (
                    [0.; 2],
                    [
                        (chart.width - 2 * GUTTER) as f64,
                        (chart.height - 2 * GUTTER) as f64,
                    ],
                ),
            };
            for triangle in chart.triangles() {
                placement[triangle] = (chart.x, chart.y, into, inner);
            }
        }
        for (triangle, corner) in corners.iter().enumerate() {
            let a = point(corner[0]);
            unit(cross(sub(point(corner[1]), a), sub(point(corner[2]), a)))?;
            let (x0, y0, into, inner) = placement[triangle];
            // Corner, first-leg end and second-leg end in the unit inner rectangle for each turn.
            let mut local: [[f64; 2]; 3] = match turns[triangle] {
                0 => [[0., 0.], [1., 0.], [0., 1.]],
                1 => [[1., 0.], [1., 1.], [0., 0.]],
                2 => [[1., 1.], [0., 1.], [1., 0.]],
                _ => [[0., 1.], [0., 0.], [1., 1.]],
            };
            // In a chart framed by its rectangle, each corner lies where it is in that frame.
            if let Some([start, across, down]) = framed[triangle] {
                local = corner.map(|index| framed_coordinates(point(index), [start, across, down]));
            }
            for (k, index) in corner.iter().enumerate() {
                mesh.positions.push(point(*index));
                mesh.normals.push(unit(vertex(&receiver.normals, *index))?);
                mesh.colors.push([1.; 3]);
                let x = (x0 + GUTTER) as f64 + into[0] + local[k][0] * inner[0];
                let y = (y0 + GUTTER) as f64 + into[1] + local[k][1] * inner[1];
                mesh.uvs.push([x / width as f64, 1. - y / height as f64]);
                mesh.indices.push(mesh.indices.len() as u32);
            }
        }
        Ok(Self {
            mesh: Arc::new(mesh),
            receiver,
            width,
            height,
            density,
            charts,
            corners,
            spans,
            turns,
            mapping,
            domain,
            gravity,
            origin,
            extent,
            features: std::sync::OnceLock::new(),
            part_edges: Vec::new(),
            named: program::NamedFeatures::default(),
            frame,
            snapped,
            step: texel_density.map_or(0., |density| 1. / density),
            framed,
            metric_axes,
        })
    }

    /// The corner and legs a triangle's chart is laid along: its own first corner and edges,
    /// or the rectangle its chart is framed by.
    fn legs(&self, triangle: usize) -> ([f64; 3], [f64; 3], [f64; 3]) {
        match self.framed[triangle] {
            Some([start, across, down]) => (start, across, down),
            None => {
                let p = &self.mesh.positions[triangle * 3..triangle * 3 + 3];
                (p[0], sub(p[1], p[0]), sub(p[2], p[0]))
            }
        }
    }

    /// This atlas with the receiver's named features, indexed by name once for every bake of
    /// the layout. Too many segments or names, a bad name or a point that is not finite fail.
    pub fn with_named(mut self, named: &[program::NamedFeature]) -> Result<Self, String> {
        self.named = program::NamedFeatures::new(named)?;
        Ok(self)
    }

    /// The receiver's own creases, open edges, UV seams and contacts with the grid that finds
    /// them, derived once for the layout: every bake of it, and every thread of a bake, reads
    /// these. The second value says whether features were left out. A receiver has at most
    /// `MAX_FEATURES` of them: creases and open edges come first, in the order of their welded
    /// vertices, then seams, then contacts, and what does not fit is dropped from the end.
    pub fn features(&self) -> (&program::FeatureSet, bool) {
        let (set, dropped) = self.features.get_or_init(|| {
            let (features, dropped) = physical_features(&self.receiver, &self.part_edges);
            (program::FeatureSet::new(features), dropped)
        });
        (set, *dropped)
    }

    /// The triangle and leg parameters a chart texel samples. Gutter texels clamp to the nearest
    /// edge; a lone triangle's texels beyond its hypotenuse project onto it.
    pub fn texel(&self, chart: &Chart, x: usize, y: usize) -> (usize, f64, f64) {
        // On the lattice every texel is its own cell: nothing clamps or repeats, and texels past
        // the receiver's edge sample the pattern where it continues.
        if let Some([[into_x, width], [into_y, height]]) = chart.lattice {
            let s = (x as f64 + 0.5 - GUTTER as f64 - into_x) / width;
            let t = (y as f64 + 0.5 - GUTTER as f64 - into_y) / height;
            // A face's texels are along its rectangle's edges, whichever triangle each is in.
            let triangle = match chart.owners.get(y * chart.width + x) {
                Some(owner) => *owner as usize,
                None => chart.first,
            };
            return (triangle, s, t);
        }
        if let Some(metric) = &chart.metric {
            let [s, t] = std::array::from_fn(|axis| {
                let [offset, extent] = metric.bounds[axis];
                ([x, y][axis] as f64 + 0.5 - GUTTER as f64 - offset) / extent
            });
            let triangle = match (chart.second, metric.diagonal) {
                (Some(second), Some([a, b, c])) if a * s + b * t + c < 0. => second,
                _ => chart.first,
            };
            return (triangle, s, t);
        }
        let inner = [
            (chart.width - 2 * GUTTER) as f64,
            (chart.height - 2 * GUTTER) as f64,
        ];
        // A padded chart's texels snap to the centers of its samples.
        let place = |texel: usize, inner: f64, samples: usize| {
            let position = ((texel as f64 + 0.5 - GUTTER as f64) / inner).clamp(0., 1.);
            let count = samples as f64;
            if count >= inner {
                position
            } else {
                ((position * count).floor().min(count - 1.) + 0.5) / count
            }
        };
        let s = place(x, inner[0], chart.samples[0]);
        let t = place(y, inner[1], chart.samples[1]);
        // The first triangle's leg parameters; its second lies past the hypotenuse, half turned.
        let (u, v) = if chart.rotated { (t, 1. - s) } else { (s, t) };
        match chart.second {
            Some(second) if u + v > 1. => (second, 1. - u, 1. - v),
            _ if u + v > 1. => (chart.first, u / (u + v), v / (u + v)),
            _ => (chart.first, u, v),
        }
    }

    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    pub(super) fn sample_basis(&self, chart: &Chart, triangle: usize) -> Option<[Sample; 4]> {
        let [a, b, c] = self.corners[triangle].map(|i| vertex(&self.receiver.normals, i));
        if a != b || a != c || self.snapped[triangle] && !chart.rectangular_sites() {
            return None;
        }
        let corner = |x, y| {
            let (_, u, v) = self.texel(chart, x, y);
            (u, v)
        };
        let sites = if chart.rectangular_sites() {
            let (x, y) = (chart.width - 1, chart.height - 1);
            [corner(0, 0), corner(x, 0), corner(0, y), corner(x, y)]
        } else {
            [(0., 0.), (1., 0.), (0., 1.), (0., 0.)]
        };
        let [a, b, c, d] = sites.map(|(u, v)| self.sample(triangle, u, v).ok());
        Some([a?, b?, c?, d?])
    }

    /// Leg parameter steps of one texel, for height derivatives.
    pub fn steps(&self, triangle: usize) -> [f64; 2] {
        self.spans[triangle].map(|span| 1. / span)
    }

    pub fn sample(&self, triangle: usize, u: f64, v: f64) -> Result<Sample, String> {
        let indices = &self.corners[triangle];
        let a = vertex(&self.receiver.positions, indices[0]);
        let b = vertex(&self.receiver.positions, indices[1]);
        let c = vertex(&self.receiver.positions, indices[2]);
        // In a chart framed by its rectangle, (u, v) are along the rectangle's edges: the same
        // point of the triangle's plane in the triangle's own leg parameters.
        let (u, v) = match self.framed[triangle] {
            Some([start, across, down]) => {
                let (first, second) = (sub(b, a), sub(c, a));
                let from = sub(add(start, add(scale(across, u), scale(down, v))), a);
                let (ff, fs, ss) = (dot(first, first), dot(first, second), dot(second, second));
                let (pf, ps) = (dot(from, first), dot(from, second));
                let determinant = ff * ss - fs * fs;
                (
                    (pf * ss - ps * fs) / determinant,
                    (ps * ff - pf * fs) / determinant,
                )
            }
            None => (u, v),
        };
        let world = add(a, add(scale(sub(b, a), u), scale(sub(c, a), v)));
        let object = self
            .receiver
            .object_to_world
            .as_ref()
            .map(|m| inverse_point(m, world))
            .unwrap_or_else(|| sub(world, self.origin));
        let metric = self.turns[triangle] == METRIC_TURN;
        let normal_weights = if metric {
            [1. - u - v, u, v].map(|value| value.max(0.))
        } else {
            [1. - u - v, u, v]
        };
        // Opposing smooth normals can cancel at a texel, even for a valid indexed
        // triangle. Its winding supplies the normal where interpolation has none.
        let normal = unit(add(
            scale(
                vertex(&self.receiver.normals, indices[0]),
                normal_weights[0],
            ),
            add(
                scale(
                    vertex(&self.receiver.normals, indices[1]),
                    normal_weights[1],
                ),
                scale(
                    vertex(&self.receiver.normals, indices[2]),
                    normal_weights[2],
                ),
            ),
        ))
        .or_else(|_| self.face_normal(triangle))?;
        let uv = std::array::from_fn(|axis| {
            let uv = &self.receiver.uvs;
            uv[indices[0] as usize * 2 + axis] * (1. - u - v)
                + uv[indices[1] as usize * 2 + axis] * u
                + uv[indices[2] as usize * 2 + axis] * v
        });
        // In the anchor's frame, the position from its origin along its axes.
        let anchored = self.frame.map(|(origin, axes)| {
            let from = sub(world, origin);
            (
                axes.map(|axis| dot(from, axis)),
                axes.map(|axis| dot(normal, axis)),
            )
        });
        let coordinates = match (self.mapping, anchored) {
            (_, Some((coordinates, _))) => coordinates,
            (Mapping::World, _) => world,
            _ => object,
        };
        let projection_normal = match (self.mapping, self.receiver.object_to_world.as_ref()) {
            _ if anchored.is_some() => anchored.expect("an anchored sample").1,
            (Mapping::Object, Some(m)) => unit([
                dot([m[0], m[1], m[2]], normal),
                dot([m[4], m[5], m[6]], normal),
                dot([m[8], m[9], m[10]], normal),
            ])?,
            _ => normal,
        };
        let surface = match self.mapping {
            Mapping::Uv => [uv[0] * self.domain[0], uv[1] * self.domain[1]],
            Mapping::Metric => self.metric_axes[triangle].map(|axis| dot(world, axis)),
            _ => {
                if projection_normal[2].abs()
                    >= projection_normal[0].abs().max(projection_normal[1].abs())
                {
                    [coordinates[0], coordinates[1]]
                } else if projection_normal[1].abs() >= projection_normal[0].abs() {
                    [coordinates[0], coordinates[2]]
                } else {
                    [coordinates[1], coordinates[2]]
                }
            }
        };
        let [along, across] = self.spans[triangle];
        let footprint = if metric {
            let [_, first, second] = self.framed[triangle].expect("metric chart has a frame");
            (length(first) / along).max(length(second) / across)
        } else {
            (dot(sub(b, a), sub(b, a)).sqrt() / along)
                .max(dot(sub(c, a), sub(c, a)).sqrt() / across)
        };
        let uv_edge = |index: u32| {
            let data = &self.receiver.uvs;
            let start = indices[0] as usize * 2;
            let end = index as usize * 2;
            ((data[end] - data[start]).powi(2) + (data[end + 1] - data[start + 1]).powi(2)).sqrt()
        };
        let uv_footprint = match self.framed[triangle] {
            // A framed chart's texels step along its rectangle's edges, not the triangle's legs:
            // how far the mesh UVs move over one texel along each edge.
            Some([_, edge_x, edge_y]) => {
                let (first, second) = (sub(b, a), sub(c, a));
                let (ff, fs, ss) = (dot(first, first), dot(first, second), dot(second, second));
                let determinant = ff * ss - fs * fs;
                let data = &self.receiver.uvs;
                let uv_of = |index: u32, axis: usize| data[index as usize * 2 + axis];
                let moved = |edge: [f64; 3], texels: f64| {
                    let (pf, ps) = (dot(edge, first), dot(edge, second));
                    let p = (pf * ss - ps * fs) / determinant;
                    let q = (ps * ff - pf * fs) / determinant;
                    let delta = |axis: usize| {
                        p * (uv_of(indices[1], axis) - uv_of(indices[0], axis))
                            + q * (uv_of(indices[2], axis) - uv_of(indices[0], axis))
                    };
                    (delta(0).powi(2) + delta(1).powi(2)).sqrt() / texels
                };
                Some(moved(edge_x, along).max(moved(edge_y, across)))
            }
            None => Some((uv_edge(indices[1]) / along).max(uv_edge(indices[2]) / across)),
        };
        // On the lattice the pattern is sampled at the lattice point itself and at the lattice
        // step: the same bits on every receiver and at every size, whatever rounding the way
        // from texel to position took. The other inputs keep the texel's own position.
        let (surface, footprint) = if self.snapped[triangle] {
            let step = self.step;
            (
                surface.map(|position| ((position / step - 0.5).round() + 0.5) * step),
                step,
            )
        } else {
            (surface, footprint)
        };
        Ok(Sample {
            uv,
            surface,
            object,
            world,
            normal,
            footprint,
            uv_footprint,
            gravity: self.gravity,
            bounds_min: self.origin,
            bounds_max: self.extent,
        })
    }

    pub(super) fn face_normal(&self, triangle: usize) -> Result<V3, String> {
        let [a, b, c] = self.corners[triangle].map(|index| vertex(&self.receiver.positions, index));
        unit(cross(sub(b, a), sub(c, a)))
    }

    /// Height derivatives are measured along the chart edges, then resolved in its tangent frame.
    pub fn normal(&self, triangle: usize, du: f64, dv: f64) -> Result<[f64; 3], String> {
        let (_, u, v) = self.legs(triangle);
        let t = unit(u)?;
        let n = unit(cross(u, v))?;
        let b = cross(n, t);
        let gt = du / dot(u, t);
        let gb = (dv - gt * dot(v, t)) / dot(v, b);
        // Tangent-space x is atlas +x and y is atlas -y (image rows run down). Each quarter turn of
        // the legs against those axes turns the slopes with them.
        match self.turns[triangle] {
            0 | METRIC_TURN => unit([-gt, gb, 1.]),
            1 => unit([gb, gt, 1.]),
            2 => unit([gt, -gb, 1.]),
            _ => unit([-gb, -gt, 1.]),
        }
    }

    /// World-space x and y directions of the tangent space [`Self::normal`] encodes: the first
    /// edge and the reversed bitangent (atlas V runs down image rows).
    pub fn frame(&self, triangle: usize) -> Result<[[f64; 3]; 2], String> {
        let (_, u, v) = self.legs(triangle);
        let t = unit(u)?;
        let n = unit(cross(u, v))?;
        let b = cross(n, t);
        let negate = |v: [f64; 3]| v.map(|c| -c);
        Ok(match self.turns[triangle] {
            0 | METRIC_TURN => [t, negate(b)],
            1 => [negate(b), negate(t)],
            2 => [negate(t), b],
            _ => [b, t],
        })
    }
}
