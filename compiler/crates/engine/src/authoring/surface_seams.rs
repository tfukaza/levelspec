//! Evaluate authored construction joints on the same samples as their receiving finish.
use super::{Layer, Receiver, receiver::Atlas};
use crate::{
    geometry_recipes::definition::{ResolvedSurfaceSeam, SeamPattern, SeamSpace},
    materialspec::program::{Plane, Sample, SurfaceLayerSample},
};
use std::{collections::BTreeMap, ops::Range};
use superspec_geometry::{
    Matrix,
    math::{dot, scale, sub, unit},
};
use superspec_model::{Mesh, Scene, instances::LocalMesh};

pub(super) type SeamMap = BTreeMap<String, Vec<ResolvedSurfaceSeam>>;
pub(super) const ENTRY: &str = "@internal/surface-seams.material.ts";
pub(super) const BASE_ENTRY: &str = "@internal/surface-seam-base.material.ts";
pub(super) const INSPECTION: &str = "surface_seam_coverage";
pub(super) const INSPECTION_ENTRY: &str = "@internal/surface-seam-coverage.material.ts";
pub(super) const INSPECTION_SOURCE: &str = r#"
import { defineMaterial, external, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(external("ss.coverage", 0)) } });
"#;
const SOURCE: &str = r#"
import { add, defineLayer, external, mul, sub, vec3 } from "@superspec/material/v1";
const coverage = external("ss.coverage", 0);
const paint = external("ss.pigment", vec3(0));
const finish = external("ss.finish", vec3(0));
const color = external("base.base_color", vec3(0.5));
const rough = external("base.roughness", 1);
export default defineLayer({
  name: "Construction seams",
  coverage: 1,
  baseColor: add(mul(color, sub(1, coverage)), paint),
  roughness: add(mul(rough, sub(1, finish.y)), finish.x),
  height: finish.z,
  blend: { height: "add" },
});
"#;

pub(super) fn layer_source(entry: &str) -> Option<&'static str> {
    (entry == ENTRY).then_some(SOURCE)
}

pub(super) fn layer() -> Layer {
    Layer {
        entry: ENTRY.into(),
        ..Layer::default()
    }
}

/// A plain PBR import has no source program to place below the seam layer.
pub(super) fn plain_base(material: &superspec_types::material::Material) -> Result<String, String> {
    if !material.companions().is_empty() {
        return Err("Assign a MaterialSpec finish to the seam target before applying a seam over an imported textured slot.".into());
    }
    let rgb = material.base_color_factor.unwrap_or([0.5; 3]);
    let emission = material.emissive_factor.unwrap_or_default();
    let opacity = material
        .opacity
        .map(|value| format!("opacity: {value},"))
        .unwrap_or_default();
    Ok(format!(
        r#"
import {{ defineMaterial, vec3 }} from "@superspec/material/v1";
export default defineMaterial({{ name: "Item base finish", base: {{
  baseColor: vec3({}, {}, {}), roughness: {}, metalness: {},
  emissive: vec3({}, {}, {}), {opacity}
}} }});
"#,
        rgb[0],
        rgb[1],
        rgb[2],
        material.roughness,
        material.metalness,
        emission[0],
        emission[1],
        emission[2]
    ))
}

pub(super) fn diagnostic(seam: &ResolvedSurfaceSeam, message: String) -> Vec<super::Diagnostic> {
    let mut error = super::Diagnostic::message(
        &seam.source,
        format!("{} ({}): {message}", seam.id, seam.pointer),
    );
    error.code = "ITEM_SEAM".into();
    vec![error]
}

pub(super) fn preserve_pbr_flags(
    model: &mut superspec_model::instances::Model,
    source: &superspec_types::material::Material,
) {
    use sha2::{Digest, Sha256};
    let apply = |material: &mut superspec_types::material::Material| {
        material.alpha_mode = source.alpha_mode.or(material.alpha_mode);
        material.alpha_cutoff = source.alpha_cutoff;
        material.double_sided = source.double_sided;
        material.casts_shadow = source.casts_shadow;
        material.outline = source.outline;
        material.emissive_strength = source.emissive_strength;
        material.id.clear();
        material.id = format!(
            "studio/material/{:x}",
            Sha256::digest(serde_json::to_vec(material).expect("PBR material"))
        );
    };
    let mut names = BTreeMap::new();
    model.materials = std::mem::take(&mut model.materials)
        .into_iter()
        .map(|(old, mut material)| {
            let mut lower_ids = std::collections::BTreeSet::new();
            for (i, lod) in material.lods.iter_mut().enumerate() {
                apply(&mut lod.material);
                if !lower_ids.insert(lod.material.id.clone()) {
                    lod.material.id.push_str(&format!("/lod{}", i + 1));
                }
            }
            apply(&mut material);
            let id = material.id.clone();
            names.insert(old, id.clone());
            (id, material)
        })
        .collect();
    for binding in model
        .instances
        .iter_mut()
        .map(|item| &mut item.material)
        .chain(model.batches.iter_mut().map(|batch| &mut batch.material))
        .flatten()
    {
        if let Some(id) = names.get(binding) {
            binding.clone_from(id);
        }
    }
}

pub(super) fn placed(overlays: &SeamMap, transform: Matrix) -> Result<SeamMap, String> {
    let mut placed = overlays.clone();
    for seam in placed.values_mut().flatten() {
        if seam.space == SeamSpace::Local {
            seam.origin = transform.point(seam.origin);
            seam.u = unit(transform.direction(seam.u))?;
            let v = transform.direction(seam.v);
            seam.v = unit(sub(v, scale(seam.u, dot(seam.u, v))))?;
            seam.space = SeamSpace::World;
        }
    }
    Ok(placed)
}

/// The receiver drops triangles that became degenerate in the scene's f32 geometry.
/// Translate the original selector ordinals to the remaining sample order.
pub(super) fn for_receiver(
    overlays: &SeamMap,
    scene: &Scene,
    mesh: &Mesh,
    receiver: &Receiver,
) -> Option<Vec<ResolvedSurfaceSeam>> {
    let mut seams = overlays.get(&receiver.id)?.clone();
    if mesh.index_count != receiver.indices.len() {
        let mut kept = receiver.indices.chunks_exact(3).enumerate().peekable();
        let remap: BTreeMap<_, _> = scene.indices
            [mesh.index_start..mesh.index_start + mesh.index_count]
            .chunks_exact(3)
            .enumerate()
            .filter_map(|(old, triangle)| {
                (kept.peek().is_some_and(|(_, take)| *take == triangle))
                    .then(|| (old as u32, kept.next().expect("matching triangle").0 as u32))
            })
            .collect();
        for seam in &mut seams {
            if let Some(triangles) = &mut seam.triangles {
                *triangles = triangles
                    .iter()
                    .filter_map(|old| remap.get(old).copied())
                    .collect();
            }
        }
    }
    Some(seams)
}

#[derive(Clone, Copy)]
pub(super) enum Channel {
    Coverage,
    Pigment,
    Finish,
}

impl Channel {
    pub(super) fn named(name: &str) -> Option<Self> {
        match name {
            "ss.coverage" => Some(Self::Coverage),
            "ss.pigment" => Some(Self::Pigment),
            "ss.finish" => Some(Self::Finish),
            _ => None,
        }
    }

    fn components(self) -> usize {
        if matches!(self, Self::Coverage) { 1 } else { 3 }
    }

    fn value(self, seams: &[ResolvedSurfaceSeam], triangle: usize, sample: &Sample) -> [f64; 3] {
        let mut coverage = 0.;
        let mut color = [0.; 3];
        let mut roughness = 0.;
        let mut roughness_mask = 0.;
        let mut relief = 0.;
        for seam in seams {
            if seam
                .triangles
                .as_ref()
                .is_some_and(|set| set.binary_search(&(triangle as u32)).is_err())
            {
                continue;
            }
            let mask = mask(seam, sample);
            match self {
                Self::Coverage => coverage += (1. - coverage) * mask,
                Self::Pigment => {
                    for (old, next) in color.iter_mut().zip(seam.color) {
                        *old += (next - *old) * mask;
                    }
                }
                Self::Finish => {
                    if let Some(next) = seam.roughness {
                        roughness += (next - roughness) * mask;
                        roughness_mask += (1. - roughness_mask) * mask;
                    }
                    relief -= seam.relief * mask;
                }
            }
        }
        match self {
            Self::Coverage => [coverage, 0., 0.],
            Self::Pigment => color,
            Self::Finish => [roughness, roughness_mask, relief],
        }
    }

    pub(super) fn bake(
        self,
        name: &str,
        seams: &[ResolvedSurfaceSeam],
        atlas: &Atlas,
        window: Range<usize>,
        stopped: &dyn Fn() -> bool,
    ) -> Result<Plane, String> {
        let mut plane = Plane::exact_window(
            name,
            self.components(),
            atlas.width * atlas.height,
            window.clone(),
        )?;
        let normals: Vec<_> = (0..atlas.receiver.indices.len() / 3)
            .map(|triangle| atlas.face_normal(triangle))
            .collect::<Result<_, _>>()?;
        let relief = matches!(self, Self::Finish) && seams.iter().any(|seam| seam.relief != 0.);
        for chart in &atlas.charts {
            for y in 0..chart.height {
                let start = (chart.y + y) * atlas.width + chart.x;
                if start >= window.end || start + chart.width <= window.start {
                    continue;
                }
                if stopped() {
                    return Err("Material authoring cancelled.".into());
                }
                for x in 0..chart.width {
                    let texel = start + x;
                    let (triangle, u, v) = atlas.texel(chart, x, y);
                    let mut sample = atlas.sample(triangle, u, v)?;
                    sample.normal = normals[triangle];
                    plane.set(texel, &self.value(seams, triangle, &sample));
                    if relief {
                        let [du, dv] = atlas.steps(triangle);
                        for (leg, point) in [[u + du, v], [u, v + dv]].into_iter().enumerate() {
                            let neighbor = super::material::seam_neighbor(
                                atlas,
                                chart,
                                [x, y],
                                triangle,
                                point,
                            );
                            if !neighbor {
                                let mut sample = atlas.sample(triangle, point[0], point[1])?;
                                sample.normal = normals[triangle];
                                plane.set_leg(
                                    texel,
                                    leg,
                                    None,
                                    &self.value(seams, triangle, &sample),
                                );
                            }
                        }
                    }
                }
            }
        }
        Ok(plane)
    }
}

fn mask(seam: &ResolvedSurfaceSeam, sample: &Sample) -> f64 {
    let [u, v] = [seam.u, seam.v];
    let from = sub(sample.world, seam.origin);
    let projection = [dot(u, from), dot(v, from)];
    let tangent_scale = |axis| {
        let normal = dot(axis, sample.normal).clamp(-1., 1.);
        (1. - normal * normal).sqrt()
    };
    let stripe = |axis, at, pitch, phase| {
        let scale = tangent_scale(axis);
        if scale < 1e-6 {
            return 0.;
        }
        filtered_stripe(
            at - phase,
            pitch,
            seam.width * scale,
            sample.footprint * scale,
        )
    };
    match &seam.pattern {
        SeamPattern::Stripes { pitch, phase } => stripe(u, projection[0], *pitch, *phase),
        SeamPattern::Grid { pitch, phase } => {
            let a = stripe(u, projection[0], pitch[0], phase[0]);
            let b = stripe(v, projection[1], pitch[1], phase[1]);
            a + b - a * b
        }
        SeamPattern::Polyline { points } => {
            let projection_normal = superspec_geometry::math::cross(u, v);
            let facing = dot(projection_normal, sample.normal);
            if facing.abs() < 1e-6 {
                return 0.;
            }
            let in_face = |[x, y]: [f64; 2]| {
                let flat = std::array::from_fn(|i| x * u[i] + y * v[i]);
                sub(
                    flat,
                    scale(projection_normal, dot(flat, sample.normal) / facing),
                )
            };
            let mut distance = f64::INFINITY;
            for edge in points.windows(2) {
                let [a, b] = [edge[0], edge[1]];
                let delta = in_face([b[0] - a[0], b[1] - a[1]]);
                let offset = in_face([projection[0] - a[0], projection[1] - a[1]]);
                let t = (dot(offset, delta) / dot(delta, delta)).clamp(0., 1.);
                distance = distance.min(superspec_geometry::math::length(sub(
                    offset,
                    scale(delta, t),
                )));
            }
            let footprint = sample.footprint.max(1e-10);
            let outer = seam.width / 2.;
            ((distance + footprint / 2.).min(outer) - (distance - footprint / 2.).max(-outer))
                .clamp(0., footprint)
                / footprint
        }
    }
}

fn filtered_stripe(position: f64, pitch: f64, width: f64, footprint: f64) -> f64 {
    let width = width.min(pitch);
    let footprint = footprint.max(1e-10);
    let position = position.rem_euclid(pitch) + width / 2.;
    let integral = |x: f64| (x / pitch).floor() * width + x.rem_euclid(pitch).min(width);
    ((integral(position + footprint / 2.) - integral(position - footprint / 2.)) / footprint)
        .clamp(0., 1.)
}

/// Derive the same stripe phase in the base tile's metric coordinates. Inspect every
/// triangle, because face transitions can change the base projection within one mesh.
pub(super) fn on_tile(
    seams: &[ResolvedSurfaceSeam],
    mesh: &LocalMesh,
    period: [f64; 2],
) -> Option<Vec<ResolvedSurfaceSeam>> {
    const EPS: f64 = 1e-7;
    let wrap = |phase: f64, pitch: f64| {
        let phase = phase.rem_euclid(pitch);
        if phase.min(pitch - phase) < EPS {
            0.
        } else {
            (phase * 1e9).round() / 1e9
        }
    };
    let axis_phase = |axis: [f64; 3], origin, i: usize, pitch: f64, phase: f64| {
        let ratio = period[i] / pitch;
        let repeats = ratio.round();
        if repeats < 1. || (repeats - ratio).abs() > 1e-9 || mesh.positions.is_empty() {
            return None;
        }
        let mut base_phase: Option<f64> = None;
        for (points, uvs) in mesh.positions.chunks_exact(3).zip(mesh.uvs.chunks_exact(3)) {
            let q: [f64; 3] = std::array::from_fn(|i| dot(sub(points[i], origin), axis));
            let along = |index: usize| (uvs[index][i] - uvs[0][i]) * period[i];
            let sign = [1., -1.].into_iter().find(|sign| {
                (1..3).all(|k| (q[k] - q[0] - sign * along(k)).abs() < EPS)
                    && (1..3).any(|k| along(k).abs() >= EPS)
            })?;
            let expected = wrap(sign * (phase - q[0]) + uvs[0][i] * period[i], pitch);
            if base_phase.is_some_and(|base| (base - expected).abs() > EPS) {
                return None;
            }
            base_phase = Some(expected);
        }
        base_phase
    };
    let find_axis = |axis, origin, pitch, phase| {
        (0..2).find_map(|i| Some((i, axis_phase(axis, origin, i, pitch, phase)?)))
    };
    seams
        .iter()
        .map(|seam| {
            if seam.triangles.is_some() {
                return None;
            }
            let (i, pattern) = match seam.pattern {
                SeamPattern::Stripes { pitch, phase } => {
                    let (i, phase) = find_axis(seam.u, seam.origin, pitch, phase)?;
                    (i, SeamPattern::Stripes { pitch, phase })
                }
                SeamPattern::Grid { pitch, phase } => {
                    let (i, a) = find_axis(seam.u, seam.origin, pitch[0], phase[0])?;
                    let b = axis_phase(seam.v, seam.origin, 1 - i, pitch[1], phase[1])?;
                    (
                        i,
                        SeamPattern::Grid {
                            pitch,
                            phase: [a, b],
                        },
                    )
                }
                SeamPattern::Polyline { .. } => return None,
            };
            let axes = [[1., 0., 0.], [0., 1., 0.]];
            Some(ResolvedSurfaceSeam {
                id: String::new(),
                source: String::new(),
                pointer: String::new(),
                origin: [0.; 3],
                u: axes[i],
                v: axes[1 - i],
                pattern,
                ..seam.clone()
            })
        })
        .collect()
}

pub(super) fn tile_sample(seams: &[ResolvedSurfaceSeam], sample: &Sample) -> SurfaceLayerSample {
    let mut result = SurfaceLayerSample::default();
    for seam in seams {
        let mask = mask(seam, sample);
        result.coverage += (1. - result.coverage) * mask;
        for (old, next) in result.pigment.iter_mut().zip(seam.color) {
            *old += (next - *old) * mask;
        }
        if let Some(next) = seam.roughness {
            result.roughness += (next - result.roughness) * mask;
            result.roughness_coverage += (1. - result.roughness_coverage) * mask;
        }
        result.height -= seam.relief * mask;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::filtered_stripe;

    #[test]
    fn seamed_materials_preserve_receiver_flags_at_every_level() {
        use superspec_model::instances::Model;
        use superspec_types::material::{AlphaMode, Material, MaterialLod};
        let flags = Material {
            alpha_mode: Some(AlphaMode::Mask),
            alpha_cutoff: Some(0.35),
            double_sided: Some(true),
            casts_shadow: Some(false),
            ..Default::default()
        };
        let mut near = Material {
            id: "near".into(),
            ..Default::default()
        };
        for (id, distance) in [("middle", 12.), ("far", 40.)] {
            near.lods.push(MaterialLod {
                screen_coverage: None,
                distance: Some(distance),
                material: Box::new(Material {
                    id: id.into(),
                    ..Default::default()
                }),
            });
        }
        let mut model = Model::default();
        model.materials.insert(near.id.clone(), near);
        super::preserve_pbr_flags(&mut model, &flags);
        let near = model.materials.values().next().unwrap();
        near.validate().unwrap();
        for material in
            std::iter::once(near).chain(near.lods.iter().map(|lod| lod.material.as_ref()))
        {
            assert_eq!(material.alpha_mode, flags.alpha_mode);
            assert_eq!(material.alpha_cutoff, flags.alpha_cutoff);
            assert_eq!(material.double_sided, flags.double_sided);
            assert_eq!(material.casts_shadow, flags.casts_shadow);
        }
    }

    #[test]
    fn stripe_width_and_filtering_are_independent_of_phase_and_pitch() {
        for offset in [-2., -1., 0., 1., 2.] {
            assert!((filtered_stripe(offset, 1., 0.006, 0.001) - 1.).abs() < 1e-9);
            assert!((filtered_stripe(offset + 0.003, 1., 0.006, 0.001) - 0.5).abs() < 1e-9);
            assert!(filtered_stripe(offset + 0.004, 1., 0.006, 0.001) < 1e-9);
        }
        assert!((filtered_stripe(0.2, 1., 0.006, 3.) - 0.006).abs() < 1e-9);
    }
}
