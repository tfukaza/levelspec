//! Read selected packed atlas texels with the CPU bake evaluator.

use super::{
    Diagnostic, Request, RowSet, Session,
    bake::receiver_evaluator_with_names,
    encode::{byte, srgb},
};
use crate::materialspec::program::OutputSet;
use std::{collections::BTreeMap, sync::Arc};
use superspec_types::material::shader::MaterialBakeOutput;

pub const MAX_PROPERTY_SAMPLE_CHECK: usize = 4096;

/// Covered texels in upper-edge atlas order, bound to the inputs of one staged pass.
pub struct MaterialSampleCheck<'a> {
    pub output: MaterialBakeOutput,
    pub sample_key: &'a str,
    pub texels: &'a [u32],
}

pub type PropertySampleCheck<'a> = MaterialSampleCheck<'a>;

impl Session {
    pub(in crate::authoring) fn read_property_samples(
        &mut self,
        request: &Request,
        check: PropertySampleCheck<'_>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<[u8; 2]>, Vec<Diagnostic>> {
        if check.output == MaterialBakeOutput::BaseColor {
            return Err(vec![Diagnostic::message(
                &request.entry,
                "A property sample check uses one receiver's ordinary roughness or metalness output.",
            )]);
        }
        self.read_sample_texels(request, check, revision, assets, cancelled)
            .map(|samples| {
                samples
                    .into_iter()
                    .map(|[roughness, metalness, _]| [roughness, metalness])
                    .collect()
            })
    }

    pub(in crate::authoring) fn read_sample_bytes(
        &mut self,
        request: &Request,
        check: MaterialSampleCheck<'_>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<u8>, Vec<Diagnostic>> {
        let components = if check.output == MaterialBakeOutput::BaseColor {
            3
        } else {
            2
        };
        self.read_sample_texels(request, check, revision, assets, cancelled)
            .map(|samples| {
                samples
                    .into_iter()
                    .flat_map(|sample| sample.into_iter().take(components))
                    .collect()
            })
    }

    fn read_sample_texels(
        &mut self,
        request: &Request,
        check: MaterialSampleCheck<'_>,
        revision: u64,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Vec<[u8; 3]>, Vec<Diagnostic>> {
        let checked = super::precomputed::resolve(request, assets)?;
        let request = checked.as_ref();
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        if request.receivers.len() > 1 || request.inspection.is_some() {
            return Err(fail(
                "A material sample check uses one receiver's ordinary outputs.".into(),
            ));
        }
        if check.texels.len() > MAX_PROPERTY_SAMPLE_CHECK
            || check.texels.windows(2).any(|pair| pair[0] >= pair[1])
        {
            return Err(fail(format!(
                "A material sample check accepts up to {MAX_PROPERTY_SAMPLE_CHECK} unique, ascending texel indices."
            )));
        }
        self.begin_authoring(revision, &request.entry)?;
        if cancelled() {
            return Err(fail("Material sample check cancelled.".into()));
        }
        let layer = (!request.layers.is_empty())
            .then(|| self.layer_compute(request, check.output, assets))
            .transpose()?;
        let request = layer.as_ref().map_or(request, |layer| &layer.request);
        let program = self.program(request)?;
        let prepared = self.receiver_fields(request, program, layer.as_ref(), assets, cancelled)?;
        if prepared.sample_key(check.output) != check.sample_key {
            return Err(fail(
                "Material sample check requires the staged pass's current source and receiver key."
                    .into(),
            ));
        }
        let atlas = prepared.atlas();
        let mut rows = BTreeMap::<_, Vec<_>>::new();
        for (slot, &texel) in check.texels.iter().enumerate() {
            let texel = texel as usize;
            let [x, y] = [texel % atlas.width, texel / atlas.width];
            let Some((index, chart)) = atlas.charts.iter().enumerate().find(|(_, chart)| {
                x >= chart.x
                    && x < chart.x + chart.width
                    && y >= chart.y
                    && y < chart.y + chart.height
            }) else {
                return Err(fail(format!(
                    "Material sample texel {texel} is outside chart coverage."
                )));
            };
            rows.entry((index, y - chart.y))
                .or_default()
                .push((slot, x - chart.x, texel));
        }
        if rows.is_empty() {
            return Ok(Vec::new());
        }
        let wanted = prepared
            .bindings()
            .iter()
            .map(|(_, id)| id.clone())
            .collect::<Vec<_>>();
        let only: RowSet = rows.keys().copied().collect();
        let stack = prepared.layer_planes(self, &wanted, Some(&only), cancelled)?;
        let externals = prepared.externals(&stack);
        let renamed = prepared.named_override()?;
        let named = renamed.as_ref().unwrap_or(&atlas.named);
        let program = &prepared.program;
        let mut evaluator = receiver_evaluator_with_names(program, &prepared.inputs, atlas, named)
            .map_err(|error| vec![Diagnostic::from(error)])?;
        let outputs = check
            .output
            .channels()
            .iter()
            .fold(OutputSet::NONE, |set, channel| {
                set.union(OutputSet::named(channel))
            });
        let selection = program.select_fields(&[]).map_err(&fail)?;
        let mut result = vec![[0; 3]; check.texels.len()];
        let color = check.output == MaterialBakeOutput::BaseColor;
        let mut values = Vec::new();
        for ((index, y), row) in rows {
            if cancelled() {
                return Err(fail("Material sample check cancelled.".into()));
            }
            let chart = &atlas.charts[index];
            let mut samples = Vec::with_capacity(row.len());
            let mut texels = Vec::with_capacity(row.len());
            for &(_, x, texel) in &row {
                let (triangle, u, v) = atlas.texel(chart, x, y);
                samples.push(atlas.sample(triangle, u, v).map_err(&fail)?);
                texels.push(texel);
            }
            evaluator.replenish_row(chart.width);
            let packed = evaluator
                .evaluate_row_with_planes(
                    &samples,
                    &texels,
                    outputs,
                    &selection,
                    &mut values,
                    &externals,
                    &mut [],
                )
                .map_err(|error| vec![Diagnostic::from(error)])?;
            for ((slot, _, _), map) in row.into_iter().zip(packed) {
                result[slot] = if color {
                    map.base_color.map(srgb)
                } else {
                    [byte(map.roughness), byte(map.metalness), 0]
                };
            }
        }
        Ok(result)
    }
}
