//! Execute complete checked map groups on the native publication device.
#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_env = "msvc",
    target_arch = "x86_64"
))]
use super::Group;
use super::{Atlas, Groups, Inputs, Program, artifacts::BakeRun};
#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_env = "msvc",
    target_arch = "x86_64"
))]
#[path = "gpu_live.rs"]
mod live;

#[derive(Default)]
pub(super) struct Maps {
    pub color: Option<Vec<u8>>,
    pub properties: Option<Vec<u8>>,
    pub normal: Option<Vec<u8>>,
    pub emission: Option<(f64, Vec<[f64; 3]>)>,
    pub live: Option<Vec<Vec<f64>>>,
    pub live_gpu_produced: bool,
}

#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
))]
pub(super) fn fingerprint(device: &superspec_material_compute::Device) -> String {
    use sha2::{Digest, Sha256};
    static REV: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        let mut hash = Sha256::new();
        // The selected operator implementations, physical footprint ABI, sampling positions,
        // and packed output all affect which persistent producer can satisfy a request.
        hash.update(crate::materialspec::program::production_fingerprint());
        hash.update(include_bytes!("gpu.rs"));
        hash.update(include_bytes!("gpu_live.rs"));
        hash.update(include_bytes!("encode.rs"));
        hash.update(include_bytes!("../receiver.rs"));
        hash.update(include_bytes!("gpu_normals.rs"));
        format!("{:x}", hash.finalize())
    });
    format!("{}:{}", device.identity(), &*REV)
}

#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
))]
pub(super) fn images<'a>(
    inputs: &'a Inputs,
    names: &[String],
    filtered: &std::collections::BTreeSet<String>,
) -> Option<Vec<superspec_material_compute::Image<'a>>> {
    names
        .iter()
        .map(|name| {
            let image = inputs.images.get(name)?;
            Some(superspec_material_compute::Image {
                width: image.width.try_into().ok()?,
                height: image.height.try_into().ok()?,
                rgba: &image.rgba,
                filtered: filtered.contains(name),
                content_key: Some(inputs.mips.native_source(image).0),
            })
        })
        .collect()
}

#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
))]
pub(super) fn sample_basis(
    program: &Program,
    atlas: &Atlas,
) -> Option<Vec<[super::program::Sample; 4]>> {
    let triangles = atlas.receiver.indices.len() / 3;
    if triangles * 3 >= atlas.width * atlas.height / 4 {
        return None;
    }
    let mut basis = vec![None; triangles];
    for chart in &atlas.charts {
        for triangle in chart.triangles() {
            let sites = atlas.sample_basis(chart, triangle)?;
            if !sites.iter().all(|s| program.valid_bake_sample(s)) {
                return None;
            }
            basis[triangle] = Some(sites);
        }
    }
    basis.into_iter().collect()
}

#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
))]
pub(super) fn center_site(
    chart: &super::Chart,
    [x, y]: [usize; 2],
    triangle: usize,
    [u, v]: [f64; 2],
) -> [f32; 4] {
    let (u, v) = if chart.rectangular_sites() {
        (
            x as f64 / (chart.width - 1) as f64,
            y as f64 / (chart.height - 1) as f64,
        )
    } else {
        (u, v)
    };
    [1., triangle as f32, u as f32, v as f32]
}

#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
))]
pub(super) fn bake(
    program: &Program,
    inputs: &Inputs,
    atlas: &Atlas,
    wanted: Groups,
    run: &BakeRun,
    cancelled: &dyn Fn() -> bool,
) -> Maps {
    use crate::materialspec::program::{
        FieldValue, OutputSet, Sample, production_emission, production_live, production_map,
        production_uniform_field,
    };
    use superspec_material_compute::Pass;
    use superspec_types::material::shader::MaterialBakeOutput;

    let mut maps = Maps::default();
    let pixels = atlas.width * atlas.height;
    if !run.gpu_enabled() || pixels < 32 * 1024 || cancelled() {
        return maps;
    }
    let mut plans = Vec::new();
    for (group, output) in [
        (Group::Color, MaterialBakeOutput::BaseColor),
        (Group::Properties, MaterialBakeOutput::Properties),
    ] {
        if wanted.contains(group)
            && let Some(plan) = production_map(program, inputs, output)
        {
            plans.push((group, plan));
        }
    }
    let Ok(mut evaluator) = super::bake::receiver_evaluator(program, inputs, atlas) else {
        return maps;
    };
    if !evaluator.rows_evaluate_together() {
        return maps;
    }
    if wanted.contains(Group::Normal) {
        maps.normal = super::gpu_normals::bake(program, inputs, atlas, run, cancelled);
    }
    let packed_count = plans.len();
    if wanted.contains(Group::Emissive)
        && let Some(plan) = production_emission(program, inputs)
    {
        plans.push((Group::Emissive, plan));
    }
    let mut live_values = Vec::new();
    let mut live_chunks = Vec::new();
    if wanted.contains(Group::Live) && !program.metadata().live.is_empty() {
        let fields = super::bake::live_field_names(program, None);
        let table = program.dependency_table();
        let (constant, varying): (Vec<_>, Vec<_>) =
            fields.iter().copied().enumerate().partition(|(_, f)| {
                let read = &table.fields[*f];
                (read.sample.is_empty()
                    && !read.features
                    && !read.edges
                    && read.externals.is_empty()
                    && read.named_features.is_empty())
                    || production_uniform_field(program, inputs, f)
            });
        let names: Vec<_> = constant.iter().map(|(_, name)| *name).collect();
        let mut values = vec![FieldValue::Scalar(0.); names.len()];
        let chunks: Option<Vec<_>> = varying
            .chunks(3)
            .map(|chunk| {
                let names: Vec<_> = chunk.iter().map(|(_, name)| *name).collect();
                Some((
                    chunk.iter().map(|(index, _)| *index).collect::<Vec<_>>(),
                    production_live(program, inputs, &names)?,
                ))
            })
            .collect();
        if let Some(chunks) = chunks
            && let Ok(selection) = program.select_fields(&names)
            && evaluator
                .evaluate_outputs(&Sample::default(), OutputSet::NONE, &selection, &mut values)
                .is_ok()
        {
            live_values = vec![Vec::new(); fields.len()];
            for ((i, _), v) in constant.into_iter().zip(values) {
                live_values[i].push(live::scalar(&v));
            }
            if chunks.is_empty() {
                maps.live = Some(std::mem::take(&mut live_values));
            }
            for (indices, plan) in chunks {
                live_chunks.push(indices);
                plans.push((Group::Live, plan));
            }
        }
    }
    if plans.is_empty() {
        return maps;
    }
    let Some(device) = run.gpu_device() else {
        return maps;
    };
    let strides: Vec<_> = plans
        .iter()
        .map(|(_, p)| p.kernel.sample_stride())
        .collect();
    // Keep full rows and absolute chart coordinates, including gutters. Windows bound
    // staging allocations and allow an interrupted request to discard all partial maps.
    let preparation = std::time::Instant::now();
    let compact = strides
        .iter()
        .any(|s| *s > 4)
        .then(|| {
            let basis = sample_basis(program, atlas)?;
            plans
                .iter()
                .map(|(_, p)| p.kernel.triangle_table(&basis))
                .collect::<Option<Vec<_>>>()
        })
        .flatten();
    let sample_strides = if compact.is_some() {
        vec![4]
    } else {
        strides.clone()
    };
    let row_bytes = atlas.width * sample_strides.iter().sum::<usize>() * 4;
    let rows = ((8 * 1024 * 1024) / row_bytes.max(1)).clamp(1, 256);
    let images = plans
        .iter()
        .map(|(_, plan)| images(inputs, &plan.images, &plan.filtered))
        .collect::<Option<Vec<_>>>();
    let Some(images) = images else { return maps };
    run.record(|s| s.gpu_site_preparation_seconds += preparation.elapsed().as_secs_f64());
    let mut results = vec![Vec::new(); packed_count];
    let mut emission = Vec::new();
    let mut emission_strength = 0f64;
    for first in (0..atlas.height).step_by(rows) {
        if cancelled() {
            return maps;
        }
        let preparation = std::time::Instant::now();
        let height = rows.min(atlas.height - first);
        let mut samples: Vec<_> = sample_strides
            .iter()
            .map(|stride| vec![0.; atlas.width * height * stride])
            .collect();
        for chart in &atlas.charts {
            let start = chart.y.max(first);
            let end = (chart.y + chart.height).min(first + height);
            for y in start..end {
                if cancelled() {
                    return maps;
                }
                for x in 0..chart.width {
                    let (triangle, u, v) = atlas.texel(chart, x, y - chart.y);
                    let pixel = (y - first) * atlas.width + chart.x + x;
                    if compact.is_some() {
                        samples[0][4 * pixel..4 * pixel + 4].copy_from_slice(&center_site(
                            chart,
                            [x, y - chart.y],
                            triangle,
                            [u, v],
                        ));
                        continue;
                    }
                    let Ok(sample) = atlas.sample(triangle, u, v) else {
                        return maps;
                    };
                    if !program.valid_bake_sample(&sample) {
                        return maps;
                    }
                    for (j, (_, plan)) in plans.iter().enumerate() {
                        let stride = strides[j];
                        let out = &mut samples[j][pixel * stride..(pixel + 1) * stride];
                        plan.kernel.write_sample(out, &sample);
                        if out.iter().any(|v| {
                            !(v.abs()
                                <= crate::materialspec::program::PRODUCTION_SAMPLE_BOUND as f32)
                        }) {
                            return maps;
                        }
                    }
                }
            }
        }
        let settings = plans
            .iter()
            .map(|(_, p)| {
                p.kernel
                    .receiver_settings(program, inputs, atlas.width, height, || atlas.features().0)
            })
            .collect::<Option<Vec<_>>>();
        let Some(mut settings) = settings else {
            return maps;
        };
        if let Some(tables) = &compact {
            for ((data, table), stride) in settings.iter_mut().zip(tables).zip(&strides) {
                data[4] = (data.len() / 4) as u32;
                data[5] = (stride / 4 - 1) as u32;
                data.extend_from_slice(table);
            }
        }
        run.record(|s| {
            s.gpu_site_preparation_seconds += preparation.elapsed().as_secs_f64();
            if compact.is_some() {
                s.gpu_interpolated_sites += (atlas.width * height) as u64;
            }
        });
        let passes: Vec<_> = plans
            .iter()
            .enumerate()
            .map(|(i, (_, p))| Pass {
                source: &p.kernel.source,
                width: atlas.width as u32,
                height: height as u32,
                samples: &samples[if compact.is_some() { 0 } else { i }],
                settings: &settings[i],
                fields: &[],
                images: &images[i],
            })
            .collect();
        let failed = |error: String| {
            run.record(|s| {
                s.gpu_fallbacks += 1;
                s.gpu_last_error = Some(error);
            })
        };
        if packed_count > 0 {
            let (output, timing) = match device.run_packed_batch(&passes[..packed_count], cancelled)
            {
                Ok(done) => done,
                Err(e) => {
                    failed(e);
                    return maps;
                }
            };
            record(run, packed_count, timing);
            for (map, window) in results.iter_mut().zip(output) {
                if window.chunks_exact(4).any(|texel| texel[3] == 1) {
                    return maps;
                }
                map.extend(window);
            }
        }
        if passes.len() > packed_count {
            let (output, timing) = match device.run_batch(&passes[packed_count..], cancelled) {
                Ok(done) => done,
                Err(e) => {
                    failed(e);
                    return maps;
                }
            };
            record(run, passes.len() - packed_count, timing);
            let mut chunks = live_chunks.iter();
            for ((group, _), window) in plans[packed_count..].iter().zip(output) {
                if window.chunks_exact(4).any(|texel| texel[3] < 0.) {
                    return maps;
                }
                match group {
                    Group::Emissive => {
                        for cell in window.chunks_exact(4) {
                            let rgb = [cell[0], cell[1], cell[2]].map(f64::from);
                            if !rgb.iter().all(|v| (0. ..=1e6).contains(v)) {
                                return maps;
                            }
                            emission_strength = rgb.into_iter().fold(emission_strength, f64::max);
                            emission.push(rgb);
                        }
                    }
                    Group::Live => {
                        let indices = chunks.next().expect("one field list per live pass");
                        for cell in window.chunks_exact(4) {
                            for (lane, i) in indices.iter().enumerate() {
                                if !cell[lane].is_finite() {
                                    return maps;
                                }
                                live_values[*i].push(if cell[3] == 0. {
                                    f64::NAN
                                } else {
                                    f64::from(cell[lane])
                                });
                            }
                        }
                    }
                    _ => unreachable!(),
                }
            }
        }
    }
    for ((group, _), rgba) in plans.into_iter().zip(results) {
        match group {
            Group::Color => maps.color = Some(rgba),
            Group::Properties => maps.properties = Some(rgba),
            _ => unreachable!(),
        }
        run.finished_gpu_map(group, pixels);
    }
    if emission_strength > 0. {
        maps.emission = Some((emission_strength.max(1.), emission));
        run.finished_gpu_map(Group::Emissive, pixels);
    }
    if !live_chunks.is_empty() {
        let names = super::bake::live_field_names(program, None);
        let mut native = false;
        for &i in live_chunks.iter().flatten() {
            if live::confirmed_texture(program, &mut evaluator, atlas, names[i], &live_values[i]) {
                native = true;
            } else {
                // A missing lane asks the ordinary row evaluator for just this
                // field, including its exact constant or near-threshold range.
                live_values[i].clear();
            }
        }
        maps.live_gpu_produced = native;
        maps.live = Some(live_values);
        if native {
            run.finished_gpu_map(Group::Live, pixels);
        }
    }
    maps
}

#[cfg(all(
    feature = "authoring",
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
))]
pub(super) fn record(run: &BakeRun, passes: usize, timing: superspec_material_compute::Timing) {
    run.record(|s| {
        s.gpu_dispatches += passes as u64;
        s.gpu_compile_seconds += timing.compile_seconds;
        s.gpu_upload_seconds += timing.upload_seconds;
        s.gpu_dispatch_seconds += timing.dispatch_seconds;
        s.gpu_wait_seconds += timing.wait_seconds;
        s.gpu_readback_seconds += timing.readback_seconds;
        s.gpu_upload_bytes += timing.upload_bytes;
        s.gpu_source_uploads += timing.source_uploads;
        s.gpu_source_upload_bytes += timing.source_upload_bytes;
        s.gpu_source_mip_dispatches += timing.source_mip_dispatches;
        s.gpu_readback_bytes += timing.readback_bytes;
    });
}

#[cfg(not(all(
    feature = "authoring",
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
)))]
pub(super) fn bake(
    _: &Program,
    _: &Inputs,
    _: &Atlas,
    _: Groups,
    _: &BakeRun,
    _: &dyn Fn() -> bool,
) -> Maps {
    Maps::default()
}
