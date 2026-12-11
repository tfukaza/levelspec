//! Material fields and samples prepared over a single receiver atlas.

#[cfg(test)]
use super::FIELDS_BAKED;
use super::session::json;
use super::{
    Artifact, BakedReceiver, Chart, Diagnostic, Request, RowSet, Session, StackPlanes,
    field_input_key, field_plane_key,
};
use super::{bake::receiver_evaluator_with_names, layer_compute::LayerCompute};
use crate::{
    materialspec::program::{self, FieldValue},
    runtime::store::{ContentKey, Retention},
};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use superspec_types::limits::{MAX_BAKED_FIELD_BYTES as BAKED_FIELD_BYTES, MAX_BAKED_FIELDS};
use superspec_types::material::shader::{
    MaterialBakeFieldFormat, MaterialBakeOutput, MaterialBakeRows,
};

/// Retention of field bakes (see [FieldBake]), by field: a GPU preview asks for the same fields
/// after every edit, and most edits cannot change them.
const FIELD_BAKES: Retention = Retention {
    name: "material-field-bakes",
    bytes: 32 * 1024 * 1024,
    entries: 64,
};
/// Named fields evaluated over a receiver's atlas: the data a GPU preview binds as textures for the
/// parts of a program only the CPU can evaluate (see `Program::shader_plan`).
#[derive(Clone, Debug)]
pub struct FieldBake {
    pub width: usize,
    pub height: usize,
    /// One entry per requested field, in order: `width * height` texels of four `f32` each (x, y,
    /// z, w; a scalar or bool is in x), rows from the atlas's upper edge. Texels no chart covers are zero.
    pub fields: Vec<Vec<f32>>,
}

/// WebGPU work over the same atlas as a CPU bake, before map encoding.
pub struct ComputeBakeUpload {
    pub output: MaterialBakeOutput,
    pub source: String,
    pub width: usize,
    pub height: usize,
    /// First row in the full receiver atlas and its total height.
    pub row_start: usize,
    pub atlas_height: usize,
    /// Content identity of the receiver layout, shared by its separate channel passes.
    pub atlas_key: String,
    /// Input identity of this pass, including its source, parameters and bound planes.
    pub sample_key: String,
    pub workgroup_edge: usize,
    pub samples: Vec<f32>,
    pub settings: Vec<u32>,
    /// Unfiltered CPU fields, indexed by the shader's declared binding order.
    pub fields: Vec<Vec<f32>>,
    pub field_formats: Vec<MaterialBakeFieldFormat>,
}

pub type ColorBakeUpload = ComputeBakeUpload;

struct ComputeSamples {
    values: Vec<f32>,
    settings: Vec<u32>,
    atlas_key: String,
    sample_key: String,
    row_start: usize,
    atlas_height: usize,
}

struct FieldBakeCompute<'a> {
    kernel: &'a program::ComputeBake,
    layer: Option<&'a LayerCompute>,
    output: MaterialBakeOutput,
    rows: Option<MaterialBakeRows>,
    typed: bool,
}

struct FieldArtifact<'a> {
    name: &'a str,
    key: ContentKey,
    format: MaterialBakeFieldFormat,
}

impl Session {
    /// Evaluates `names` (fields of the request's program) at every texel of the request's
    /// receiver atlas, with the request's parameters, seed, edges and gravity. The atlas, its
    /// samples and the field values are the ones a full bake uses, so a field baked here is the
    /// value the CPU bake would have computed at the same texel, at 32-bit precision. A request
    /// of several receivers is refused: a texture belongs to one atlas.
    pub fn bake_fields(
        &mut self,
        request: &Request,
        revision: u64,
        names: &[String],
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<FieldBake, Vec<Diagnostic>> {
        self.begin_authoring(revision, &request.entry)?;
        self.field_bake(request, names, assets, cancelled, None)
            .map(|(fields, _)| fields)
    }

    pub fn prepare_color_bake(
        &mut self,
        request: &Request,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ColorBakeUpload, Vec<Diagnostic>> {
        self.prepare_compute_bake_layout(request, None, None, revision, assets, cancelled)
    }

    pub fn prepare_compute_bake(
        &mut self,
        request: &Request,
        output: MaterialBakeOutput,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ComputeBakeUpload, Vec<Diagnostic>> {
        self.prepare_compute_bake_layout(request, Some(output), None, revision, assets, cancelled)
    }

    /// Stages complete horizontal rows of a large receiver atlas under the same field limit.
    pub fn prepare_compute_bake_rows(
        &mut self,
        request: &Request,
        output: MaterialBakeOutput,
        rows: MaterialBakeRows,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ComputeBakeUpload, Vec<Diagnostic>> {
        self.prepare_compute_bake_layout(
            request,
            Some(output),
            Some(rows),
            revision,
            assets,
            cancelled,
        )
    }

    fn prepare_compute_bake_layout(
        &mut self,
        request: &Request,
        typed: Option<MaterialBakeOutput>,
        rows: Option<MaterialBakeRows>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<ComputeBakeUpload, Vec<Diagnostic>> {
        let output = typed.unwrap_or_default();
        if request.inspection.is_some() || (typed.is_none() && !request.layers.is_empty()) {
            let map = match output {
                MaterialBakeOutput::BaseColor => "color",
                MaterialBakeOutput::Properties
                | MaterialBakeOutput::Roughness
                | MaterialBakeOutput::Metalness => "property",
            };
            return Err(vec![Diagnostic::message(
                &request.entry,
                format!(
                    "Compute {map} baking requires a final material before applying receiver layers."
                ),
            )]);
        }
        self.begin_authoring(revision, &request.entry)?;
        if cancelled() {
            return Err(vec![Diagnostic::message(
                &request.entry,
                "Compute bake preparation cancelled.",
            )]);
        }
        let layer = (!request.layers.is_empty())
            .then(|| self.layer_compute(request, output, assets))
            .transpose()?;
        let request = layer.as_ref().map_or(request, |layer| &layer.request);
        let program = self.program(request)?;
        let kernel = program
            .wgsl_compute_bake(output)
            .map_err(|error| vec![Diagnostic::from(error)])?;
        let names = kernel
            .fields
            .iter()
            .map(|field| field.name.clone())
            .collect::<Vec<_>>();
        let (fields, upload) = self.field_bake(
            request,
            &names,
            assets,
            cancelled,
            Some(FieldBakeCompute {
                kernel: &kernel,
                layer: layer.as_ref(),
                output,
                rows,
                typed: typed.is_some(),
            }),
        )?;
        let ComputeSamples {
            values: samples,
            settings,
            atlas_key,
            sample_key,
            row_start,
            atlas_height,
        } = upload.expect("a compute bake requested uploads");
        // Legacy color clients receive four lanes. Typed passes transport just the texture format's lanes.
        let formats = if typed.is_some() {
            kernel
                .fields
                .iter()
                .map(|field| field.format)
                .collect::<Vec<_>>()
        } else {
            vec![MaterialBakeFieldFormat::Rgba32Float; fields.fields.len()]
        };
        Ok(ComputeBakeUpload {
            output,
            source: kernel.source,
            width: fields.width,
            height: fields.height,
            row_start,
            atlas_height,
            atlas_key,
            sample_key,
            workgroup_edge: program::ComputeBake::WORKGROUP_EDGE,
            samples,
            settings,
            fields: fields.fields,
            field_formats: formats,
        })
    }

    fn field_bake(
        &mut self,
        request: &Request,
        names: &[String],
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
        compute: Option<FieldBakeCompute<'_>>,
    ) -> Result<(FieldBake, Option<ComputeSamples>), Vec<Diagnostic>> {
        let checked = super::precomputed::resolve(request, assets)?;
        let request = checked.as_ref();
        let program = self.program(request)?;
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        let layer = compute.as_ref().and_then(|compute| compute.layer);
        if names.len() > MAX_BAKED_FIELDS {
            return Err(fail(format!(
                "A field bake covers at most {MAX_BAKED_FIELDS} fields."
            )));
        }
        if request.receivers.len() > 1 {
            return Err(fail("A field bake covers one receiver.".into()));
        }
        let prepared = self.receiver_fields(request, program, layer, assets, cancelled)?;
        let program = &prepared.program;
        let inputs = &prepared.inputs;
        let atlas = prepared.atlas();
        let planes = prepared.bindings();
        let plane_keys: Vec<(String, ContentKey)> = planes
            .iter()
            .map(|(name, id)| (name.clone(), prepared.key(id)))
            .collect();
        let mut stack = StackPlanes::default();
        let wanted: Vec<&str> = names.iter().map(String::as_str).collect();
        program.select_fields(&wanted).map_err(&fail)?;
        // The request is validated whether or not its fields are kept, so it fails the same way.
        program
            .evaluator(inputs)
            .map_err(|e| vec![Diagnostic::from(e)])?;
        let range = match compute.as_ref().and_then(|compute| compute.rows) {
            None => 0..atlas.height,
            Some(MaterialBakeRows { start, count }) => {
                let start = start as usize;
                let end = start
                    .checked_add(count as usize)
                    .filter(|end| count > 0 && *end <= atlas.height)
                    .ok_or_else(|| {
                        fail(format!(
                            "Compute bake rows must be a nonempty range within the {}-row atlas.",
                            atlas.height
                        ))
                    })?;
                start..end
            }
        };
        let cropped = range.len() != atlas.height;
        let chart_rows = |chart: &Chart| {
            let first = range.start.saturating_sub(chart.y).min(chart.height);
            let end = range.end.saturating_sub(chart.y).min(chart.height);
            first..end
        };
        let pixels = atlas.width * range.len();
        if wanted.len().saturating_mul(pixels * 16) > BAKED_FIELD_BYTES {
            return Err(fail(format!(
                "These fields over this atlas exceed the {} MiB a field bake may return.",
                BAKED_FIELD_BYTES >> 20
            )));
        }
        if let Some(compute) = &compute {
            let bytes = pixels
                .saturating_mul((compute.kernel.sample_stride() + (wanted.len() + 1) * 4) * 4);
            if bytes > BAKED_FIELD_BYTES {
                return Err(fail(format!(
                    "This compute bake exceeds {} MiB of staged data.",
                    BAKED_FIELD_BYTES >> 20
                )));
            }
        }
        // A field's texels are kept under what the field reads: the atlas, the program, the
        // decoded images and the effective values of only its own parameters, seed and edges.
        let table = program.dependency_table();
        let field_inputs = program::Inputs {
            parameters: request.parameters.clone(),
            seed: request.seed,
            edges: request.edges.clone(),
            ..Default::default()
        };
        let artifacts: Vec<FieldArtifact<'_>> = wanted
            .iter()
            .map(|name| {
                let (index, field) = program
                    .metadata()
                    .fields
                    .iter()
                    .enumerate()
                    .find(|(_, field)| field.name == *name)
                    .expect("a selected field");
                let reads = &table.fields[*name];
                let key = field_input_key(
                    program,
                    reads,
                    &field_inputs,
                    |image| prepared.key(&format!("image/{image}")),
                    index,
                );
                let plane = field_plane_key(&key, &prepared.key("layout/0"), reads, &plane_keys);
                let mut digest = Sha256::new();
                digest.update(b"material-field-bake-v2");
                digest.update(plane);
                if let Some(layer) = layer.filter(|layer| !layer.follow.is_empty()) {
                    digest.update(json(&layer.follow));
                }
                if cropped {
                    digest.update(b"atlas-row-window");
                    digest.update((range.start as u64).to_le_bytes());
                    digest.update((range.end as u64).to_le_bytes());
                }
                FieldArtifact {
                    name,
                    key: digest.finalize().into(),
                    format: MaterialBakeFieldFormat::for_kind(field.kind)
                        .expect("a checked field type"),
                }
            })
            .collect();
        let mut fields = Vec::with_capacity(artifacts.len());
        for artifact in &artifacts {
            let kept = self
                .runtime
                .lookup(FIELD_BAKES, &artifact.key)
                .map_err(|error| fail(error.into()))?;
            fields.push(kept.and_then(|kept| match kept.as_ref() {
                Artifact::Material(baked) => match baked.as_ref() {
                    BakedReceiver::Texels(texels)
                        if texels.len() == pixels * artifact.format.components() =>
                    {
                        Some(texels.clone())
                    }
                    _ => None,
                },
                _ => None,
            }));
        }
        #[cfg(test)]
        FIELDS_BAKED.with(|baked| {
            baked
                .borrow_mut()
                .push(fields.iter().filter(|field| field.is_none()).count())
        });
        // The fields no earlier bake kept, each once however often it is named.
        let mut missing: Vec<&FieldArtifact<'_>> = Vec::new();
        for (artifact, field) in artifacts.iter().zip(&fields) {
            if field.is_none() && !missing.iter().any(|other| other.name == artifact.name) {
                missing.push(artifact);
            }
        }
        if !missing.is_empty() {
            let reads: std::collections::BTreeSet<_> = missing
                .iter()
                .flat_map(|field| table.fields[field.name].externals.iter())
                .collect();
            let wanted_planes: Vec<_> = planes
                .iter()
                .filter(|(name, _)| reads.contains(name))
                .map(|(_, id)| id.clone())
                .collect();
            let only = (cropped && layer.is_some()).then(|| {
                atlas
                    .charts
                    .iter()
                    .enumerate()
                    .flat_map(|(index, chart)| chart_rows(chart).map(move |row| (index, row)))
                    .collect::<RowSet>()
            });
            stack = prepared.layer_planes(self, &wanted_planes, only.as_ref(), cancelled)?;
            let externals = prepared.externals(&stack);
            let names = missing.iter().map(|field| field.name).collect::<Vec<_>>();
            let selection = program.select_fields(&names).map_err(&fail)?;
            let renamed = prepared.named_override()?;
            let named = renamed.as_ref().unwrap_or(&atlas.named);
            let mut evaluator = receiver_evaluator_with_names(program, inputs, atlas, named)
                .map_err(|e| vec![Diagnostic::from(e)])?;
            let slots = selection.len();
            let mut computed = missing
                .iter()
                .map(|field| {
                    let components = field.format.components();
                    (components, vec![0f32; pixels * components])
                })
                .collect::<Vec<_>>();
            let mut values = Vec::new();
            for chart in &atlas.charts {
                for y in chart_rows(chart) {
                    if cancelled() {
                        return Err(fail("Field bake cancelled.".into()));
                    }
                    evaluator.replenish_row(chart.width);
                    // A texel that samples its left neighbor's point repeats its values; the
                    // others are evaluated together, as a bake's rows are.
                    let mut before: Option<(usize, u64, u64)> = None;
                    let mut fresh = Vec::with_capacity(chart.width);
                    let mut samples = Vec::new();
                    // Each sample's texel, for the planes of external inputs (none without them).
                    let mut texels = Vec::new();
                    let mut sample_error = None;
                    for x in 0..chart.width {
                        let (triangle, u, v) = atlas.texel(chart, x, y);
                        let key = (triangle, u.to_bits(), v.to_bits());
                        let new = before != Some(key);
                        before = Some(key);
                        fresh.push(new);
                        if new {
                            match atlas.sample(triangle, u, v) {
                                Ok(sample) => {
                                    samples.push(sample);
                                    if !externals.is_empty() {
                                        texels.push((chart.y + y) * atlas.width + chart.x + x);
                                    }
                                }
                                Err(message) => {
                                    sample_error = Some(message);
                                    break;
                                }
                            }
                        }
                    }
                    // Samples before one the atlas cannot place fail first, as in texel order.
                    evaluator
                        .evaluate_row_with_planes(
                            &samples,
                            &texels,
                            program::OutputSet::NONE,
                            &selection,
                            &mut values,
                            &externals,
                            &mut [],
                        )
                        .map_err(|e| vec![Diagnostic::from(e)])?;
                    if let Some(message) = sample_error {
                        return Err(fail(message));
                    }
                    let mut next = 0;
                    for (x, new) in fresh.into_iter().enumerate() {
                        let texel = (chart.y + y - range.start) * atlas.width + chart.x + x;
                        if !new {
                            for (components, field) in &mut computed {
                                let at = texel * *components;
                                field.copy_within(at - *components..at, at);
                            }
                            continue;
                        }
                        let row_values = &values[next * slots..(next + 1) * slots];
                        next += 1;
                        for ((components, field), value) in computed.iter_mut().zip(row_values) {
                            let channels: [f64; 4] = match value {
                                FieldValue::Scalar(a) => [*a, 0., 0., 0.],
                                FieldValue::Bool(a) => [f64::from(u8::from(*a)), 0., 0., 0.],
                                FieldValue::Vec2([a, b]) => [*a, *b, 0., 0.],
                                FieldValue::Vec3([a, b, c]) => [*a, *b, *c, 0.],
                            };
                            let at = texel * *components;
                            for (slot, channel) in
                                field[at..at + *components].iter_mut().zip(channels)
                            {
                                *slot = channel as f32;
                            }
                        }
                    }
                }
            }
            // Only a finished bake keeps what it computed.
            for (artifact, (_, texels)) in missing.iter().zip(computed) {
                for (wanted, field) in artifacts.iter().zip(&mut fields) {
                    if wanted.name == artifact.name && field.is_none() {
                        *field = Some(texels.clone());
                    }
                }
                let bytes = texels.len() * 4 + 64;
                self.runtime
                    .retain(
                        FIELD_BAKES,
                        artifact.key,
                        Artifact::Material(Arc::new(BakedReceiver::Texels(texels))),
                        bytes,
                        false,
                    )
                    .map_err(|error| fail(error.into()))?;
            }
        }
        let typed = compute.as_ref().is_some_and(|compute| compute.typed);
        let fields: Vec<Vec<f32>> = fields
            .into_iter()
            .zip(artifacts)
            .map(|(field, artifact)| {
                let mut field = field.expect("every field kept or computed");
                let components = artifact.format.components();
                if !typed && components < 4 {
                    field.resize(pixels * 4, 0.);
                    for texel in (0..pixels).rev() {
                        let start = texel * components;
                        let dst = texel * 4;
                        field.copy_within(start..start + components, dst);
                        field[dst + components..dst + 4].fill(0.);
                    }
                }
                field
            })
            .collect();
        let fields = FieldBake {
            width: atlas.width,
            height: range.len(),
            fields,
        };
        let upload = if let Some(compute) = compute {
            let stride = compute.kernel.sample_stride();
            let mut values = vec![0.; pixels * stride];
            for chart in &atlas.charts {
                for y in chart_rows(chart) {
                    if cancelled() {
                        return Err(fail("Compute bake preparation cancelled.".into()));
                    }
                    let mut previous = None;
                    for x in 0..chart.width {
                        let (triangle, u, v) = atlas.texel(chart, x, y);
                        let key = (triangle, u.to_bits(), v.to_bits());
                        let start =
                            ((chart.y + y - range.start) * atlas.width + chart.x + x) * stride;
                        if previous == Some(key) {
                            values.copy_within(start - stride..start, start);
                        } else {
                            let sample = atlas.sample(triangle, u, v).map_err(&fail)?;
                            compute
                                .kernel
                                .write_sample(&mut values[start..start + stride], &sample);
                            previous = Some(key);
                        }
                    }
                }
            }
            let settings = compute
                .kernel
                .settings(program, inputs, fields.width, fields.height)
                .map_err(|error| vec![Diagnostic::from(error)])?;
            let atlas_key = prepared.atlas_key();
            let sample_key = prepared.sample_key(compute.output);
            Some(ComputeSamples {
                values,
                settings,
                atlas_key,
                sample_key,
                row_start: range.start,
                atlas_height: atlas.height,
            })
        } else {
            None
        };
        self.keep_planes(stack.baked, &|id| prepared.key(id))
            .map_err(&fail)?;
        Ok((fields, upload))
    }
}
