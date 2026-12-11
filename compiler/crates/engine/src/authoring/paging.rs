use super::{Diagnostic, Receiver, Request, Session, receiver::Atlas};
use crate::materialspec::program;
use std::{collections::BTreeMap, sync::Arc};
use superspec_geometry::{
    math::{V3, cross, dot, sub, unit},
    mesh::metric_plane_axes,
};
use superspec_model::{Mesh, Scene, attributes::VertexAttribute};

const PAGE_EDGE: usize = 1024;
#[derive(Clone, Debug, serde::Serialize)]
pub struct PageContext {
    pub(super) bounds: [V3; 2],
    pub(super) features: Vec<program::Feature>,
    pub(super) dropped: bool,
}

#[derive(Clone, Copy)]
struct Site {
    uv: [f64; 2],
    weights: V3,
}

fn clip(input: &[Site], axis: usize, edge: f64, upper: bool) -> Vec<Site> {
    let mut out = Vec::new();
    let Some(mut previous) = input.last().copied() else {
        return out;
    };
    for &next in input {
        let a = previous.uv[axis] - edge;
        let b = next.uv[axis] - edge;
        if a * b < 0. {
            let t = a / (a - b);
            let mut uv =
                std::array::from_fn(|i| previous.uv[i] + (next.uv[i] - previous.uv[i]) * t);
            uv[axis] = edge;
            out.push(Site {
                uv,
                weights: std::array::from_fn(|i| {
                    previous.weights[i] + (next.weights[i] - previous.weights[i]) * t
                }),
            });
        }
        if (upper && b <= 0.) || (!upper && b >= 0.) {
            out.push(next);
        }
        previous = next;
    }
    out
}

fn cells(sites: &[Site], axis: usize) -> std::ops::RangeInclusive<i64> {
    let low = sites
        .iter()
        .map(|s| s.uv[axis])
        .fold(f64::INFINITY, f64::min)
        .floor() as i64;
    let high = sites
        .iter()
        .map(|s| s.uv[axis])
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as i64;
    low..=high.saturating_sub(1)
}

#[derive(Default)]
struct Geometry {
    vertices: Vec<([usize; 3], V3)>,
}

fn partition(
    receiver: &Receiver,
    density: f64,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<Geometry>, String> {
    if !superspec_types::material::receiver::valid_texel_density(density) {
        return Err(format!(
            "Invalid material page density {density} for {}.",
            receiver.id
        ));
    }
    let mut pages = BTreeMap::new();
    let mut vertices = 0usize;
    for triangle in receiver.indices.chunks_exact(3) {
        let indices: [usize; 3] = std::array::from_fn(|i| triangle[i] as usize);
        let xyz = indices.map(|i| <V3>::try_from(&receiver.positions[i * 3..i * 3 + 3]).unwrap());
        let normal = unit(cross(sub(xyz[1], xyz[0]), sub(xyz[2], xyz[0])))?;
        let (_, axes) = metric_plane_axes(normal).ok_or("Invalid material page orientation.")?;
        let plane = normal.map(|v| (v * 1e8).round() as i64);
        let offset = (dot(xyz[0], normal) * 1e6).round() as i64;
        let sites = [0, 1, 2].map(|i| Site {
            uv: axes.map(|axis| dot(xyz[i], axis) * density / PAGE_EDGE as f64),
            weights: std::array::from_fn(|k| if i == k { 1. } else { 0. }),
        });
        // A single triangle crossing this many columns or rows cannot fit the
        // material count limit, regardless of the number of triangles after clipping.
        if sites
            .iter()
            .flat_map(|s| s.uv)
            .any(|v| !v.is_finite() || v.abs() >= (1u64 << 52) as f64)
            || (0..2).any(|axis| {
                let range = cells(&sites, axis);
                range.end().saturating_sub(*range.start())
                    >= superspec_types::limits::MAX_SCENE_MATERIALS as i64
            })
        {
            return Err(format!(
                "Material page grid for {} exceeds its addressable extent at {density} texels/m.",
                receiver.id
            ));
        }
        for x in cells(&sites, 0) {
            let strip = clip(&clip(&sites, 0, x as f64, false), 0, (x + 1) as f64, true);
            for y in cells(&strip, 1) {
                if cancelled() {
                    return Err("Material paging cancelled.".into());
                }
                let polygon = clip(&clip(&strip, 1, y as f64, false), 1, (y + 1) as f64, true);
                for i in 1..polygon.len().saturating_sub(1) {
                    let face = [polygon[0], polygon[i], polygon[i + 1]];
                    // Use the same representable positions as exported triangles.
                    // Intersections a fraction of an ulp apart can otherwise form
                    // a zero-area face after conversion to the portable mesh.
                    let p: [V3; 3] = face.map(|s| {
                        std::array::from_fn(|axis| {
                            f64::from(
                                (0..3).map(|k| xyz[k][axis] * s.weights[k]).sum::<f64>() as f32
                            )
                        })
                    });
                    if unit(cross(sub(p[1], p[0]), sub(p[2], p[0]))).is_err() {
                        continue;
                    }
                    let page = pages
                        .entry((plane, offset, x, y))
                        .or_insert_with(Geometry::default);
                    page.vertices.extend(face.map(|s| (indices, s.weights)));
                    vertices += 3;
                    if vertices > superspec_types::limits::MAX_WORLD_VERTICES
                        || pages.len() > superspec_types::limits::MAX_SCENE_MATERIALS
                    {
                        return Err(format!(
                            "Material pages for {} exceed the world geometry or material count allowance at {density} texels/m.",
                            receiver.id
                        ));
                    }
                }
            }
        }
    }
    Ok(pages.into_values().collect())
}

impl Geometry {
    fn samples<T: Copy + Into<f64>>(&self, data: &[T], width: usize) -> Vec<f64> {
        self.vertices
            .iter()
            .flat_map(|&(indices, weights)| {
                (0..width).map(move |component| {
                    (0..3)
                        .map(|k| data[indices[k] * width + component].into() * weights[k])
                        .sum::<f64>()
                })
            })
            .collect()
    }

    fn receiver(&self, source: &Receiver, id: String) -> Result<Receiver, String> {
        let mut normals = self.samples(&source.normals, 3);
        for n in normals.chunks_exact_mut(3) {
            let v = unit([n[0], n[1], n[2]])?;
            n.copy_from_slice(&v);
        }
        let mut attrs = BTreeMap::new();
        for (key, attr) in &source.vertex_attributes {
            attrs.insert(
                key.clone(),
                VertexAttribute {
                    components: attr.components,
                    values: self
                        .samples(&attr.values, attr.components)
                        .into_iter()
                        .map(|v| v as f32)
                        .collect(),
                },
            );
        }
        Ok(Receiver {
            id,
            object_id: source.object_id.clone(),
            positions: self.samples(&source.positions, 3),
            normals,
            uvs: self.samples(&source.uvs, 2),
            indices: (0..self.vertices.len() as u32).collect(),
            object_to_world: source.object_to_world,
            contacts: Vec::new(),
            vertex_attributes: attrs,
        })
    }
}

impl Session {
    pub(crate) fn page_world_material(
        &mut self,
        scene: &mut Scene,
        request: &mut Request,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<(), Vec<Diagnostic>> {
        if request.profile == super::Profile::Preview {
            return Ok(());
        }
        if request.receivers.is_empty() {
            return Ok(());
        }
        let fail = |message: String| vec![Diagnostic::message(&request.entry, message)];
        request.fit_texel_density = false;
        // The production metric default is a physical target too. Make it
        // explicit so a successful repeat or ordinary small atlas cannot fit it down.
        for receiver in &request.receivers {
            if request.density_of(&receiver.id).is_none()
                && let Some(target) = request.chart_sizing(&receiver.id).1
            {
                request.texel_densities.insert(receiver.id.clone(), target);
            }
        }
        let tiled = super::material::repeated::repeat_receivers(
            request,
            self.program(request)?.as_ref(),
            self.shared_tile_period,
        )
        .unwrap_or_default();
        if !tiled.is_empty() && tiled.iter().all(|fit| *fit) {
            return Ok(());
        }
        let mut result = Vec::new();
        let originals: BTreeMap<_, _> = scene
            .manifest
            .meshes
            .iter()
            .enumerate()
            .map(|(i, m)| (m.id.clone(), i))
            .collect();
        for (index, source) in std::mem::take(&mut request.receivers)
            .into_iter()
            .enumerate()
        {
            if tiled.get(index) == Some(&true) {
                result.push(source);
                continue;
            }
            let Some(density) = request.chart_sizing(&source.id).1 else {
                result.push(source);
                continue;
            };
            let index = *originals.get(&source.id).ok_or_else(|| {
                fail(format!(
                    "Missing source mesh for material receiver {}.",
                    source.id
                ))
            })?;
            let original = scene.manifest.meshes[index].clone();
            let bounds = original.bounds;
            let external_plane = request.planes.get(&source.id).is_some_and(|planes| {
                planes
                    .values()
                    .any(|p| matches!(p, super::PlaneSource::Asset(_)))
            });
            if Atlas::layout_for_request(source.clone(), request).is_ok_and(|a| {
                (external_plane || a.width.max(a.height) <= PAGE_EDGE + 4)
                    && a.density + 1e-6 >= density
            }) {
                result.push(source);
                continue;
            }
            // Use the complete receiver to derive physical edges and bounds before cutting it.
            let (features, dropped) = super::receiver::physical_features(
                &source,
                request
                    .part_edges
                    .get(&source.id)
                    .map(Vec::as_slice)
                    .unwrap_or_default(),
            );
            let context = Arc::new(PageContext {
                bounds,
                features,
                dropped,
            });
            if external_plane {
                return Err(fail(format!(
                    "Receiver {} uses an atlas-space external plane that cannot be resampled onto material pages.",
                    source.id
                )));
            }
            let pages = partition(&source, density, cancelled).map_err(&fail)?;
            if pages.is_empty() {
                return Err(fail(format!(
                    "Receiver {} has no drawable material pages.",
                    source.id
                )));
            }
            let mut ids = Vec::new();
            for (number, geometry) in pages.into_iter().enumerate() {
                let id = format!("{}/material-page/{number}", source.id);
                if originals.contains_key(&id) {
                    return Err(fail(format!("Duplicate material page identity {id}.")));
                }
                let page = geometry.receiver(&source, id.clone()).map_err(&fail)?;
                request.page_contexts.insert(id.clone(), context.clone());
                request.texel_densities.insert(id.clone(), density);
                if let Some(planes) = request.planes.get(&source.id).cloned() {
                    request.planes.insert(id.clone(), planes);
                }
                if let Some(seams) = request.surface_seams.get(&source.id).cloned() {
                    request.surface_seams.insert(id.clone(), seams);
                }
                if let Some(anchor) = request.anchors.get(&source.id).copied() {
                    request.anchors.insert(id.clone(), anchor);
                }
                if let Some(named) = request.features.get(&source.id).cloned() {
                    request.features.insert(id.clone(), named);
                }
                // Replacement uses the baked geometry. A zero-length slot carries source ownership
                // through the model admission stage without duplicating the original vertices.
                scene.manifest.meshes.push(Mesh {
                    id: id.clone(),
                    mesh_artifact_id: None,
                    vertex_start: 0,
                    vertex_count: 0,
                    index_start: 0,
                    index_count: 0,
                    ..original.clone()
                });
                ids.push(id);
                result.push(page);
            }
            scene.manifest.meshes[index].visible = false;
            for level in scene
                .manifest
                .geometry_lods
                .iter_mut()
                .flat_map(|g| &mut g.levels)
            {
                if let Some(i) = level.meshes.iter().position(|id| id == &source.id) {
                    level.meshes.splice(i..=i, ids.iter().cloned());
                }
            }
        }
        request.receivers = result;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authoring::{Contact, Mapping, Profile};

    #[test]
    fn clipped_pages_cover_a_translated_surface_and_preserve_affine_inputs() {
        let mut source = super::super::receiver::swatch([40., 40.]);
        source.id = "wall-face".into();
        for p in source.positions.chunks_exact_mut(3) {
            p[0] -= 16.;
            p[1] = -3.;
            p[2] -= 8.;
        }
        source.vertex_attributes.insert(
            "_WEIGHT".into(),
            VertexAttribute {
                components: 1,
                values: [2., 3., 5., 4.].into(),
            },
        );
        source.contacts.push(Contact {
            start: [-16., -3., -8.],
            end: [24., -3., -8.],
        });
        let bounds = [[-16., -3., -8.], [24., -3., 32.]];
        let (features, dropped) = super::super::receiver::physical_features(&source, &[]);
        assert!(
            features
                .iter()
                .any(|f| f.kind == program::FeatureKind::Contact)
        );
        let context = Arc::new(PageContext {
            bounds,
            features,
            dropped,
        });
        let mut request = Request {
            profile: Profile::Production,
            mapping: Mapping::Metric,
            texel_density: Some(128.),
            ..Request::default()
        };
        let pieces = partition(&source, 128., &|| false).unwrap();
        assert_eq!(pieces.len(), 25);
        let mut area = 0.;
        for (i, piece) in pieces.iter().enumerate() {
            let receiver = piece
                .receiver(&source, format!("wall-face/material-page/{i}"))
                .unwrap();
            assert_eq!(receiver.object_id, source.object_id);
            for (v, p) in receiver.positions.chunks_exact(3).enumerate() {
                let [u, w] = [(p[0] + 16.) / 40., (p[2] + 8.) / 40.];
                assert!((receiver.uvs[v * 2] - u).abs() < 1e-10);
                assert!((receiver.uvs[v * 2 + 1] - w).abs() < 1e-10);
                assert!(
                    (f64::from(receiver.vertex_attributes["_WEIGHT"].values[v])
                        - (2. + u + 2. * w))
                        .abs()
                        < 1e-6
                );
            }
            for face in receiver.positions.chunks_exact(9) {
                let [a, b, c]: [V3; 3] =
                    std::array::from_fn(|n| face[3 * n..3 * n + 3].try_into().unwrap());
                let signed_area = cross(sub(b, a), sub(c, a))[1] * -0.5;
                assert!(signed_area > 0.);
                area += signed_area;
            }
            request
                .page_contexts
                .insert(receiver.id.clone(), context.clone());
            let atlas = Atlas::layout_for_request(receiver, &request).unwrap();
            assert_eq!(atlas.density, 128.);
            // Full-density core and a 16-texel neighbor margin on each side.
            assert_eq!((atlas.width, atlas.height), (1056, 1056));
            let frame = atlas.material_receiver(false).frame;
            assert_eq!(frame.bounds_min, bounds[0]);
            assert_eq!(frame.bounds_max, bounds[1]);
            assert_eq!(atlas.features().0.features().len(), context.features.len());
        }
        assert!((area - 1600.).abs() < 1e-8);
    }

    #[test]
    fn an_unaddressable_density_and_cancellation_stop_before_page_allocation() {
        let source = super::super::receiver::swatch([1., 1.]);
        assert!(
            partition(&source, 1e30, &|| false)
                .err()
                .unwrap()
                .contains("extent")
        );
        assert!(
            partition(&source, 128., &|| true)
                .err()
                .unwrap()
                .contains("cancelled")
        );
    }

    #[test]
    fn each_side_of_a_metric_page_boundary_shades_its_neighbors_gutters() {
        let source = super::super::receiver::swatch([16., 4.]);
        let mut request = Request {
            profile: Profile::Production, mapping: Mapping::Metric, texel_density: Some(128.),
            source: r#"import { defineMaterial, mul, surface, vec3 } from "@superspec/material/v1";
                export default defineMaterial({ base: { baseColor: vec3(mul(surface.x, 0.05)), roughness: mul(surface.y, 0.2) } });"#.into(),
            ..Request::default()
        };
        let mut session = Session::with_native_generators(0, None).unwrap();
        let material = session.program(&request).unwrap();
        let parts = partition(&source, 128., &|| false).unwrap();
        assert_eq!(parts.len(), 2);
        let mut strips = Vec::new();
        for (i, piece) in parts.iter().enumerate() {
            let id = format!("wall-{i}");
            let receiver = piece.receiver(&source, id.clone()).unwrap();
            request.page_contexts.insert(
                id,
                Arc::new(PageContext {
                    bounds: [[0.; 3], [16., 0., 4.]],
                    features: Vec::new(),
                    dropped: false,
                }),
            );
            let atlas = Atlas::for_request(receiver, &request).unwrap();
            assert_eq!(atlas.charts.len(), 1);
            let chart = &atlas.charts[0];
            let edge = if i == 0 { chart.width - 16 } else { 16 };
            let x0 = edge - 2;
            let mut samples = Vec::new();
            for (column, x) in (x0..x0 + 4).enumerate() {
                for row in [0, 31, 511] {
                    let (triangle, u, v) = atlas.texel(chart, x, 16 + row);
                    let sample = atlas.sample(triangle, u, v).unwrap();
                    let expected = [8. + (column as f64 - 1.5) / 128., (row as f64 + 0.5) / 128.];
                    assert_eq!(sample.surface, expected);
                    assert_eq!(sample.footprint, 1. / 128.);
                    let value = material
                        .evaluate(&program::Inputs::default(), &sample)
                        .unwrap();
                    assert!((value.base_color[0] - 0.05 * expected[0]).abs() < 1e-7);
                    assert!((value.roughness - 0.2 * expected[1]).abs() < 1e-7);
                    samples.push((value.base_color, value.roughness));
                }
            }
            // Exercise the delivery filter on quantized, high-frequency pigment
            // at the two bilinear taps straddling the shared edge.
            let rgba = (0..chart.width)
                .flat_map(|x| {
                    let (triangle, u, v) = atlas.texel(chart, x, 47);
                    let sample = atlas.sample(triangle, u, v).unwrap();
                    let cell = (sample.surface[0] * 128.).floor() as i32;
                    let value = (cell * cell + 43 * cell).rem_euclid(251) as u8;
                    [value, value, value, 255]
                })
                .collect();
            let row = superspec_codec::image::Image {
                width: chart.width,
                height: 1,
                rgba,
                mime: "image/png",
            };
            let mut filtered = Vec::new();
            for divisor in [2, 4] {
                let image = superspec_model::lod::texture::lanczos::resample(
                    &row,
                    [row.width / divisor, 1],
                    &|| false,
                )
                .unwrap();
                filtered.extend_from_slice(
                    &image.rgba[(edge / divisor - 1) * 4..(edge / divisor + 1) * 4],
                );
            }
            strips.push((samples, filtered));
        }
        assert_eq!(strips[0], strips[1]);
    }

    #[test]
    fn a_large_repeat_bakes_the_visible_patch_and_a_small_repeat_remains_shared() {
        let source = super::super::receiver::swatch([1., 1.]);
        let mut session = Session::with_native_generators(0, None).unwrap();
        let mut request = Request {
            receivers: vec![source], profile: Profile::Production, mapping: Mapping::Metric,
            texel_density: Some(32.), resolution: 32,
            source: r#"import { clamp, defineMaterial, repeat, surface, vec2, vec3 } from "@superspec/material/v1";
                const tile = repeat(surface, vec2(1, 1));
                export default defineMaterial({ base: { baseColor: vec3(clamp(tile.x, 0, 1)) } });"#.into(),
            ..Request::default()
        };
        let assets = |key: &str| Err(format!("unrequested asset {key}"));
        let small = session
            .build_bound_material(&request, 1, &assets, &|| false)
            .unwrap();
        assert_eq!(small.metadata["surfaceRepeat"], serde_json::json!([1., 1.]));
        request.source = request.source.replace("vec2(1, 1)", "vec2(10000, 10000)");
        let large = session
            .build_bound_material(&request, 2, &assets, &|| false)
            .unwrap();
        assert!(large.metadata.get("surfaceRepeat").is_none());
        let atlas = &large.metadata["atlases"][0];
        assert_eq!(atlas["texelsPerMeter"], 32.);
        assert!(atlas["width"].as_f64().unwrap() <= 128.);
    }

    #[test]
    fn shared_tiles_serve_the_receivers_they_fit_and_chart_the_others() {
        let named = |id: &str, side: f64| Receiver {
            id: id.into(),
            object_id: id.into(),
            ..super::super::receiver::swatch([side, side])
        };
        // Leaning between two axes, the box projection would stretch a tile across it, so a
        // shared tile is laid out in the face's own plane.
        let mut leaning = named("leaning", 1.);
        for corner in leaning.positions.chunks_exact_mut(3) {
            corner[1] = corner[0];
        }
        for normal in leaning.normals.chunks_exact_mut(3) {
            normal.copy_from_slice(&[0.5f64.sqrt(), -(0.5f64.sqrt()), 0.]);
        }
        let request = Request {
            receivers: vec![named("near", 1.), leaning, named("fine", 0.02), named("far", 2.)],
            profile: Profile::Production, mapping: Mapping::Object,
            texel_density: Some(32.), resolution: 32,
            // No tile of a meter can hold this many texels: the receiver keeps a chart.
            texel_densities: [("fine".to_owned(), 20_000.)].into(),
            source: r#"import { clamp, defineMaterial, surface, vec3 } from "@superspec/material/v1";
                export default defineMaterial({ base: { baseColor: vec3(clamp(surface.x, 0, 1)) } });"#.into(),
            ..Request::default()
        };
        let assets = |key: &str| Err(format!("unrequested asset {key}"));
        let mut session = Session::with_native_generators(0, None).unwrap();
        session.set_shared_material_tiles(Some(1.));
        let output = session.build(&request, 1, &assets, &|| false).unwrap();
        let material = |id: &str| {
            let instance = output.model.instances.iter().find(|i| i.id == id);
            instance.unwrap().material.clone().unwrap()
        };
        assert_eq!(material("near"), material("far"));
        assert_eq!(material("near"), material("leaning"));
        assert_ne!(material("near"), material("fine"));
        // The leaning face keeps its true size on the tile: a meter by the root of two.
        let leaning = output.model.instances.iter().find(|i| i.id == "leaning").unwrap();
        let uvs = &output.model.meshes[&leaning.mesh].uvs;
        let span = |axis: usize| {
            let values = uvs.iter().map(|uv| uv[axis]);
            values.clone().fold(f64::MIN, f64::max) - values.fold(f64::MAX, f64::min)
        };
        let mut spans = [span(0), span(1)];
        spans.sort_by(f64::total_cmp);
        assert!((spans[0] - 1.).abs() < 1e-4 && (spans[1] - 2f64.sqrt()).abs() < 1e-4);

        // Without shared tiles the recipe has no period, so every receiver is charted.
        let mut charted = Session::with_native_generators(0, None).unwrap();
        let output = charted.build(&request, 1, &assets, &|| false).unwrap();
        assert!(output.metadata.get("surfaceRepeat").is_none());

        // A recipe with its own pattern shares its tile with the leaning face too, at true
        // size, once shared tiles are on; without them that face keeps a chart.
        let patterned = Request {
            source: r#"import { clamp, defineMaterial, repeat, surface, vec2, vec3 } from "@superspec/material/v1";
                const tile = repeat(surface, vec2(1, 1));
                export default defineMaterial({ base: { baseColor: vec3(clamp(tile.x, 0, 1)) } });"#.into(),
            texel_densities: Default::default(),
            receivers: request.receivers.iter().filter(|r| r.id != "fine").cloned().collect(),
            ..request
        };
        let shares = |session: &mut Session| {
            let output = session.build(&patterned, 1, &assets, &|| false).unwrap();
            let material = |id: &str| {
                let instance = output.model.instances.iter().find(|i| i.id == id);
                instance.unwrap().material.clone().unwrap()
            };
            let far = output.model.instances.iter().find(|i| i.id == "far").unwrap();
            let mesh = &output.model.meshes[&far.mesh];
            // The two-metre receiver keeps two repeats of the same one-metre tile.
            for (position, uv) in mesh.positions.iter().zip(&mesh.uvs) {
                assert_eq!(*uv, [position[0], position[2]]);
            }
            (material("near") == material("far"), material("near") == material("leaning"))
        };
        assert_eq!(shares(&mut session), (true, true));
        // The default detects the recipe's period and retains the leaning face's authored
        // projection. That chart cannot prevent the two compatible receivers from sharing.
        let mut automatic = Session::with_native_generators(0, None).unwrap();
        automatic.measure_material_bake(None);
        assert_eq!(shares(&mut automatic), (true, false));
        let stats = serde_json::to_value(automatic.material_bake_stats()).unwrap();
        assert_eq!(stats["repeatTilesBaked"], 1);
        assert_eq!(stats["repeatingReceivers"], 2);
    }

    /// A one-meter box, its faces split so each keeps its own flat normal.
    fn cube(id: &str) -> Receiver {
        let (mut positions, mut normals, mut indices) = (Vec::new(), Vec::new(), Vec::new());
        for axis in 0..3 {
            for side in [0., 1.] {
                let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
                let base = (positions.len() / 3) as u32;
                for (a, b) in [(0., 0.), (1., 0.), (1., 1.), (0., 1.)] {
                    let mut p = [0.; 3];
                    p[axis] = side;
                    p[u] = a;
                    p[v] = b;
                    positions.extend(p);
                    let mut n = [0.; 3];
                    n[axis] = if side > 0. { 1. } else { -1. };
                    normals.extend(n);
                }
                let quad = if side > 0. { [0, 1, 2, 0, 2, 3] } else { [0, 2, 1, 0, 3, 2] };
                indices.extend(quad.map(|i| base + i));
            }
        }
        Receiver {
            id: id.into(),
            object_id: id.into(),
            uvs: vec![0.; positions.len() / 3 * 2],
            positions,
            normals,
            indices,
            ..super::super::receiver::swatch([1., 1.])
        }
    }

    #[test]
    fn a_shared_tile_reads_its_edge_band_from_the_mesh_crease_signal() {
        use superspec_types::material::{CREASE_ATTRIBUTE, LiveArgument, NO_CREASE};
        let request = Request {
            receivers: vec![cube("box")],
            profile: Profile::Production,
            mapping: Mapping::Metric,
            texel_density: Some(32.),
            resolution: 32,
            source: r#"import { defineMaterial, edgeGlint, metricEdgeMask, vec3 } from "@superspec/material/v1";
                const band = metricEdgeMask({ width: 0.02, minAngle: 35 });
                export default defineMaterial({
                  base: { baseColor: vec3(0.5) },
                  live: [edgeGlint({ specular: 0.4, mask: band.coverage, distance: band.profileDistance })],
                });"#
                .into(),
            ..Request::default()
        };
        let assets = |key: &str| Err(format!("unrequested asset {key}"));
        let mut session = Session::with_native_generators(0, None).unwrap();
        session.set_shared_material_tiles(Some(1.));
        let output = session.build(&request, 1, &assets, &|| false).unwrap();
        assert!(output.metadata.get("surfaceRepeat").is_some());
        let instance = &output.model.instances[0];
        let material = &output.model.materials[instance.material.as_ref().unwrap()];
        let glint = material.live.iter().find(|op| op.id == "edgeGlint").unwrap();
        // The band follows the edge: full at the crease, gone a band past it. The specular
        // amount does not, and stays one value.
        let Some(LiveArgument::Curve { reach, values, .. }) = glint.arguments.get("mask") else {
            panic!("the mask is not a curve: {:?}", glint.arguments.get("mask"));
        };
        assert!(values[0] > 0.9 && values.last().unwrap().abs() < 1e-6);
        assert!(*reach >= 0.02 && *reach < 0.5, "{reach}");
        assert!(glint.arguments["mask"].valid());
        assert!(matches!(glint.arguments.get("specular"), Some(LiveArgument::Constant { .. })));
        // Every corner of the box lies on three of its edges, and each face's middle is
        // half a meter from them: interpolated, the signal is the distance to the nearest edge.
        let mesh = &output.model.meshes[&instance.mesh];
        let signal = &mesh.vertex_attributes[CREASE_ATTRIBUTE];
        assert_eq!(signal.components, 3);
        for (corner, position) in mesh.positions.iter().enumerate() {
            let row = signal.row(corner);
            let nearest = row.iter().copied().fold(f32::INFINITY, f32::min);
            assert!(nearest.abs() < 1e-5, "corner {position:?} reads {row:?}");
            // Each triangle of a face touches two of the face's edges and lies beside the
            // other two; the far corners of those read a meter, or no crease.
            assert!(row.iter().all(|d| *d < 1. + 1e-5 || *d == NO_CREASE));
        }

        // A box that sits on the ground buries its bottom edges: they give no signal.
        let mut grounded = request.clone();
        grounded.receivers[0].contacts = (0..4)
            .map(|side| {
                let corners = [[0., 0., 0.], [1., 0., 0.], [1., 1., 0.], [0., 1., 0.]];
                crate::authoring::Contact {
                    start: corners[side],
                    end: corners[(side + 1) % 4],
                }
            })
            .collect();
        let output = session.build(&grounded, 1, &assets, &|| false).unwrap();
        let instance = &output.model.instances[0];
        let mesh = &output.model.meshes[&instance.mesh];
        let signal = &mesh.vertex_attributes[CREASE_ATTRIBUTE];
        // The bottom face's edges are all buried, so its triangles carry no signal.
        let bottom: Vec<usize> = (0..mesh.positions.len() / 3)
            .filter(|t| (0..3).all(|k| mesh.positions[t * 3 + k][2].abs() < 1e-9))
            .collect();
        assert!(!bottom.is_empty());
        for t in bottom {
            for k in 0..3 {
                assert!(signal.row(t * 3 + k).iter().all(|d| *d == NO_CREASE));
            }
        }
    }

    #[test]
    fn parameters_that_only_scale_or_feed_live_operations_share_one_tile() {
        use superspec_types::material::LiveArgument;
        let built = |color: &str, parameters: serde_json::Value| {
            let request = Request {
                receivers: vec![cube("box")],
                profile: Profile::Production,
                mapping: Mapping::Metric,
                texel_density: Some(32.),
                resolution: 32,
                parameters: serde_json::from_value(parameters).unwrap(),
                source: format!(
                    r#"import {{ add, clamp, defineMaterial, edgeGlint, metricEdgeMask, mul, param, repeat, surface, vec2, vec3 }} from "@superspec/material/v1";
                    const tint = param.vec3({{ default: vec3(0.5), range: [0, 1], label: "Tint" }});
                    const metal = param.scalar({{ default: 0.5, range: [0, 1], label: "Metalness" }});
                    const glow = param.scalar({{ default: 1, range: [0, 2], label: "Edge glint" }});
                    const tile = repeat(surface, vec2(1, 1));
                    const shade = vec3(add(0.2, mul(0.6, clamp(tile.x, 0, 1))));
                    const band = metricEdgeMask({{ width: 0.02, minAngle: 35 }});
                    export default defineMaterial({{
                      base: {{ baseColor: {color}, roughness: 0.6, metalness: metal }},
                      live: [edgeGlint({{ specular: glow, mask: band.coverage, distance: band.profileDistance }})],
                    }});"#
                ),
                ..Request::default()
            };
            let assets = |key: &str| Err(format!("unrequested asset {key}"));
            let mut session = Session::with_native_generators(0, None).unwrap();
            session.set_shared_material_tiles(Some(1.));
            let output = session.build(&request, 1, &assets, &|| false).unwrap();
            let instance = &output.model.instances[0];
            output.model.materials[instance.material.as_ref().unwrap()].clone()
        };
        let close = |a: f64, b: f64| (a - b).abs() < 1e-6;
        let multiplied = "mul(tint, shade)";
        // A tint the base colour is multiplied by: one tile image, the tint on the material.
        let (warm, cool) = ([0.5, 0.4, 0.3], [0.25, 0.4, 0.6]);
        let a = built(multiplied, serde_json::json!({ "tint": warm }));
        let b = built(multiplied, serde_json::json!({ "tint": cool }));
        assert_eq!(a.texture, b.texture);
        assert_ne!(a.id, b.id);
        for (material, tint) in [(&a, warm), (&b, cool)] {
            let factor = material.base_color_factor.unwrap();
            assert!((0..3).all(|c| close(factor[c], tint[c])), "{factor:?}");
        }
        // Metalness the recipe passes through becomes the material's metalness.
        let a = built(multiplied, serde_json::json!({ "metal": 0.3 }));
        let b = built(multiplied, serde_json::json!({ "metal": 0.7 }));
        assert_eq!(a.texture, b.texture);
        assert!(close(a.metalness, 0.3) && close(b.metalness, 0.7), "{} {}", a.metalness, b.metalness);
        // A value only a live operation reads leaves the tile alone and stays the material's own.
        let specular = |material: &superspec_types::material::Material| {
            let glint = material.live.iter().find(|op| op.id == "edgeGlint").unwrap();
            match glint.arguments.get("specular") {
                Some(LiveArgument::Constant { value }) => *value,
                other => panic!("specular is {other:?}"),
            }
        };
        let a = built(multiplied, serde_json::json!({ "glow": 0.4 }));
        let b = built(multiplied, serde_json::json!({ "glow": 1.2 }));
        assert_eq!(a.texture, b.texture);
        assert!(close(specular(&a), 0.4) && close(specular(&b), 1.2));
        // A tint that is added, not multiplied, stays in the tile.
        let added = "add(mul(tint, 0.2), shade)";
        let a = built(added, serde_json::json!({ "tint": warm }));
        let b = built(added, serde_json::json!({ "tint": cool }));
        assert_ne!(a.texture, b.texture);
        assert!(a.base_color_factor.is_none() && b.base_color_factor.is_none());
    }

}
