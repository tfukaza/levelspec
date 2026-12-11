//! Offline map pixels for an already placed planar chart.
use super::{
    encode::{byte, normal_bytes, srgb},
    session::{decoded_image, image_digest, source_assets},
};
use crate::{
    authoring::{
        Artifact, Diagnostic, MAX_ASSIGNMENTS, Project, Session, project::material_request,
    },
    materialspec::{
        program::{
            self, ChartDomain, Evaluator, Feature, FeatureSet, FieldSelection, Inputs,
            NamedFeature, NamedFeatures, OutputSet, Outputs, PlanarChart, Program, Sample,
        },
        screen_arris::pack_arris,
    },
};
use serde::Deserialize;
use std::{collections::BTreeMap, sync::Arc};
use superspec_geometry::math::{cross, dot, length, scale};
use superspec_types::numeric::sample_binary16;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlanarMaterialChart {
    pub material: String,
    pub domain: ChartDomain,
    #[serde(default)]
    pub features: Vec<Feature>,
    #[serde(default)]
    pub named_features: Vec<NamedFeature>,
    #[serde(default)]
    pub signed_arris: bool,
}

pub struct PlanarMaterialMaps {
    pub base_color: Vec<u8>,
    pub normal: Vec<u8>,
    pub properties: Vec<u8>,
}

struct Material {
    program: Arc<Program>,
    inputs: Inputs,
}

/// Compiled and decoded once for a sequence of charts from one portable project.
pub struct PreparedPlanarMaterials(BTreeMap<String, Material>);

impl Session {
    pub fn prepare_planar_materials(
        &mut self,
        project: &Project,
        assets: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PreparedPlanarMaterials, Vec<Diagnostic>> {
        let error = |source: &str, message: String| vec![Diagnostic::message(source, message)];
        if !(1..=MAX_ASSIGNMENTS).contains(&project.materials.len()) {
            return Err(error(
                &project.entry,
                "Invalid planar material assignment count.".into(),
            ));
        }
        let mut materials = BTreeMap::new();
        let mut images_by_name = BTreeMap::<String, Arc<Artifact>>::new();
        let mut images_by_content = BTreeMap::new();
        let mut decoded_bytes = 0usize;
        for assignment in &project.materials {
            let entry = &assignment.entry;
            let fail = |message| error(entry, message);
            if cancelled() {
                return Err(fail("Planar material preparation cancelled.".into()));
            }
            if assignment.id.is_empty()
                || materials.contains_key(&assignment.id)
                || !assignment.layers.is_empty()
            {
                return Err(fail(format!(
                    "Invalid or layered planar material assignment {}.",
                    assignment.id
                )));
            }
            let source = project
                .modules
                .get(entry)
                .ok_or_else(|| fail(format!("Missing material module {entry}.")))?;
            let request = material_request(project, assignment, source, Vec::new());
            let request = super::precomputed::resolve_owned(request, assets)?;
            let program = self.program(&request)?;
            if !program.metadata().externals.is_empty() {
                return Err(fail(
                    "Planar material maps cannot read external receiver planes.".into(),
                ));
            }
            let mut dependencies = BTreeMap::new();
            for name in program
                .metadata()
                .required_inputs
                .iter()
                .filter_map(|name| name.strip_prefix("image:"))
            {
                let decoded = if let Some(found) = images_by_name.get(name) {
                    found.clone()
                } else {
                    let bytes = assets(name).map_err(|reason| fail(format!("{name}: {reason}")))?;
                    let digest = image_digest(&bytes);
                    let image = if let Some(found) = images_by_content.get(&digest) {
                        Arc::clone(found)
                    } else {
                        let (image, size) = decoded_image(&bytes)
                            .map_err(|reason| fail(format!("{name}: {reason}")))?;
                        decoded_bytes = decoded_bytes.saturating_add(size);
                        if decoded_bytes > 128 * 1024 * 1024 {
                            return Err(fail(
                                "Decoded planar material images exceed the authoring allowance."
                                    .into(),
                            ));
                        }
                        let image = Arc::new(image);
                        images_by_content.insert(digest, image.clone());
                        image
                    };
                    images_by_name.insert(name.into(), image.clone());
                    image
                };
                dependencies.insert(format!("image/{name}"), decoded);
            }
            let (Artifact::Inputs(assets), _) =
                source_assets(&dependencies, &self.mips).map_err(fail)?
            else {
                unreachable!("material asset inputs")
            };
            let inputs = Inputs {
                parameters: request.parameters,
                seed: request.seed,
                edges: request.edges,
                ..(*assets).clone()
            };
            materials.insert(assignment.id.clone(), Material { program, inputs });
        }
        Ok(PreparedPlanarMaterials(materials))
    }
}

impl PreparedPlanarMaterials {
    pub fn bake(
        &self,
        request: PlanarMaterialChart,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<PlanarMaterialMaps, Vec<Diagnostic>> {
        let material = self.0.get(&request.material).ok_or_else(|| {
            vec![Diagnostic::message(
                &request.material,
                "No such prepared planar material.",
            )]
        })?;
        let metadata = material.program.metadata();
        let fail = |message| vec![Diagnostic::message(&metadata.entry, message)];
        if request.domain.gutter > 8 && request.signed_arris {
            return Err(fail(
                "Signed arris chart gutter exceeds eight texels.".into(),
            ));
        }
        if request.features.len() > program::MAX_NAMED_SEGMENTS
            || request.features.iter().any(|f| {
                f.start
                    .iter()
                    .chain(&f.end)
                    .chain(f.normal.iter().flatten())
                    .chain([&f.angle])
                    .any(|v| !v.is_finite() || v.abs() > 1e12)
            })
        {
            return Err(fail(
                "Planar chart features exceed their finite coordinate or count allowance.".into(),
            ));
        }
        let frame = normal_frame(&request.domain).map_err(fail)?;
        let gutter = request.domain.gutter;
        let chart = PlanarChart::new(request.domain).map_err(fail)?;
        let named = NamedFeatures::new(&request.named_features).map_err(fail)?;
        let features = FeatureSet::new(request.features);
        let mut evaluator = material
            .program
            .evaluator_with_feature_sets(&material.inputs, &features, &named)
            .map_err(|error| vec![error.into()])?;
        let selection = material.program.select_fields(&[]).map_err(fail)?;
        let relief = metadata.outputs.iter().any(|output| {
            matches!(
                output.as_str(),
                "height" | "receiver_normal" | "normal_offset"
            )
        });
        let layout = Layout {
            gutter,
            frame,
            relief,
            signed_arris: request.signed_arris,
        };
        raster(
            &chart,
            layout,
            &mut evaluator,
            &selection,
            &metadata.entry,
            cancelled,
        )
        .map_err(|error| vec![error])
    }
}

fn normal_frame(domain: &ChartDomain) -> Result<[[f64; 3]; 3], String> {
    fn unit(v: [f64; 3]) -> Result<[f64; 3], String> {
        let magnitude = length(v);
        if magnitude.is_finite() && magnitude > 1e-12 {
            Ok(scale(v, magnitude.recip()))
        } else {
            Err("Planar chart normal frame is degenerate.".into())
        }
    }
    let normal = unit(domain.normal)?;
    let projection = dot(normal, domain.u);
    let u = unit(std::array::from_fn(|i| {
        domain.u[i] - normal[i] * projection
    }))?;
    let v = cross(normal, u);
    let v = if dot(v, domain.v) > 0. {
        scale(v, -1.)
    } else {
        v
    };
    Ok([u, v, normal])
}

type Arris = [f64; 2];

fn arris_channels(row: &[Outputs]) -> Vec<Arris> {
    row.iter()
        .map(|out| [out.emissive[0], out.emissive[2]].map(|v| sample_binary16(v.max(0.))))
        .collect()
}

fn arris_row(dst: &mut [u8], closest: &[Arris], inward_y: &[Arris], steps_y: usize, pad: usize) {
    let max_x = pad + closest.len() - 1;
    for (x, pixel) in dst.chunks_exact_mut(4).enumerate() {
        let inner = x.clamp(pad, max_x);
        let inward = if x < inner {
            (inner + 1).min(max_x)
        } else if x > inner {
            (inner - 1).max(pad)
        } else {
            inner
        };
        let [distance, strength] = closest[inner - pad];
        let [red, blue] = pack_arris(
            distance,
            strength,
            [closest[inward - pad][0], inward_y[inner - pad][0]],
            [x.abs_diff(inner), steps_y],
        );
        pixel[0] = red;
        pixel[2] = blue;
    }
}

struct Layout {
    gutter: usize,
    frame: [[f64; 3]; 3],
    relief: bool,
    signed_arris: bool,
}

fn raster(
    chart: &PlanarChart,
    layout: Layout,
    evaluator: &mut Evaluator<'_>,
    selection: &FieldSelection,
    source: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<PlanarMaterialMaps, Diagnostic> {
    let Layout {
        gutter: pad,
        frame: [u, v, n],
        relief,
        signed_arris,
    } = layout;
    let fail = |message: String| Diagnostic::message(source, message);
    let [w, h] = chart.size();
    let [step_u, step_v] = chart.texel_step();
    let roles = OutputSet::BASE_COLOR
        .union(OutputSet::ROUGHNESS)
        .union(OutputSet::METALNESS)
        .union(OutputSet::HEIGHT)
        .union(OutputSet::RECEIVER_NORMAL)
        .union(OutputSet::NORMAL_OFFSET);
    let roles = if signed_arris {
        roles.union(OutputSet::EMISSIVE)
    } else {
        roles
    };
    let mut samples = Vec::<Sample>::new();
    let mut scratch = Vec::new();
    let mut row = |y| {
        if cancelled() {
            return Err(fail("Planar chart cancelled.".into()));
        }
        chart.inner_row(y, &mut samples);
        evaluator.replenish_row(samples.len());
        evaluator
            .evaluate_row(&samples, roles, selection, &mut scratch)
            .map_err(Diagnostic::from)
    };
    let mut maps = PlanarMaterialMaps {
        base_color: Vec::with_capacity(w * h * 4),
        normal: Vec::with_capacity(w * h * 4),
        properties: Vec::with_capacity(w * h * 4),
    };
    let mut rows = [row(0)?, Vec::new()];
    let last_col = w - 2 * pad - 1;
    let last_inner = h - pad - 1;
    let boundary = [
        pad,
        (pad + 1).min(last_inner),
        last_inner.saturating_sub(1).max(pad),
        last_inner,
    ];
    let mut arris = [const { Vec::new() }; 4];
    for y in 0..h {
        let advance = (pad..last_inner).contains(&y);
        if advance {
            rows[1] = row(y + 1 - pad)?;
        }
        let current = &rows[0];
        let below = if advance { &rows[1] } else { current };
        let mut previous = None::<[f64; 3]>;
        let column = |x: usize| x.saturating_sub(pad).min(last_col);
        for x in 0..w {
            let col = column(x);
            let out = &current[col];
            maps.base_color.extend(out.base_color.map(srgb));
            maps.base_color.push(255);
            maps.properties
                .extend([255, byte(out.roughness), byte(out.metalness), 255]);
            if !relief {
                maps.normal.extend([128, 128, 255, 255]);
                continue;
            }
            let height = |out: &Outputs| f64::from(out.height as f32);
            let center = height(out);
            let right = height(&current[column(x + 1)]);
            let down = height(&below[col]);
            let mut normal = [-(right - center) / step_u, (down - center) / step_v, 1.];
            let length = length(normal);
            if !length.is_finite() {
                return Err(fail(
                    "Planar chart height exceeds the finite relief range.".into(),
                ));
            }
            normal = scale(normal, length.recip());
            if let Some(adjusted) = out.receiver_normal {
                normal =
                    program::orient_relief(normal, u, v, n, adjusted.map(|a| f64::from(a as f32)))
                        .map_err(|error| fail(error.into()))?;
            }
            if let Some(offset) = out.normal_offset {
                normal = program::bend_shaded(normal, u, v, n, offset.map(sample_binary16))
                    .map_err(|error| fail(error.into()))?;
            }
            maps.normal.extend(normal_bytes(normal, previous, [x, y]));
            previous = Some(normal);
        }
        if signed_arris && (pad..=last_inner).contains(&y) {
            let values = arris_channels(current);
            for (i, row) in boundary.into_iter().enumerate() {
                if row == y {
                    arris[i].clone_from(&values);
                }
            }
            arris_row(
                &mut maps.properties[y * w * 4..(y + 1) * w * 4],
                &values,
                &values,
                0,
                pad,
            );
        }
        if advance {
            rows.swap(0, 1);
        }
    }
    if signed_arris {
        for y in (0..pad).chain(last_inner + 1..h) {
            let (edge, inward, distance) = if y < pad {
                (0, 1, pad - y)
            } else {
                (3, 2, y - last_inner)
            };
            arris_row(
                &mut maps.properties[y * w * 4..(y + 1) * w * 4],
                &arris[edge],
                &arris[inward],
                distance,
                pad,
            );
        }
    }
    Ok(maps)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authoring::MaterialAssignment;
    use superspec_types::material::shader::Mapping;

    fn domain() -> ChartDomain {
        ChartDomain {
            width: 4,
            height: 4,
            gutter: 1,
            origin: [0., 0., 0.],
            u: [1., 0., 0.],
            v: [0., -1., 0.],
            uv_origin: [0., 0.],
            uv_u: [1., 0.],
            uv_v: [0., 1.],
            normal: [0., 0., 1.],
            mapping: Mapping::Uv,
            extent: [1., 1.],
            object_origin: [0., 0., 0.],
            bounds_min: [0., -1., 0.],
            bounds_max: [1., 0., 0.],
            gravity: [0., 0., -1.],
        }
    }

    const SOURCE: &str = r#"import { add, defineMaterial, mul, surface, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: {
  baseColor: vec3(0, 0.25, 1), roughness: 0.5, metalness: 0.25,
  height: add(surface.x, surface.y),
  emissive: vec3(add(0.125, mul(0.5, surface.x)), 0, 0.5),
} });"#;

    #[test]
    fn planar_chart_maps_keep_right_down_derivatives_and_signed_gutters() {
        let entry = "ramp.material.ts";
        let project = Project {
            modules: BTreeMap::from([(entry.into(), SOURCE.into())]),
            materials: vec![MaterialAssignment {
                id: "ramp".into(),
                entry: entry.into(),
                ..Default::default()
            }],
            ..Project::default()
        };
        let prepared = Session::default()
            .prepare_planar_materials(
                &project,
                &|name| Err(format!("Unexpected asset {name}.")),
                &|| false,
            )
            .unwrap();
        let request = |signed_arris| PlanarMaterialChart {
            material: "ramp".into(),
            domain: domain(),
            features: Vec::new(),
            named_features: Vec::new(),
            signed_arris,
        };
        let properties = prepared.bake(request(false), &|| false).unwrap().properties;
        assert!(properties.chunks_exact(4).all(|p| p == [255, 128, 64, 255]));
        let maps = prepared.bake(request(true), &|| false).unwrap();
        assert!(
            maps.base_color
                .chunks_exact(4)
                .all(|p| p == [0, 137, 255, 255])
        );
        for row in maps.properties.chunks_exact(16) {
            // Half-distance is 1/4 at the first interior, 1/2 at the second.
            // The left gutter extrapolates to zero. The right gutter keeps its last value.
            assert_eq!(
                row,
                [
                    51, 128, 128, 255, 102, 128, 128, 255, 153, 128, 128, 255, 153, 128, 128, 255
                ]
            );
        }
        for (x, y, expected) in [
            (0, 0, [0., 0., 1.]),
            (
                1,
                1,
                [-1. / 3f64.sqrt(), 1. / 3f64.sqrt(), 1. / 3f64.sqrt()],
            ),
            (2, 1, [0., 1. / 2f64.sqrt(), 1. / 2f64.sqrt()]),
            (1, 2, [-1. / 2f64.sqrt(), 0., 1. / 2f64.sqrt()]),
        ] {
            let offset = (y * 4 + x) * 4;
            for (channel, value) in expected.into_iter().enumerate() {
                let predicted = ((value + 1.) * 127.5).round() as u8;
                assert!(predicted.abs_diff(maps.normal[offset + channel]) <= 1);
            }
            assert_eq!(maps.normal[offset + 3], 255);
        }
        let errors = prepared.bake(request(false), &|| true).err().unwrap();
        assert_eq!(errors[0].source_name, entry);
        assert!(errors[0].message.contains("cancelled"));
    }
}
