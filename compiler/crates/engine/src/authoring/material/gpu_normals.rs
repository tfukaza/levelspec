//! Native relief maps use the checked chart layout and sparse leg samples.
//! Keep derivatives on the device and transfer only the final dithered map.
use super::{Atlas, Inputs, Program, artifacts::BakeRun, bake::neighbor_texel};
use crate::materialspec::program::{
    ComputeBake, PRODUCTION_SAMPLE_BOUND, Sample, production_normals,
};
use std::collections::HashMap;
use superspec_material_compute::Pass;

use crate::materialspec::program::PRODUCTION_NORMALS as FINISH;

struct Metric {
    /// Multiply the two measured height differences by these signed chart slopes.
    slopes: [f32; 4],
    frame: [[f32; 3]; 2],
}

fn metric(atlas: &Atlas, triangle: usize, frame: bool) -> Option<Metric> {
    let [su, sv] = atlas.steps(triangle);
    // normal() normalizes [slope.x,slope.y,1]. Each column therefore recovers
    // the original linear derivative, including skew, physical units and UV turns.
    let u = atlas.normal(triangle, 1. / su, 0.).ok()?;
    let v = atlas.normal(triangle, 0., 1. / sv).ok()?;
    let slopes = [u[0] / u[2], u[1] / u[2], v[0] / v[2], v[1] / v[2]];
    if slopes.iter().any(|n| !(n.abs() <= 1e8)) {
        return None;
    }
    let frame = if frame {
        atlas.frame(triangle).ok()?
    } else {
        [[0.; 3]; 2]
    };
    Some(Metric {
        slopes: slopes.map(|v| v as f32),
        frame: frame.map(|v| v.map(|x| x as f32)),
    })
}

fn pack(program: &Program, kernel: &ComputeBake, dst: &mut [f32], sample: &Sample) -> Option<()> {
    if !program.valid_bake_sample(sample) {
        return None;
    }
    kernel.write_sample(dst, sample);
    if dst
        .iter()
        .all(|v| v.abs() <= PRODUCTION_SAMPLE_BOUND as f32)
    {
        Some(())
    } else {
        None
    }
}

pub(super) fn bake(
    program: &Program,
    inputs: &Inputs,
    atlas: &Atlas,
    run: &BakeRun,
    cancelled: &dyn Fn() -> bool,
) -> Option<Vec<u8>> {
    if !run.gpu_enabled() || atlas.width * atlas.height < 32 * 1024 || cancelled() {
        return None;
    }
    let plan = production_normals(program, inputs)?;
    let device = run.gpu_device()?;
    let images = super::gpu::images(inputs, &plan.images, &plan.filtered)?;
    let frame = plan.frame_flags != 0;
    let preparation = std::time::Instant::now();
    let geometry_stride = if frame { 8 } else { 4 };
    let full_stride = plan.kernel.sample_stride();
    let compact = super::gpu::sample_basis(program, atlas).and_then(|basis| {
        let table = plan.kernel.triangle_table(&basis)?;
        let normals: Vec<_> = basis
            .iter()
            .map(|s| s[0].normal.map(|x| x as f32))
            .collect();
        Some((table, normals))
    });
    let stride = if compact.is_some() { 4 } else { full_stride };
    let triangles = atlas.receiver.indices.len() / 3;
    let mut metrics = Vec::new();
    for triangle in 0..triangles {
        let m = metric(atlas, triangle, frame)?;
        metrics.extend(m.slopes);
        if frame {
            for axis in m.frame {
                metrics.extend(axis);
                metrics.push(0.);
            }
        }
    }
    run.record(|stats| stats.gpu_normal_preparation_seconds += preparation.elapsed().as_secs_f64());
    // Each center can add two sparse leg points at isolated chart boundaries.
    let window_rows = (8 * 1024 * 1024
        / (atlas.width * (geometry_stride + stride + 2 * full_stride) * 4))
        .clamp(1, 256);
    let mut result = Vec::with_capacity(atlas.width * atlas.height * 4);
    for first in (0..atlas.height).step_by(window_rows) {
        let preparation = std::time::Instant::now();
        let height = window_rows.min(atlas.height - first);
        let pixels = atlas.width * height;
        let mut geometry = vec![0.; pixels * geometry_stride];
        let mut samples = vec![0.; pixels * stride];
        let mut sparse = Vec::new();
        let mut additional = HashMap::new();
        for chart in &atlas.charts {
            let start = first.max(chart.y);
            let end = (first + height).min(chart.y + chart.height);
            let texel = |x, y| atlas.texel(chart, x, y);
            for y in start..end {
                if cancelled() {
                    return None;
                }
                for x in 0..chart.width {
                    let cy = y - chart.y;
                    let (triangle, u, v) = texel(x, cy);
                    let i = (y - first) * atlas.width + chart.x + x;
                    let g = &mut geometry[i * geometry_stride..(i + 1) * geometry_stride];
                    g[0] = if x == 0 { 1. } else { 2. };
                    g[3] = triangle as f32;
                    let out = &mut samples[i * stride..(i + 1) * stride];
                    let normal = if let Some((_, normals)) = &compact {
                        out.copy_from_slice(&super::gpu::center_site(
                            chart,
                            [x, cy],
                            triangle,
                            [u, v],
                        ));
                        normals[triangle]
                    } else {
                        let sample = atlas.sample(triangle, u, v).ok()?;
                        pack(program, &plan.kernel, out, &sample)?;
                        sample.normal.map(|n| n as f32)
                    };
                    if frame {
                        g[4..7].copy_from_slice(&normal);
                    }
                    if !plan.has_height {
                        g[1] = i as f32;
                        g[2] = i as f32;
                        continue;
                    }
                    let [su, sv] = atlas.steps(triangle);
                    for (leg, [mut a, mut b]) in [[u + su, v], [u, v + sv]].into_iter().enumerate()
                    {
                        if let Some([nx, ny]) =
                            neighbor_texel(texel, chart, [x, cy], triangle, [a, b])
                        {
                            let row = chart.y + ny;
                            if row >= first && row < first + height {
                                g[1 + leg] = ((row - first) * atlas.width + chart.x + nx) as f32;
                                continue;
                            }
                            (_, a, b) = texel(nx, ny);
                        }
                        // A leg off a chart is sampled on that triangle's plane. Other
                        // charts sharing the atlas may be unrelated physical surfaces.
                        let key = (triangle, a.to_bits(), b.to_bits());
                        let index = match additional.entry(key) {
                            std::collections::hash_map::Entry::Occupied(e) => *e.get(),
                            std::collections::hash_map::Entry::Vacant(e) => {
                                let start = samples.len();
                                samples.resize(start + stride, 0.);
                                let s = atlas.sample(triangle, a, b).ok()?;
                                if compact.is_some() {
                                    // Each extra point is already evaluated at the true chart
                                    // continuation, including snapping and physical derivatives.
                                    let offset = sparse.len() / 4;
                                    let pos = sparse.len();
                                    sparse.resize(pos + full_stride, 0.);
                                    pack(program, &plan.kernel, &mut sparse[pos..], &s)?;
                                    samples[start..].copy_from_slice(&[
                                        2.,
                                        (offset + 1) as f32,
                                        0.,
                                        0.,
                                    ]);
                                } else {
                                    pack(program, &plan.kernel, &mut samples[start..], &s)?;
                                }
                                *e.insert(start / stride)
                            }
                        };
                        g[1 + leg] = index as f32;
                    }
                }
            }
        }
        let sample_rows = (samples.len() / stride).div_ceil(atlas.width);
        samples.resize(sample_rows * atlas.width * stride, 0.);
        let mut settings =
            plan.kernel
                .receiver_settings(program, inputs, atlas.width, sample_rows, || {
                    atlas.features().0
                })?;
        if let Some((table, _)) = &compact {
            settings[4] = (settings.len() / 4) as u32;
            settings[5] = (full_stride / 4 - 1) as u32;
            settings.extend_from_slice(table);
            settings[6] = (settings.len() / 4) as u32;
            settings.extend(sparse.into_iter().map(f32::to_bits));
        }
        geometry.extend_from_slice(&metrics);
        let pass = Pass {
            source: &plan.kernel.source,
            width: atlas.width as u32,
            height: sample_rows as u32,
            samples: &samples,
            settings: &settings,
            fields: &[],
            images: &images,
        };
        run.record(|stats| {
            stats.gpu_normal_preparation_seconds += preparation.elapsed().as_secs_f64()
        });
        let (rgba, timing) = match device.normal_map(
            &pass,
            if frame { 8 } else { 1 },
            FINISH,
            &geometry,
            [
                atlas.width as u32,
                height as u32,
                first as u32,
                plan.frame_flags,
                (program.metadata().normal_map_scale.unwrap_or(1.) as f32).to_bits(),
            ],
            cancelled,
        ) {
            Ok(done) => done,
            Err(error) => {
                run.record(|s| {
                    s.gpu_fallbacks += 1;
                    s.gpu_last_error = Some(error);
                });
                return None;
            }
        };
        super::gpu::record(run, 2, timing);
        // The shader reserves alpha=1 for a degenerate or numerically uncertain
        // frame. Let the reference evaluator produce any source-linked error.
        if rgba.chunks_exact(4).any(|p| p[3] == 1) {
            run.record(|s| {
                s.gpu_fallbacks += 1;
                s.gpu_last_error = Some("Numerically uncertain GPU relief frame".into());
            });
            return None;
        }
        result.extend_from_slice(&rgba);
    }
    run.finished_gpu_map(super::Group::Normal, atlas.width * atlas.height);
    Some(result)
}

#[cfg(test)]
mod tests;
