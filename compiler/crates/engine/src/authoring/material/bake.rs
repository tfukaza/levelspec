//! Evaluate receiver atlas rows and assemble the requested material maps.

use super::encode::{
    Encoding, byte, encode_map, encode_maps, live_operations, normal_bytes, srgb, texture_normal,
};
use super::{
    Atlas, BakedReceiver, Chart, Diagnostic, FIELD_PLANES, FieldPlan, Group, Groups, LatticePoint,
    Rasters, failure_in, lattice_points, provided_fits,
};
#[cfg(test)]
use super::{BAKED, INTRINSIC, PLANES};
use crate::{
    materialspec::program::{self, FieldValue, Inputs, Program},
    runtime::store::ContentKey,
};
use std::collections::BTreeMap;

fn inspection(
    value: &program::Outputs,
    field: &str,
    normal: [f64; 3],
    receiver: [f64; 3],
) -> Result<[f64; 3], String> {
    Ok(match field {
        "base_color" | "baseColor" => value.base_color,
        "roughness" => [value.roughness; 3],
        "metalness" => [value.metalness; 3],
        "height" => [0.5 + value.height * 50.; 3],
        "opacity" => [value.opacity; 3],
        "normal" => normal.map(|v| v * 0.5 + 0.5),
        "receiver_normal" | "receiverNormal" => value
            .receiver_normal
            .unwrap_or(receiver)
            .map(|v| v * 0.5 + 0.5),
        "emissive" => value.emissive,
        name => match value
            .fields
            .get(name)
            .ok_or_else(|| format!("Unknown inspection field {name}."))?
        {
            FieldValue::Scalar(v) => [*v; 3],
            FieldValue::Bool(v) => [if *v { 1. } else { 0. }; 3],
            FieldValue::Vec2(v) => [v[0], v[1], 0.],
            FieldValue::Vec3(v) => *v,
        },
    })
}

/// One texel row of one atlas chart. A row holds the data of the groups it was evaluated for and
/// leaves the other fields empty.
pub(super) struct Row {
    /// Texels in the row.
    pub(super) cell: usize,
    pub(super) color: Vec<u8>,
    pub(super) normal: Vec<u8>,
    pub(super) roughness: Vec<u8>,
    pub(super) metalness: Vec<u8>,
    /// Linear emission per texel; empty until a texel of the row emits, as most materials never do.
    pub(super) emitted: Vec<[f64; 3]>,
    pub(super) live: Vec<Vec<f64>>,
    pub(super) blend: bool,
    pub(super) emits: bool,
    pub(super) strength: f64,
}

impl Row {
    /// Bytes this row holds.
    pub(super) fn bytes(&self) -> usize {
        self.color.len()
            + self.normal.len()
            + self.roughness.len()
            + self.metalness.len()
            + self.emitted.len() * 24
            + self
                .live
                .iter()
                .map(|values| values.len() * 8)
                .sum::<usize>()
            + 128
    }
}

/// Rows a block evaluates together. Larger blocks reuse more neighbor heights; smaller ones bound
/// the working memory and the time between cancellation checks.
pub(super) const BLOCK_ROWS: usize = 32;

/// One texel's evaluated center.
struct Center {
    triangle: usize,
    u: f64,
    v: f64,
    normal: [f64; 3],
    value: program::Outputs,
}
impl Center {
    /// Whether this texel samples exactly the point (triangle, u, v). Gutter texels repeat their
    /// chart's edge samples and a chart below the atlas's density repeats its few samples, so
    /// neighboring texels often do; their results are copied instead of evaluated again.
    fn samples(&self, triangle: usize, u: f64, v: f64) -> bool {
        self.triangle == triangle
            && self.u.to_bits() == u.to_bits()
            && self.v.to_bits() == v.to_bits()
    }
}

/// Where a texel's result comes from when a neighbor already sampled the same point.
#[derive(Clone, Copy)]
enum Repeat {
    /// The texel before it in the row.
    Left,
    /// The same column of the row above, when that row is the block's previous row.
    Above,
}

/// The texel of `chart` next to (x, y) whose center is the sample (triangle, u, v), if there is
/// one. Texel centers are one leg step apart, so the height one step along a leg is usually an
/// adjacent texel's own height; gutters, the far side of a chart's diagonal and projected
/// texels have no such neighbor. `texel` gives the sample of a texel of the chart, as
/// [`Atlas::texel`] does.
pub(super) fn neighbor_texel(
    texel: impl Fn(usize, usize) -> (usize, f64, f64),
    chart: &Chart,
    [x, y]: [usize; 2],
    triangle: usize,
    [u, v]: [f64; 2],
) -> Option<[usize; 2]> {
    [[1i64, 0], [-1, 0], [0, 1], [0, -1]]
        .into_iter()
        .filter_map(|[dx, dy]| {
            let (nx, ny) = (x as i64 + dx, y as i64 + dy);
            (nx >= 0 && ny >= 0 && (nx as usize) < chart.width && (ny as usize) < chart.height)
                .then_some([nx as usize, ny as usize])
        })
        .find(|&[nx, ny]| {
            let (other, ou, ov) = texel(nx, ny);
            other == triangle && (ou - u).abs() <= 1e-9 && (ov - v).abs() <= 1e-9
        })
}

/// The program field a preview shows, to evaluate with the outputs; none for an output channel.
fn inspected_fields(program: &Program, inspect: Option<&str>) -> program::FieldSelection {
    inspect
        .and_then(|name| program.select_fields(&[name]).ok())
        .unwrap_or_default()
}

/// The height output at each sample, evaluated together where the program allows. `externals`
/// are read at `texels`, one per sample (both empty for a bake without external planes).
fn heights_of(
    evaluator: &mut program::Evaluator<'_>,
    samples: &[program::Sample],
    texels: &[usize],
    externals: &[&program::Plane],
) -> Result<Vec<f64>, Diagnostic> {
    if samples.is_empty() {
        return Ok(Vec::new());
    }
    let mut unused = Vec::new();
    Ok(evaluator
        .evaluate_row_with_planes(
            samples,
            texels,
            program::OutputSet::HEIGHT,
            &program::FieldSelection::default(),
            &mut unused,
            externals,
            &mut [],
        )
        .map_err(Diagnostic::from)?
        .into_iter()
        .map(|outputs| outputs.height)
        .collect())
}

/// Planes a block of rows reads and fills: the planes of external inputs, and the field planes
/// bakes keep (see [FieldPlan]); empty for bakes that read and keep none.
#[derive(Default)]
struct FieldAccess<'a> {
    /// Every plane the rows' samples read: kept fields and external inputs.
    injected: &'a [&'a program::Plane],
    /// The external inputs among `injected`. Height samples for the relief read only these, at
    /// the texel they are taken for.
    externals: &'a [&'a program::Plane],
    capture: &'a mut [program::FieldPlane],
    worker: Option<(&'a [(usize, usize)], &'a mut Vec<program::FieldPlane>)>,
}

impl<'a> FieldAccess<'a> {
    /// Access to the planes of external inputs alone.
    fn reading(externals: &'a [&'a program::Plane]) -> Self {
        Self {
            injected: externals,
            externals,
            capture: &mut [],
            worker: None,
        }
    }
}

/// Evaluates consecutive atlas rows for the groups in `groups`: the outputs those maps read, the
/// relief normal and any live arguments.
///
/// A normal needs the height one texel along each chart leg. Where that point is an adjacent
/// texel's center, the adjacent texel's height is used instead of evaluating the height graph
/// again, which is most of a bake's work otherwise. A neighbor row outside `rows` has its heights
/// evaluated here, at the same centers, so the result never depends on how rows are grouped
/// into blocks, threads or workers. Outputs no wanted group reads are never evaluated, and the
/// relief is derived only for the normal map (or a preview, which wants every group).
fn bake_block(
    evaluator: &mut program::Evaluator<'_>,
    atlas: &Atlas,
    rows: &[(usize, usize)],
    inspect: Option<&str>,
    live_fields: &program::FieldSelection,
    inspected: &program::FieldSelection,
    groups: Groups,
    fields: &mut FieldAccess<'_>,
    entry: &str,
) -> Result<Vec<Row>, Diagnostic> {
    let failure = |message: String| Diagnostic::message(entry, message);
    let live_count = live_fields.len();
    let outputs = if inspect.is_some() {
        program::OutputSet::ALL
    } else {
        groups.outputs()
    };
    let wants = |group: Group| groups.contains(group);
    let relief = wants(Group::Normal);
    let normal_map_scale = evaluator.normal_map_scale();
    // Live field values of the samples of a row, one run of live_count per sample.
    let mut live: Vec<FieldValue> = Vec::new();
    let mut inspected_values: Vec<FieldValue> = Vec::new();
    let mut baked: Vec<Row> = Vec::with_capacity(rows.len());
    let mut centers: Vec<Vec<Center>> = Vec::with_capacity(rows.len());
    // Center heights by (chart, row): this block's rows, then neighbor rows as they are needed.
    let mut heights: BTreeMap<(usize, usize), Vec<f64>> = BTreeMap::new();
    // Height slopes of each row's texels, for texels that repeat a neighbor's sample.
    let mut slopes: Vec<Vec<[f64; 2]>> = Vec::with_capacity(rows.len());
    // A sample that reads an external plane reads it at a texel, so equal sample points no longer
    // mean equal results. With such planes a texel repeats only the texel before it in its row
    // (the plane's own value there is not read) and never the row above, which would depend on
    // where blocks of rows begin.
    let reads_planes = !fields.externals.is_empty();
    let above = |row: usize| {
        !reads_planes && row > 0 && rows[row - 1] == (rows[row].0, rows[row].1.wrapping_sub(1))
    };
    for (row_number, &(chart_index, y)) in rows.iter().enumerate() {
        let chart = &atlas.charts[chart_index];
        let cell = chart.width;
        let sized = |group: Group, bytes: usize| {
            if wants(group) {
                vec![0; bytes]
            } else {
                Vec::new()
            }
        };
        let mut row = Row {
            cell,
            color: sized(Group::Color, cell * 4),
            normal: sized(Group::Normal, cell * 4),
            roughness: sized(Group::Properties, cell),
            metalness: sized(Group::Properties, cell),
            emitted: Vec::new(),
            live: vec![vec![f64::NAN; cell]; live_count],
            blend: false,
            emits: false,
            strength: 1.,
        };
        // Each row of texels has its own operation allowance, sized by its length; every sample
        // keeps its step budget.
        evaluator.replenish_row(cell);
        let mut row_centers: Vec<Center> = Vec::with_capacity(cell);
        let mut row_heights = Vec::with_capacity(cell);
        // The row's texels that sample a new point are evaluated together; the others copy a
        // neighbor's result, so which texels those are does not depend on any value.
        let texels: Vec<(usize, f64, f64)> = (0..cell).map(|x| atlas.texel(chart, x, y)).collect();
        let repeats: Vec<Option<Repeat>> = (0..cell)
            .map(|x| {
                let (triangle, u, v) = texels[x];
                let same = |other: (usize, f64, f64)| {
                    other.0 == triangle
                        && other.1.to_bits() == u.to_bits()
                        && other.2.to_bits() == v.to_bits()
                };
                if x > 0 && same(texels[x - 1]) {
                    Some(Repeat::Left)
                } else if above(row_number) && centers[row_number - 1][x].samples(triangle, u, v) {
                    Some(Repeat::Above)
                } else {
                    None
                }
            })
            .collect();
        let mut row_samples: Vec<program::Sample> = Vec::new();
        let mut row_texels: Vec<usize> = Vec::new();
        let mut sample_error = None;
        for x in 0..cell {
            if repeats[x].is_none() {
                let (triangle, u, v) = texels[x];
                match atlas.sample(triangle, u, v) {
                    Ok(sample) => {
                        row_samples.push(sample);
                        row_texels.push((chart.y + y) * atlas.width + chart.x + x);
                    }
                    Err(message) => {
                        sample_error = Some(message);
                        break;
                    }
                }
            }
        }
        // A preview computes its one field with every output; channel values are the same either way.
        let capture = if let Some((fields, patches)) = fields.worker.as_mut() {
            let start = (chart.y + y) * atlas.width + chart.x;
            let first = patches.len();
            patches.extend(fields.iter().map(|&(id, kind)| {
                program::FieldPlane::new_window(
                    id,
                    kind,
                    atlas.width * atlas.height,
                    start..start + cell,
                )
            }));
            &mut patches[first..]
        } else {
            &mut *fields.capture
        };
        let mut row_values = evaluator
            .evaluate_row_with_planes(
                &row_samples,
                &row_texels,
                outputs,
                if inspect.is_some() {
                    inspected
                } else {
                    live_fields
                },
                if inspect.is_some() {
                    &mut inspected_values
                } else {
                    &mut live
                },
                fields.injected,
                capture,
            )
            .map_err(Diagnostic::from)?;
        if let (Some(name), 1) = (inspect, inspected.len()) {
            for (value, field) in row_values.iter_mut().zip(&inspected_values) {
                value.fields.insert(name.to_owned(), field.clone());
            }
        }
        if let Some(message) = sample_error {
            return Err(failure(message));
        }
        let mut row_values = row_values.into_iter().enumerate();
        for x in 0..cell {
            let (triangle, u, v) = texels[x];
            let repeat = repeats[x];
            let (value, normal) = match repeat {
                Some(Repeat::Left) => {
                    for values in &mut row.live {
                        values[x] = values[x - 1];
                    }
                    let source: &Center = &row_centers[x - 1];
                    (source.value.clone(), source.normal)
                }
                Some(Repeat::Above) => {
                    for (values, source) in row.live.iter_mut().zip(&baked[row_number - 1].live) {
                        values[x] = source[x];
                    }
                    let source = &centers[row_number - 1][x];
                    (source.value.clone(), source.normal)
                }
                None => {
                    let (i, value) = row_values.next().expect("a value for each new sample");
                    let fields = &live[i * live_count..(i + 1) * live_count];
                    for (values, field) in row.live.iter_mut().zip(fields) {
                        values[x] = match field {
                            FieldValue::Scalar(v) => *v,
                            FieldValue::Bool(v) => f64::from(u8::from(*v)),
                            FieldValue::Vec2(v) => v[0],
                            FieldValue::Vec3(v) => v[0],
                        };
                    }
                    (value, row_samples[i].normal)
                }
            };
            if wants(Group::Properties) {
                row.roughness[x] = byte(value.roughness);
                row.metalness[x] = byte(value.metalness);
            }
            if wants(Group::Emissive) {
                row.strength = value.emissive.into_iter().fold(row.strength, f64::max);
                if value.emissive.iter().any(|v| *v > 0.) {
                    row.emits = true;
                    if row.emitted.is_empty() {
                        row.emitted = vec![[0.; 3]; cell];
                    }
                    row.emitted[x] = value.emissive;
                }
            }
            if wants(Group::Color) {
                row.blend |= value.opacity < 1.;
            }
            row_heights.push(value.height);
            row_centers.push(Center {
                triangle,
                u,
                v,
                normal,
                value,
            });
        }
        if relief {
            heights.insert((chart_index, y), row_heights);
        }
        centers.push(row_centers);
        baked.push(row);
    }
    if !relief && !wants(Group::Color) {
        return Ok(baked);
    }
    for (row_number, ((&(chart_index, y), row), row_centers)) in
        rows.iter().zip(&mut baked).zip(&centers).enumerate()
    {
        let chart = &atlas.charts[chart_index];
        // The relief samples up to two more points for each texel, and two neighbor rows.
        evaluator.replenish_row(chart.width * 4);
        // The heights one step along each leg that no adjacent texel already has, for the texels
        // that need new slopes, are evaluated together; the texels below take them in order.
        let mut direct = Vec::new();
        // A point one step along a leg that is no texel's center reads external planes at that
        // texel's leg point: the value a plane baked from another material holds for it, or
        // the texel's own in a plane that has none between texels.
        let mut direct_texels = Vec::new();
        // The adjacent texel, if any, at each of those two points, for each such texel in order.
        let mut neighbors: Vec<[Option<[usize; 2]>; 2]> = Vec::new();
        // The sample of a texel of this chart: this block's rows already hold theirs.
        let below = row_number + 1 < rows.len() && rows[row_number + 1] == (chart_index, y + 1);
        let texel_of = |nx: usize, ny: usize| -> (usize, f64, f64) {
            let held = if ny == y {
                Some(row_centers)
            } else if ny + 1 == y && above(row_number) {
                Some(&centers[row_number - 1])
            } else if ny == y + 1 && below {
                Some(&centers[row_number + 1])
            } else {
                None
            };
            match held {
                Some(held) => (held[nx].triangle, held[nx].u, held[nx].v),
                None => atlas.texel(chart, nx, ny),
            }
        };
        if relief {
            for (x, center) in row_centers.iter().enumerate() {
                let (triangle, u, v) = (center.triangle, center.u, center.v);
                if (x > 0 && row_centers[x - 1].samples(triangle, u, v))
                    || (above(row_number) && centers[row_number - 1][x].samples(triangle, u, v))
                {
                    continue;
                }
                let [step_u, step_v] = atlas.steps(triangle);
                let mut found = [None; 2];
                for (leg, target) in [[u + step_u, v], [u, v + step_v]].into_iter().enumerate() {
                    found[leg] = neighbor_texel(texel_of, chart, [x, y], triangle, target);
                    if found[leg].is_none() {
                        direct.push(
                            atlas
                                .sample(triangle, target[0], target[1])
                                .map_err(&failure)?,
                        );
                        if reads_planes {
                            let own = (chart.y + y) * atlas.width + chart.x + x;
                            direct_texels.push(program::Plane::leg(
                                atlas.width * atlas.height,
                                own,
                                leg,
                            ));
                        }
                    }
                }
                neighbors.push(found);
            }
        }
        let mut neighbors = neighbors.into_iter();
        let externals = fields.externals;
        let mut direct_heights =
            heights_of(evaluator, &direct, &direct_texels, externals)?.into_iter();
        let mut previous: Option<[f64; 3]> = None;
        let mut row_slopes: Vec<[f64; 2]> = Vec::with_capacity(row_centers.len());
        for (x, center) in row_centers.iter().enumerate() {
            let (triangle, u, v) = (center.triangle, center.u, center.v);
            let value = &center.value;
            let mut direction = [0.; 3];
            if relief {
                let [step_u, step_v] = atlas.steps(triangle);
                let mut height_at = |neighbor: Option<[usize; 2]>| -> Result<f64, Diagnostic> {
                    let Some([nx, ny]) = neighbor else {
                        return Ok(direct_heights.next().expect("a height for each new point"));
                    };
                    if !heights.contains_key(&(chart_index, ny)) {
                        // A neighbor row of another block: its center heights, as that block has them.
                        let mut row_heights: Vec<f64> = Vec::with_capacity(chart.width);
                        let mut before = None;
                        let mut points = Vec::new();
                        let mut point_texels = Vec::new();
                        let mut fresh = Vec::new();
                        for other in 0..chart.width {
                            let (triangle, u, v) = atlas.texel(chart, other, ny);
                            let key = (triangle, u.to_bits(), v.to_bits());
                            let new = before != Some(key);
                            fresh.push(new);
                            if new {
                                points.push(atlas.sample(triangle, u, v).map_err(&failure)?);
                                if reads_planes {
                                    point_texels
                                        .push((chart.y + ny) * atlas.width + chart.x + other);
                                }
                            }
                            before = Some(key);
                        }
                        let mut computed =
                            heights_of(evaluator, &points, &point_texels, externals)?.into_iter();
                        for (other, new) in fresh.into_iter().enumerate() {
                            let height = if new {
                                computed.next().expect("a height for each new point")
                            } else {
                                row_heights[other - 1]
                            };
                            row_heights.push(height);
                        }
                        heights.insert((chart_index, ny), row_heights);
                    }
                    Ok(heights[&(chart_index, ny)][nx])
                };
                let [hu, hv] = if x > 0 && row_centers[x - 1].samples(triangle, u, v) {
                    row_slopes[x - 1]
                } else if above(row_number) && centers[row_number - 1][x].samples(triangle, u, v) {
                    slopes[row_number - 1][x]
                } else {
                    let [along_u, along_v] = neighbors.next().expect("neighbors of each new texel");
                    [height_at(along_u)?, height_at(along_v)?]
                };
                row_slopes.push([hu, hv]);
                direction = atlas
                    .normal(
                        triangle,
                        (hu - value.height) / step_u,
                        (hv - value.height) / step_v,
                    )
                    .map_err(&failure)?;
                if let Some(adjusted) = value.receiver_normal {
                    let [tangent, bitangent] = atlas.frame(triangle).map_err(&failure)?;
                    direction = program::orient_relief(
                        direction,
                        tangent,
                        bitangent,
                        center.normal,
                        adjusted,
                    )
                    .map_err(|message| failure(message.into()))?;
                }
                if let Some(offset) = value.normal_offset {
                    let [tangent, bitangent] = atlas.frame(triangle).map_err(&failure)?;
                    direction =
                        program::bend_shaded(direction, tangent, bitangent, center.normal, offset)
                            .map_err(|message| failure(message.into()))?;
                }
            }
            if wants(Group::Color) {
                let rgb = if let Some(field) = inspect {
                    inspection(value, field, direction, center.normal).map_err(&failure)?
                } else {
                    value.base_color
                };
                row.color[x * 4..x * 4 + 3].copy_from_slice(&rgb.map(srgb));
                row.color[x * 4 + 3] = byte(value.opacity);
            }
            if relief {
                let texel = [chart.x + x, chart.y + y];
                let encoded = texture_normal(direction, normal_map_scale);
                row.normal[x * 4..x * 4 + 4]
                    .copy_from_slice(&normal_bytes(encoded, previous, texel));
                previous = Some(encoded);
            }
        }
        slopes.push(row_slopes);
    }
    Ok(baked)
}

/// Whether a program queries the receiver's own creases, edges, seams and contacts.
pub(super) fn queries_features(program: &Program) -> bool {
    let inputs = &program.metadata().required_inputs;
    inputs.iter().any(|input| input == "features")
}

/// An evaluator of `program` over a receiver: feature queries see the receiver's own creases
/// and open edges, from the same world-space positions the atlas samples, and its named
/// features. Both are derived and indexed once with the layout (see [`Atlas::features`]), not
/// for each bake or thread.
pub(super) fn receiver_evaluator<'a>(
    program: &'a Program,
    inputs: &'a Inputs,
    atlas: &'a Atlas,
) -> Result<program::Evaluator<'a>, program::ProgramDiagnostic> {
    receiver_evaluator_with_names(program, inputs, atlas, &atlas.named)
}

pub(super) fn receiver_evaluator_with_names<'a>(
    program: &'a Program,
    inputs: &'a Inputs,
    atlas: &'a Atlas,
    named: &'a program::NamedFeatures,
) -> Result<program::Evaluator<'a>, program::ProgramDiagnostic> {
    static NONE: std::sync::OnceLock<program::FeatureSet> = std::sync::OnceLock::new();
    let features = if queries_features(program) {
        atlas.features().0
    } else {
        NONE.get_or_init(program::FeatureSet::default)
    };
    program.evaluator_with_feature_sets(inputs, features, named)
}

/// Live renderer arguments are fields; previews of a single field carry no live operations.
pub(super) fn live_field_names<'a>(program: &'a Program, inspect: Option<&str>) -> Vec<&'a str> {
    let mut live_fields: Vec<&str> = Vec::new();
    if inspect.is_none() {
        for operation in &program.metadata().live {
            for field in operation.inputs.values() {
                if !live_fields.contains(&field.as_str()) {
                    live_fields.push(field);
                }
            }
        }
    }
    live_fields
}

/// What a map's bake reads from the request: the parameters, seed and source edges of the outputs
/// (and, for the live group, fields) it is baked from.
pub(super) fn group_dependencies(
    table: &program::DependencyTable,
    group: Group,
    live_fields: &[&str],
) -> program::Dependencies {
    let mut found = program::Dependencies::default();
    for name in group_outputs(group) {
        if let Some(dependencies) = table.outputs.get(*name) {
            found = found.union(dependencies);
        }
    }
    if group == Group::Live {
        for field in live_fields {
            if let Some(dependencies) = table.fields.get(*field) {
                found = found.union(dependencies);
            }
        }
    }
    found
}

pub(super) fn group_outputs(group: Group) -> &'static [&'static str] {
    match group {
        Group::Color => &["base_color", "opacity"],
        Group::Normal => &["height", "receiver_normal", "normal_offset"],
        Group::Properties => &["roughness", "metalness"],
        Group::Emissive => &["emissive"],
        Group::Live => &[],
        Group::Inspection => &[
            "base_color",
            "opacity",
            "height",
            "receiver_normal",
            "normal_offset",
            "roughness",
            "metalness",
            "emissive",
        ],
    }
}

/// Every chart row of an atlas as (chart, row), in the order rows are merged.
pub(super) fn atlas_rows(atlas: &Atlas) -> Vec<(usize, usize)> {
    atlas
        .charts
        .iter()
        .enumerate()
        .flat_map(|(chart, placed)| (0..placed.height).map(move |y| (chart, y)))
        .collect()
}

/// Evaluates share `share.0` of `share.1` equal runs of consecutive rows for the data of `groups`,
/// with the total row count.
pub(super) fn bake_rows(
    program: &Program,
    inputs: &Inputs,
    atlas: &Atlas,
    inspect: Option<&str>,
    share: (usize, usize),
    groups: Groups,
    externals: &[&program::Plane],
    cancelled: &dyn Fn() -> bool,
) -> Result<(usize, Vec<(usize, Row)>), Diagnostic> {
    let entry = program.metadata().entry.as_str();
    let failure = |message: String| Diagnostic::message(entry, message);
    let live_fields = live_field_names(program, inspect);
    let live_selection = if groups.contains(Group::Live) {
        program.select_fields(&live_fields).map_err(&failure)?
    } else {
        program::FieldSelection::default()
    };
    let rows = atlas_rows(atlas);
    let inspected = inspected_fields(program, inspect);
    let mut evaluator = receiver_evaluator(program, inputs, atlas).map_err(Diagnostic::from)?;
    // Shares are consecutive rows, so only a share's first and last rows look outside it.
    let (first, last) = (
        rows.len() * share.0 / share.1,
        rows.len() * (share.0 + 1) / share.1,
    );
    let mut baked = Vec::with_capacity(last - first);
    for (block, block_rows) in rows[first..last].chunks(BLOCK_ROWS).enumerate() {
        if cancelled() {
            return Err(failure("Material authoring cancelled.".into()));
        }
        let start = first + block * BLOCK_ROWS;
        let block = bake_block(
            &mut evaluator,
            atlas,
            block_rows,
            inspect,
            &live_selection,
            &inspected,
            groups,
            &mut FieldAccess::reading(externals),
            entry,
        )?;
        baked.extend(
            block
                .into_iter()
                .enumerate()
                .map(|(i, row)| (start + i, row)),
        );
    }
    Ok((rows.len(), baked))
}

pub(super) type BakedMaps = Vec<(Group, BakedReceiver)>;
type CapturedPlanes = Vec<(ContentKey, program::FieldPlane, bool)>;

/// Bakes the maps of `wanted` from rows evaluated here (or `provided`, evaluated elsewhere), and
/// evaluates only the outputs those maps read. Every map equals the one a bake of all maps makes.
#[allow(clippy::too_many_arguments)]
pub(super) fn bake_groups(
    program: &Program,
    inputs: &Inputs,
    atlas: &Atlas,
    inspect: Option<&str>,
    threads: usize,
    compact: bool,
    [wanted, evaluable]: [Groups; 2],
    provided: Option<(Groups, Vec<Row>)>,
    field_plan: Option<&FieldPlan>,
    externals: &[&program::Plane],
    capture_budget: &mut usize,
    rasters: &mut Rasters,
    bake_run: &super::artifacts::BakeRun,
    cancelled: &dyn Fn() -> bool,
) -> Result<(BakedMaps, CapturedPlanes), Diagnostic> {
    let evaluation = bake_run.evaluation(&program.metadata().entry);
    let failure = |message: String| Diagnostic::message(&program.metadata().entry, message);
    let pixels = atlas.width * atlas.height;
    let live_fields = live_field_names(program, inspect);
    // The per-texel data maps are baked from. Without live operations there is nothing to
    // evaluate for the live group.
    let data_of = |groups: Groups| {
        if live_fields.is_empty() {
            groups.rows().without(Group::Live)
        } else {
            groups.rows()
        }
    };
    // Rows evaluated elsewhere are merged exactly like rows evaluated here; a set that does not
    // fit this atlas or lacks data is ignored and the rows are evaluated here instead.
    let provided = provided.filter(|(have, provided)| {
        provided_fits(atlas, wanted, live_fields.len(), *have, provided)
    });
    // Rows evaluated here read only the planes this call was given (`externals`), so they are
    // evaluated for the maps those planes serve; `evaluable` is every wanted map unless the
    // request binds planes that only some maps read.
    let wanted = if provided.is_some() {
        wanted
    } else {
        evaluable
    };
    #[cfg(test)]
    BAKED.with(|baked| baked.borrow_mut().push(wanted));
    let mut data = data_of(wanted);
    let gpu = if provided.is_none()
        && inspect.is_none()
        && externals.is_empty()
        && field_plan.is_none_or(|p| p.injected.is_empty() && p.completing.is_empty())
    {
        super::gpu::bake(program, inputs, atlas, data, bake_run, cancelled)
    } else {
        super::gpu::Maps::default()
    };
    let gpu_color = gpu.color.is_some();
    let gpu_properties = gpu.properties.is_some();
    let gpu_normal = gpu.normal.is_some();
    let gpu_emission = gpu.emission.is_some();
    let gpu_live = gpu.live_gpu_produced;
    if gpu_color {
        data = data.without(Group::Color);
    }
    if gpu_properties {
        data = data.without(Group::Properties);
    }
    // A checked, covered receiver with no authored relief has a known tangent-space
    // normal. Reproduce the canonical dither without sampling the whole graph again.
    let flat_normal = data.contains(Group::Normal)
        && (gpu_color || gpu_properties || gpu_emission || gpu_live)
        && !program.metadata().outputs.iter().any(|name| {
            matches!(
                name.as_str(),
                "height" | "receiver_normal" | "normal_offset"
            )
        });
    if gpu_normal || flat_normal {
        data = data.without(Group::Normal);
    }
    // The language default is exactly black. Once native evaluation has checked
    // the receiver, a missing emissive expression needs no extra CPU row pass.
    let default_emission = (gpu_color || gpu_normal || gpu_properties || gpu_live)
        && !program
            .metadata()
            .outputs
            .iter()
            .any(|name| name == "emissive");
    if gpu_emission || default_emission {
        data = data.without(Group::Emissive);
    }
    let cpu_live: Vec<usize> = if data.contains(Group::Live) {
        (0..live_fields.len())
            .filter(|i| gpu.live.as_ref().is_none_or(|fields| fields[*i].is_empty()))
            .collect()
    } else {
        Vec::new()
    };
    if gpu.live.is_some() && cpu_live.is_empty() {
        data = data.without(Group::Live);
    }
    let live_selection = if data.contains(Group::Live) {
        let names: Vec<_> = cpu_live.iter().map(|i| live_fields[*i]).collect();
        program.select_fields(&names).map_err(&failure)?
    } else {
        program::FieldSelection::default()
    };
    let inspected = inspected_fields(program, inspect);
    let has = |group: Group| data.contains(group);
    let mut color = gpu.color.unwrap_or_else(|| {
        if has(Group::Color) {
            vec![0u8; pixels * 4]
        } else {
            Vec::new()
        }
    });
    // Texels outside every chart are transparent; unused normals stay flat, so mip levels that
    // average across a chart's gutter never pull in an invalid direction.
    let mut normal = gpu.normal.unwrap_or_else(|| {
        if flat_normal || has(Group::Normal) {
            [128u8, 128, 255, 0].repeat(pixels)
        } else {
            Vec::new()
        }
    });
    if flat_normal {
        for chart in &atlas.charts {
            for y in chart.y..chart.y + chart.height {
                if cancelled() {
                    return Err(failure("Material authoring cancelled.".into()));
                }
                let start = 4 * (y * atlas.width + chart.x);
                for (x, cell) in normal[start..start + 4 * chart.width]
                    .chunks_exact_mut(4)
                    .enumerate()
                {
                    cell.copy_from_slice(&normal_bytes([0., 0., 1.], None, [chart.x + x, y]));
                }
            }
        }
    }
    let mut properties = gpu.properties.unwrap_or_else(|| {
        if has(Group::Properties) {
            vec![0u8; pixels * 4]
        } else {
            Vec::new()
        }
    });
    // Emission is rare and costs 24 bytes a texel, so its buffer exists only once a row emits.
    let mut blend = false;
    let mut emits = gpu_emission;
    let (mut emission_strength, mut emitted) = gpu.emission.unwrap_or((1., Vec::new()));
    let mut live_values = gpu.live.unwrap_or_else(|| {
        vec![
            Vec::new();
            if has(Group::Live) {
                live_fields.len()
            } else {
                0
            }
        ]
    });
    for &index in &cpu_live {
        live_values[index].resize(pixels, f64::NAN);
    }
    let rows = atlas_rows(atlas);
    let mut provided = provided.map(|(_, rows)| rows.into_iter());
    let evaluator = || receiver_evaluator(program, inputs, atlas).map_err(Diagnostic::from);
    let entry = program.metadata().entry.as_str();
    let threads = threads.max(1);
    let mut serial = if (threads == 1
        || field_plan.is_some_and(|p| !p.capture.is_empty() || !p.completing.is_empty()))
        && provided.is_none()
        && !data.is_empty()
    {
        Some(evaluator()?)
    } else {
        None
    };
    // Serial bakes fill retained planes directly. Workers fill disjoint row windows.
    // Planes are sized by this atlas. As many are filled as the run's budget still allows, and
    // none when a plane could not be kept or the rows cannot be evaluated together (only that
    // path fills planes).
    let mut captured: Vec<program::FieldPlane> = Vec::new();
    let mut captured_keys: Vec<(ContentKey, bool)> = Vec::new();
    if let (Some(evaluator), Some(plan)) = (&serial, field_plan) {
        let plane_bytes = pixels * 32;
        if plane_bytes + 64 <= FIELD_PLANES.bytes && evaluator.rows_evaluate_together() {
            for (field, components, key) in &plan.capture {
                if plane_bytes > *capture_budget {
                    break;
                }
                *capture_budget -= plane_bytes;
                captured.push(program::FieldPlane::new(*field, *components, pixels));
                captured_keys.push((*key, false));
            }
            for (key, kept) in &plan.completing {
                let BakedReceiver::Plane(plane) = kept.as_ref() else {
                    continue;
                };
                if plane_bytes > *capture_budget {
                    break;
                }
                *capture_budget -= plane_bytes;
                captured.push(plane.completing());
                captured_keys.push((*key, true));
            }
        }
    }
    // The intrinsic fields among the planes being filled: the values their rasters hold at
    // this receiver's lattice points are read instead of computed (as a kept plane's are), and
    // what this bake computes at lattice points goes to the rasters when it finishes.
    let mut lattice: Vec<(usize, LatticePoint)> = Vec::new();
    let mut mapped: Vec<program::Plane> = Vec::new();
    let mut intrinsic: Vec<(usize, ContentKey)> = Vec::new();
    if let Some(plan) = field_plan.filter(|plan| !plan.intrinsic.is_empty()) {
        for (slot, plane) in captured.iter_mut().enumerate() {
            let Some(key) = plane.field().and_then(|field| plan.intrinsic.get(&field)) else {
                continue;
            };
            let Some(working) = rasters.get_mut(key) else {
                continue;
            };
            if !working.shared {
                // The first layout to bake the field: leave the mark for the next.
                working.shared = true;
                working.changed = true;
                continue;
            }
            if intrinsic.is_empty() {
                lattice = lattice_points(atlas);
            }
            let raster = &working.raster;
            let mut found = 0;
            for (texel, point) in &lattice {
                if let Some(value) = raster.get(*point) {
                    plane.put_raw(*texel, value);
                    found += 1;
                }
            }
            if found > 0 {
                mapped.push(plane.completing());
            }
            #[cfg(test)]
            INTRINSIC.with(|log| log.borrow_mut().push((lattice.len(), found)));
            intrinsic.push((slot, *key));
        }
    }
    let mut injected_planes: Vec<&program::Plane> = field_plan
        .map(|plan| {
            plan.injected
                .iter()
                .filter_map(|baked| match baked.as_ref() {
                    BakedReceiver::Plane(plane) => Some(plane),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();
    #[cfg(test)]
    let kept_planes = injected_planes.len();
    injected_planes.extend(&mapped);
    injected_planes.extend(externals);
    #[cfg(test)]
    PLANES.with(|planes| planes.borrow_mut().push((kept_planes, captured.len())));
    // Write rows in chart order, even when their blocks finish in a different order.
    let mut merge = |positions: &[(usize, usize)], rows: Vec<Row>| {
        for (&(chart, y), row) in positions.iter().zip(rows) {
            if has(Group::Emissive) && row.emits && emitted.is_empty() {
                emitted = vec![[0.; 3]; pixels];
            }
            let chart = &atlas.charts[chart];
            let start = (chart.y + y) * atlas.width + chart.x;
            for x in 0..chart.width {
                let (texel, offset) = (start + x, (start + x) * 4);
                if has(Group::Color) {
                    color[offset..offset + 4].copy_from_slice(&row.color[x * 4..x * 4 + 4]);
                }
                if has(Group::Normal) {
                    normal[offset..offset + 4].copy_from_slice(&row.normal[x * 4..x * 4 + 4]);
                }
                if has(Group::Properties) {
                    properties[offset..offset + 4].copy_from_slice(&[
                        255,
                        row.roughness[x],
                        row.metalness[x],
                        255,
                    ]);
                }
                if has(Group::Emissive) && row.emits {
                    emitted[texel] = row.emitted[x];
                }
                if has(Group::Live) {
                    for (&index, samples) in cpu_live.iter().zip(&row.live) {
                        live_values[index][texel] = samples[x];
                    }
                }
            }
            if has(Group::Emissive) {
                emission_strength = emission_strength.max(row.strength);
                emits |= row.emits;
            }
            if has(Group::Color) {
                blend |= row.blend;
            }
        }
    };
    let evaluated: &[(usize, usize)] = if data.is_empty() { &[] } else { &rows };
    let batches = evaluated.chunks(threads * BLOCK_ROWS);
    let check_cancelled = || {
        if cancelled() {
            Err(failure("Material authoring cancelled.".into()))
        } else {
            Ok(())
        }
    };
    if threads > 1 && provided.is_none() && !evaluated.is_empty() {
        let specs: Vec<_> = captured
            .iter()
            .map(|p| (p.field().expect("field capture"), p.components()))
            .collect();
        let mut merge_block =
            |block: &[(usize, usize)], (rows, patches): (Vec<Row>, Vec<program::FieldPlane>)| {
                if !captured.is_empty() {
                    for row in patches.chunks_exact(captured.len()) {
                        for (plane, patch) in captured.iter_mut().zip(row) {
                            plane.merge_capture(patch);
                        }
                    }
                }
                merge(block, rows);
            };
        let evaluate_block =
            |(block, local): (&[(usize, usize)], &mut Option<Result<_, Diagnostic>>),
             stopped: &dyn Fn() -> bool| {
                if stopped() {
                    return Err(failure("Material authoring cancelled.".into()));
                }
                let mut patches = Vec::new();
                let rows = bake_block(
                    local
                        .get_or_insert_with(&evaluator)
                        .as_mut()
                        .map_err(|error| error.clone())?,
                    atlas,
                    block,
                    inspect,
                    &live_selection,
                    &inspected,
                    data,
                    &mut FieldAccess {
                        injected: &injected_planes,
                        externals,
                        capture: &mut [],
                        worker: (!specs.is_empty()).then_some((&specs, &mut patches)),
                    },
                    entry,
                )?;
                Ok((rows, patches))
            };
        if crate::runtime::dispatch::on_authoring_worker() {
            // A receiver already on a worker uses one scratch evaluator, while keeping
            // the original row blocks and their derivative and cancellation boundaries.
            let mut local = None;
            for batch in batches {
                for block in batch.chunks(batch.len().div_ceil(threads)) {
                    merge_block(block, evaluate_block((block, &mut local), cancelled)?);
                }
            }
        } else {
            let mut evaluators: Vec<_> = (0..threads).map(|_| None).collect();
            for batch in batches {
                check_cancelled()?;
                let blocks = batch.chunks(batch.len().div_ceil(threads));
                // Each worker reuses its evaluator and holds one block until it is merged.
                let results = crate::runtime::dispatch::authoring_tasks(
                    blocks.clone().zip(&mut evaluators),
                    &evaluate_block,
                    cancelled,
                )
                .ok_or_else(|| failure("Material authoring cancelled.".into()))?;
                for (block, result) in blocks.zip(results) {
                    merge_block(block, result?);
                }
            }
        }
    } else {
        for batch in batches {
            check_cancelled()?;
            let result = if let Some(provided) = &mut provided {
                provided.by_ref().take(batch.len()).collect()
            } else {
                bake_block(
                    serial.as_mut().expect("serial evaluator"),
                    atlas,
                    batch,
                    inspect,
                    &live_selection,
                    &inspected,
                    data,
                    &mut FieldAccess {
                        injected: &injected_planes,
                        externals,
                        capture: &mut captured,
                        worker: None,
                    },
                    entry,
                )?
            };
            merge(batch, result);
        }
    }
    let dimensions = [atlas.width, atlas.height];
    let encode = |rgba, stopped: &dyn Fn() -> bool| {
        encode_map(dimensions, rgba, compact, stopped, bake_run)
            .map_err(|message| failure_in(program, message))
    };
    let mut encodings: Vec<(Group, Encoding<'_>)> = Vec::new();
    if wanted.contains(Group::Inspection) {
        encodings.push((
            Group::Inspection,
            Box::new(move |stopped| {
                let image = encode(color, stopped)?;
                Ok(BakedReceiver::Color { image, blend })
            }),
        ));
    } else {
        for group in wanted.iter() {
            let encoding: Encoding<'_> = match group {
                Group::Color => {
                    let rgba = std::mem::take(&mut color);
                    Box::new(move |stopped| {
                        let mut image = encode(rgba, stopped)?;
                        image.gpu_produced = gpu_color;
                        Ok(BakedReceiver::Color { image, blend })
                    })
                }
                Group::Normal => {
                    let rgba = std::mem::take(&mut normal);
                    Box::new(move |stopped| {
                        let mut image = encode(rgba, stopped)?;
                        image.gpu_produced = gpu_normal;
                        Ok(BakedReceiver::Normal(image))
                    })
                }
                Group::Properties => {
                    let rgba = std::mem::take(&mut properties);
                    Box::new(move |stopped| {
                        let mut image = encode(rgba, stopped)?;
                        image.gpu_produced = gpu_properties;
                        Ok(BakedReceiver::Properties(image))
                    })
                }
                Group::Emissive => {
                    let emitted = std::mem::take(&mut emitted);
                    Box::new(move |stopped| {
                        if !emits {
                            return Ok(BakedReceiver::Emissive(None));
                        }
                        let rgba = emitted
                            .into_iter()
                            .flat_map(|rgb| {
                                [
                                    srgb(rgb[0] / emission_strength),
                                    srgb(rgb[1] / emission_strength),
                                    srgb(rgb[2] / emission_strength),
                                    255,
                                ]
                            })
                            .collect();
                        let mut image = encode(rgba, stopped)?;
                        image.gpu_produced = gpu_emission;
                        Ok(BakedReceiver::Emissive(Some((emission_strength, image))))
                    })
                }
                Group::Live => {
                    let live_values = std::mem::take(&mut live_values);
                    let live_fields = live_fields.clone();
                    Box::new(move |stopped| {
                        let mut images = Vec::new();
                        let operations = live_operations(
                            program,
                            &live_fields,
                            &live_values,
                            pixels,
                            &mut |rgba| {
                                let mut image = encode(rgba, stopped)?;
                                image.gpu_produced = gpu_live;
                                let id = image.id.clone();
                                images.push(image);
                                Ok(id)
                            },
                        )?;
                        Ok(BakedReceiver::Live { images, operations })
                    })
                }
                Group::Inspection => unreachable!("handled above"),
            };
            encodings.push((group, encoding));
        }
    }
    // What this bake computed of intrinsic fields at lattice points goes to the build's rasters.
    for (slot, key) in intrinsic {
        let Some(working) = rasters.get_mut(&key) else {
            continue;
        };
        for (texel, point) in &lattice {
            if let Some(value) = captured[slot].raw(*texel) {
                if working.raster.get(*point).is_none() {
                    working.raster.put(*point, value);
                    working.changed = true;
                }
            }
        }
    }
    let planes = captured_keys
        .into_iter()
        .zip(captured)
        .map(|((key, completes), plane)| (key, plane, completes))
        .collect();
    drop(evaluation);
    let _encoding = bake_run.time(|stats| &mut stats.encode_seconds);
    let maps = encode_maps(encodings, threads, entry, cancelled)?;
    bake_run.record(|stats| stats.evaluated(maps.len()));
    Ok((maps, planes))
}
