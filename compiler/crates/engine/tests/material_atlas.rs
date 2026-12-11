//! Receiver atlases: the two triangles of a quad share one chart, charts are sized by their faces
//! in meters at one texel density, and a half-turned triangle encodes relief like its partner.
use serde_json::json;
use superspec_engine::{
    Session,
    authoring::{Output, Receiver, Request},
};
use superspec_geometry::math::{cross, dot, length, sub};

/// A recipe whose base channels are `base`.
fn material(base: &str) -> String {
    format!(
        "import {{ add, defineMaterial, fract, mul, sin, sub, vec3, world }} from \"@superspec/material/v1\";\n\
         export default defineMaterial({{ base: {{ {base} }} }});\n"
    )
}

/// A flat grey that still varies by less than one 8-bit step, so it is baked into charts rather than
/// delivered as uniform material values.
const BAKED_GREY: &str = "baseColor: vec3(sub(0.5, mul(fract(world.x), 0.0001)))";

/// An axis-aligned box with flat-shaded outward faces, split per face as exporters write it.
fn cuboid(min: [f64; 3], max: [f64; 3]) -> Receiver {
    let corner = |x: usize, y: usize, z: usize| {
        [
            [min[0], max[0]][x],
            [min[1], max[1]][y],
            [min[2], max[2]][z],
        ]
    };
    let faces: [([[usize; 3]; 4], [f64; 3]); 6] = [
        ([[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], [0., 0., 1.]),
        ([[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]], [0., 0., -1.]),
        ([[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]], [0., -1., 0.]),
        ([[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]], [0., 1., 0.]),
        ([[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]], [-1., 0., 0.]),
        ([[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]], [1., 0., 0.]),
    ];
    let (mut positions, mut normals, mut uvs, mut indices) = (vec![], vec![], vec![], vec![]);
    for (quad, normal) in faces {
        let base = (positions.len() / 3) as u32;
        for (index, [x, y, z]) in quad.into_iter().enumerate() {
            positions.extend(corner(x, y, z));
            normals.extend(normal);
            uvs.extend([[0., 0.], [1., 0.], [1., 1.], [0., 1.]][index]);
        }
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    Receiver {
        vertex_attributes: Default::default(),
        id: "box".into(),
        object_id: "box".into(),
        positions,
        normals,
        uvs,
        indices,
        object_to_world: None,
        contacts: Vec::new(),
    }
}

fn bake(source: &str, receiver: Receiver, resolution: usize) -> Output {
    let request = Request {
        entry: "main.material.ts".into(),
        source: source.into(),
        resolution,
        receivers: vec![receiver],
        mapping: superspec_engine::authoring::Mapping::World,
        ..Request::default()
    };
    Session::default()
        .build(
            &request,
            1,
            &|name| Err(format!("no asset {name}")),
            &|| false,
        )
        .unwrap_or_else(|e| panic!("{e:?}"))
}

fn mesh(output: &Output) -> &superspec_model::instances::LocalMesh {
    output.model.meshes.values().next().expect("one baked mesh")
}

#[test]
fn color_only_repeats_bind_one_texture_and_preserve_scalar_pbr() {
    let source = r#"
import { defineMaterial, mul, repeat, surface, vec2, vec3 } from "@superspec/material/v1";
const tile = repeat(surface, vec2(1, 2));
export default defineMaterial({ base: { baseColor: vec3(tile.x), roughness: 0.35, metalness: 0.2 } });
"#;
    let receiver = cuboid([0.; 3], [2.; 3]);
    let output = bake(source, receiver.clone(), 32);
    let material = output.model.materials.values().next().unwrap();
    assert_eq!(output.model.images.len(), 1);
    assert!(material.texture.is_some());
    assert!(material.normal_texture.is_none());
    assert!(material.metallic_roughness_texture.is_none());
    assert_eq!(material.roughness, 89. / 255.);
    assert_eq!(material.metalness, 51. / 255.);

    let raised = source.replace("metalness: 0.2", "metalness: 0.2, height: mul(tile.x, 0.03)");
    let output = bake(&raised, receiver, 32);
    let material = output.model.materials.values().next().unwrap();
    assert!(material.normal_texture.is_some());
    assert!(material.metallic_roughness_texture.is_some());
}

/// Decoded RGBA texels of one of the material's maps, with the image width.
fn image(output: &Output, normal: bool) -> (usize, Vec<[u8; 4]>) {
    let material = output.model.materials.values().next().unwrap();
    let id = if normal {
        &material.normal_texture
    } else {
        &material.texture
    };
    let decoded =
        superspec_codec::image::decode(&output.model.images[id.as_ref().unwrap()].bytes).unwrap();
    (
        decoded.width,
        decoded
            .rgba
            .chunks_exact(4)
            .map(|t| [t[0], t[1], t[2], t[3]])
            .collect(),
    )
}

/// Atlas texel rectangle covered by a triangle's UVs.
fn uv_box(
    mesh: &superspec_model::instances::LocalMesh,
    triangle: usize,
    width: f64,
    height: f64,
) -> [f64; 4] {
    let corners = &mesh.indices[triangle * 3..triangle * 3 + 3];
    let xs = corners.iter().map(|i| mesh.uvs[*i as usize][0] * width);
    let ys = corners
        .iter()
        .map(|i| (1. - mesh.uvs[*i as usize][1]) * height);
    [
        xs.clone().fold(f64::INFINITY, f64::min),
        ys.clone().fold(f64::INFINITY, f64::min),
        xs.fold(f64::NEG_INFINITY, f64::max),
        ys.fold(f64::NEG_INFINITY, f64::max),
    ]
}

#[test]
fn quads_share_charts_sized_by_their_faces_at_one_density() {
    // A thin 8 x 0.22 x 3.2 m wall: its big faces get far more texels than its narrow ends.
    let output = bake(
        &material("baseColor: vec3(0.5)"),
        cuboid([0., 0., 0.], [8., 0.22, 3.2]),
        512,
    );
    let mesh = mesh(&output);
    let (width, texels) = image(&output, false);
    let height = texels.len() / width;
    let boxes: Vec<[f64; 4]> = (0..mesh.indices.len() / 3)
        .map(|triangle| uv_box(mesh, triangle, width as f64, height as f64))
        .collect();
    // Each face's two triangles cover the same rectangle.
    for face in 0..6 {
        let [a, b] = [boxes[face * 2], boxes[face * 2 + 1]];
        for k in 0..4 {
            assert!((a[k] - b[k]).abs() < 1e-9, "face {face}: {a:?} {b:?}");
        }
    }
    // Texels per meter match on the front face (8 m wide) and an end face (0.22 m wide).
    // A chart's legs may lie along either atlas axis, so compare sorted extents with sorted sides.
    let density = |face: usize, meters: [f64; 2]| {
        let [x0, y0, x1, y1] = boxes[face * 2];
        let mut spans = [x1 - x0, y1 - y0];
        spans.sort_by(f64::total_cmp);
        let mut sides = meters;
        sides.sort_by(f64::total_cmp);
        [spans[0] / sides[0], spans[1] / sides[1]]
    };
    let front = density(2, [8., 3.2]);
    let end = density(5, [0.22, 3.2]);
    for value in front.into_iter().chain(end) {
        assert!(
            (value - front[0]).abs() / front[0] < 0.2,
            "{front:?} {end:?}"
        );
    }
    // The faces fill the atlas: the front face's 8 m side spans most of it.
    let [x0, y0, x1, y1] = boxes[4];
    assert!(
        (x1 - x0).max(y1 - y0) > 0.8 * width as f64,
        "{:?}",
        boxes[4]
    );
}

#[test]
fn narrow_receiver_charts_preserve_square_texels_and_continuous_relief() {
    // An oblique strip like a curved sweep's pair of coplanar triangles. Its
    // short side is smaller than one texel, while the atlas still reserves
    // enough gutter for filtering. Test the strip with and without its partner.
    for indices in [vec![0, 1, 2, 0, 2, 3], vec![0, 1, 2]] {
        let output = bake(
            &material("baseColor: vec3(0.5), height: mul(world.x, 0.05)"),
            Receiver {
                positions: vec![0., 0., 0., 2., 0., 0., 2.001, 0.006, 0., 0.001, 0.006, 0.],
                normals: [0., 0., 1.].repeat(4),
                uvs: vec![0., 0., 2., 0., 2.001, 0.006, 0.001, 0.006],
                indices,
                ..cuboid([0.; 3], [1.; 3])
            },
            32,
        );
        let mesh = mesh(&output);
        let (width, normals) = image(&output, true);
        let height = normals.len() / width;
        let texel = |uv: [f64; 2]| [uv[0] * width as f64, (1. - uv[1]) * height as f64];
        for triangle in mesh.indices.chunks_exact(3) {
            let point = |i: usize| mesh.positions[triangle[i] as usize];
            let uv = |i: usize| texel(mesh.uvs[triangle[i] as usize]);
            let density = |i: usize, j: usize| {
                let (a, b) = (uv(i), uv(j));
                let (p, q) = (point(i), point(j));
                (a[0] - b[0]).hypot(a[1] - b[1]) / (p[0] - q[0]).hypot(p[1] - q[1])
            };
            let scales = [density(0, 1), density(1, 2), density(2, 0)];
            assert!(
                scales[0] > 5.,
                "the strip samples along its length: {scales:?}"
            );
            assert!(
                scales.iter().all(|&d| (d - scales[0]).abs() < 1e-8),
                "{scales:?}"
            );
            let center = (0..3)
                .map(uv)
                .fold([0.; 2], |[x, y], uv| [x + uv[0] / 3., y + uv[1] / 3.]);
            let [x, y] = center.map(|v| v.floor() as usize);
            let pixel = normals[y * width + x];
            assert!(
                (120..=122).contains(&pixel[0]) && (127..=128).contains(&pixel[1]),
                "{pixel:?}"
            );
        }
        if mesh.indices.len() == 6 {
            for (i, point) in mesh.positions[..3].iter().enumerate() {
                if let Some(j) = mesh.positions[3..].iter().position(|p| p == point) {
                    assert_eq!(mesh.uvs[i], mesh.uvs[j + 3]);
                }
            }
        }
    }
}

#[test]
fn chart_minimums_can_fit_positive_density_in_the_existing_rectangle() {
    let shape = [0., 0., 0., 2., 0., 0., 0.03, 0.009, 0.];
    let narrow = |count: u32| Receiver {
        id: "dense-narrow-charts".into(),
        positions: (0..count)
            .flat_map(|triangle| {
                std::array::from_fn::<_, 9, _>(|i| {
                    shape[i]
                        + if i % 3 == 0 {
                            3. * f64::from(triangle)
                        } else {
                            0.
                        }
                })
            })
            .collect(),
        normals: [0., 0., 1.].repeat(count as usize * 3),
        uvs: [0., 0., 2., 0., 0.03, 0.009].repeat(count as usize),
        indices: (0..count * 3).collect(),
        ..cuboid([0.; 3], [1.; 3])
    };
    let receiver = narrow(96);
    let output = bake(&material(BAKED_GREY), receiver.clone(), 64);
    let (width, pixels) = image(&output, false);
    let height = pixels.len() / width;
    assert_eq!((width, height), (64, 96));
    assert_texel_metric(mesh(&output), [64., 96.], &receiver.id, 1.5, 1.00001);

    // Overlarge charts still fail the per-image pixel budget before a bake allocates pixels. Without a
    // stated density the bake lowers density to fit its resolution, so the charts state one that the
    // production atlas must grow to hold: 96 charts 2 m long at 3,000 texels per metre.
    let request = Request {
        entry: "main.material.ts".into(),
        source: material(BAKED_GREY),
        resolution: 2048,
        profile: superspec_engine::authoring::Profile::Production,
        texel_density: Some(3000.),
        mapping: superspec_engine::authoring::Mapping::World,
        receivers: vec![narrow(96)],
        ..Request::default()
    };
    let error = Session::default()
        .build(&request, 1, &|key| Err(format!("no asset {key}")), &|| {
            false
        })
        .map(|_| ())
        .expect_err("oversized atlas is rejected");
    assert!(
        error
            .iter()
            .any(|finding| finding.message.contains("in one image"))
    );
}

#[test]
fn procedural_surfaces_keep_metric_uvs_across_small_normal_and_long_dimensions() {
    let finish = material("baseColor: vec3(0.5), height: mul(world.x, 0.02)");
    let mut session = Session::default();
    for (case, [run, depth, height, radius]) in [
        [0.38_f64, 0.29, 0.26, 0.085],
        [2.4, 1.8, 2.7, 0.42],
        [12.8, 7.7, 5.4, 1.3],
    ]
    .into_iter()
    .enumerate()
    {
        let thickness = (radius * 0.15).max(0.02_f64);
        let source = json!({
            "format": "studiospec-geometry", "version": 1, "id": "metric-procedural-surfaces",
            "parameters": {
                "floorPlan": {"type":"points", "default":[[0.,0.],[run,0.],[run,depth * 0.4],
                    [run * 0.6,depth * 0.4],[run * 0.6,depth],[0.,depth]]}
            },
            "slots": {"finish":{"entry":"main.material.ts"}},
            "parts":[
                {"id":"wall", "generator":{"kind":"panel", "width":run, "height":height, "thickness":thickness},
                 "placement":{"position":[1.2,-0.8,1.3], "rotation":[0,0,27]},
                 "slots":{"front":"finish", "back":"finish", "edge":"finish"}},
                {"id":"floor", "generator":{"kind":"prism", "footprint":{"points":"floorPlan"}, "height":thickness},
                 "slots":{"side":"finish", "top":"finish", "bottom":"finish"}},
                {"id":"arc", "generator":{"kind":"arc", "radius":radius, "turn":90, "segments":24,
                    "section":[[0.,0.],[thickness,0.],[thickness,height],[0.,height]]},
                 "slots":{"side":"finish", "end":"finish"}},
                {"id":"pillar", "generator":{"kind":"route", "points":[[0.,0.,0.],[0.,0.,height]],
                    "section":{"kind":"round", "radius":radius}, "segments":32},
                 "slots":{"body":"finish", "end":"finish"}},
                {"id":"lead", "generator":{"kind":"route", "points":[[0.,0.,0.],[0.,0.,height],[run,0.,height]],
                    "section":{"kind":"round", "radius":thickness}, "segments":12, "bendRadius":radius, "bendSegments":8},
                 "slots":{"body":"finish", "end":"finish"}}
            ]
        });
        let mut request = Request {
            kind: "geometry-draft".into(),
            entry: "metric.geometry.json".into(),
            source: source.to_string(),
            modules: [("main.material.ts".to_string(), finish.clone())].into(),
            resolution: 128,
            texel_density: Some(32.),
            ..Request::default()
        };
        let assets = |key: &str| Err(format!("no asset {key}"));
        let revision = 2 * case as u64 + 1;
        let source = session
            .build(&request, revision, &assets, &|| false)
            .unwrap();
        request.kind = "geometry".into();
        let bake = session
            .build(&request, revision + 1, &assets, &|| false)
            .unwrap();
        assert_eq!(source.metadata["geometryKey"], bake.metadata["geometryKey"]);
        let mut shapes = std::collections::BTreeSet::new();
        for source_instance in source.model.instances.iter().filter(|i| i.visible) {
            for shape in ["wall", "floor", "arc", "pillar", "lead"] {
                if source_instance.id.split('/').any(|id| id == shape) {
                    shapes.insert(shape);
                }
            }
            let baked = bake
                .model
                .instances
                .iter()
                .find(|i| i.id == source_instance.id)
                .unwrap();
            let render_material = &bake.model.materials[baked.material.as_ref().unwrap()];
            let texture = &bake.model.images[render_material.texture.as_ref().unwrap()];
            let image = superspec_codec::image::decode(&texture.bytes).unwrap();
            let source_area = assert_texel_metric(
                &source.model.meshes[&source_instance.mesh],
                [1., 1.],
                &source_instance.id,
                1e-5,
                1.75,
            );
            let baked_area = assert_texel_metric(
                &bake.model.meshes[&baked.mesh],
                [image.width as f64, image.height as f64],
                &baked.id,
                0.8,
                2.01,
            );
            assert!((source_area - baked_area).abs() < source_area * 1e-6);
        }
        assert_eq!(
            shapes.into_iter().collect::<Vec<_>>(),
            ["arc", "floor", "lead", "pillar", "wall"]
        );
    }
}

fn assert_texel_metric(
    mesh: &superspec_model::instances::LocalMesh,
    image_size: [f64; 2],
    id: &str,
    min_texels_per_meter: f64,
    max_stretch: f64,
) -> f64 {
    let mut area = 0.;
    for triangle in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [triangle[0], triangle[1], triangle[2]].map(|i| i as usize);
        let ab = sub(mesh.positions[b], mesh.positions[a]);
        let ac = sub(mesh.positions[c], mesh.positions[a]);
        let width = length(ab);
        let twice_area = length(cross(ab, ac));
        let height = twice_area / width;
        let offset = dot(ab, ac) / width;
        assert!(
            superspec_geometry::mesh::mapped_triangle([a, b, c].map(|i| mesh.uvs[i])),
            "{id}"
        );
        let [u, v] = std::array::from_fn(|axis| {
            (mesh.uvs[b][axis] - mesh.uvs[a][axis]) * image_size[axis] / width
        });
        let [s, t] = std::array::from_fn(|axis| {
            ((mesh.uvs[c][axis] - mesh.uvs[a][axis]) * image_size[axis] - offset * [u, v][axis])
                / height
        });
        let determinant = (u * t - v * s).abs();
        let energy = u * u + v * v + s * s + t * t;
        let stretch = (energy
            + (energy * energy - 4. * determinant * determinant)
                .max(0.)
                .sqrt())
            / (2. * determinant);
        assert!(
            stretch <= max_stretch,
            "{id} has {stretch:.4}:1 stretch, maximum {max_stretch}:1"
        );
        assert!(
            determinant.sqrt() >= min_texels_per_meter,
            "{id} has {determinant:.4} texels² per metre²"
        );
        area += twice_area * 0.5;
    }
    assert!(area > 0., "{id} has no area");
    area
}

#[test]
fn a_metric_material_repeats_every_quarter_metre_on_inclined_receivers() {
    const CHECKER: &str = r#"
import { add, defineMaterial, floor, fract, mix, mul, surface, vec3 } from "@superspec/material/v1";
const parity = fract(mul(add(floor(mul(surface.x, 4)), floor(mul(surface.y, 4))), 0.5));
export default defineMaterial({ base: { baseColor: vec3(mix(0.025, 0.9, mul(parity, 2))) } });
"#;
    let receiver = |id: &str, x: f64, width: f64, height: f64| Receiver {
        id: id.into(),
        object_id: id.into(),
        positions: [[x, 0.], [x + width, 0.], [x + width, height], [x, height]]
            .into_iter()
            .flat_map(|[u, v]| [u, -0.6 * v, 0.8 * v])
            .collect(),
        // Deliberately use a different shading normal and a non-metric UV domain.
        normals: [0., 0., 1.].repeat(4),
        uvs: vec![0., 0., 1., 0., 1., 1., 0., 1.],
        indices: vec![0, 1, 2, 0, 2, 3],
        ..cuboid([0.; 3], [1.; 3])
    };
    let mut placed = receiver("long", 2., 5., 3.);
    placed.object_to_world = Some([
        2.5, 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.5, 0., 2., 0., 0., 1.,
    ]);
    let request = Request {
        entry: "checker.material.ts".into(),
        source: CHECKER.into(),
        mapping: superspec_engine::authoring::Mapping::Metric,
        domain: [17., 23.],
        resolution: 256,
        texel_densities: [("short".into(), 64.), ("long".into(), 32.)].into(),
        receivers: vec![receiver("short", 0., 2., 2.), placed],
        ..Request::default()
    };
    let output = Session::default()
        .build(&request, 1, &|key| Err(format!("no asset {key}")), &|| {
            false
        })
        .unwrap();
    assert_eq!(output.model.instances.len(), 2);
    for instance in &output.model.instances {
        let material = &output.model.materials[instance.material.as_ref().unwrap()];
        let image = superspec_codec::image::decode(
            &output.model.images[material.texture.as_ref().unwrap()].bytes,
        )
        .unwrap();
        let mesh = &output.model.meshes[&instance.mesh];
        let x = if instance.id == "short" { 0. } else { 2. };
        for (row, v) in [(4, 1.125), (5, 1.375)] {
            for (column, u) in [(0, x + 0.125), (1, x + 0.375)] {
                let point = |i: usize| [mesh.positions[i][0], mesh.positions[i][2] / 0.8];
                let uv = mesh
                    .indices
                    .chunks_exact(3)
                    .find_map(|indices| {
                        let indices = [indices[0], indices[1], indices[2]].map(|i| i as usize);
                        let [a, b, c] = indices.map(point);
                        let cross = |a: [f64; 2], b: [f64; 2]| a[0] * b[1] - a[1] * b[0];
                        let sub = |a: [f64; 2], b: [f64; 2]| [a[0] - b[0], a[1] - b[1]];
                        let (ab, ac, ap) = (sub(b, a), sub(c, a), sub([u, v], a));
                        let det = cross(ab, ac);
                        let (s, t) = (cross(ap, ac) / det, cross(ab, ap) / det);
                        (s >= 0. && t >= 0. && s + t <= 1.).then(|| {
                            std::array::from_fn::<_, 2, _>(|axis| {
                                (1. - s - t) * mesh.uvs[indices[0]][axis]
                                    + s * mesh.uvs[indices[1]][axis]
                                    + t * mesh.uvs[indices[2]][axis]
                            })
                        })
                    })
                    .expect("physical point lies on a receiver");
                let tx = (uv[0] * image.width as f64).floor() as usize;
                let ty = ((1. - uv[1]) * image.height as f64).floor() as usize;
                let channel = image.rgba[4 * (ty * image.width + tx)];
                assert!(
                    if (row + column) % 2 == 0 {
                        channel < 80
                    } else {
                        channel > 220
                    },
                    "receiver {} at [{u}, {v}] read {channel}",
                    instance.id
                );
            }
        }
    }
}

#[test]
fn both_halves_of_a_quad_encode_the_same_relief() {
    // A planar slope rising 2 cm per meter along x has one normal everywhere on a face.
    let output = bake(
        &material("baseColor: vec3(0.5), height: mul(world.x, 0.02)"),
        cuboid([0., 0., 0.], [2., 1., 0.1]),
        256,
    );
    let mesh = mesh(&output);
    let (width, normals) = image(&output, true);
    let height = normals.len() / width;
    // Inner texels of the top face (+z): both triangles, away from the gutters.
    let [x0, y0, x1, y1] = uv_box(mesh, 0, width as f64, height as f64);
    let mut seen = Vec::new();
    for y in (y0 as usize + 3)..(y1 as usize - 3) {
        for x in (x0 as usize + 3)..(x1 as usize - 3) {
            seen.push(normals[y * width + x]);
        }
    }
    let mean =
        |channel: usize| seen.iter().map(|t| t[channel] as f64).sum::<f64>() / seen.len() as f64;
    // Dithering moves each channel by at most one step; a mirrored half would differ by far more.
    for texel in &seen {
        for channel in 0..3 {
            assert!(
                (texel[channel] as f64 - mean(channel)).abs() <= 1.01,
                "{texel:?} vs {}",
                mean(channel)
            );
        }
    }
    // The slope is visible: x or y tilts by about 0.02 * 127 ~ 2.5 steps from flat.
    let tilt = (mean(0) - 127.5).abs().max((mean(1) - 127.5).abs());
    assert!((1.5..4.0).contains(&tilt), "tilt {tilt}");
}

#[test]
fn dithering_removes_contour_plateaus_from_gentle_relief() {
    // A slow 2 mm swell across a 2 m face: without dithering, rows of identical normals form
    // plateaus a dozen texels wide whose edges read as stripes. With it, neighbors vary.
    let output = bake(
        &material("baseColor: vec3(0.5), height: mul(sin(mul(world.x, 1.5)), 0.002)"),
        cuboid([0., 0., 0.], [2., 2., 0.1]),
        256,
    );
    let mesh = mesh(&output);
    let (width, normals) = image(&output, true);
    let height = normals.len() / width;
    let [x0, y0, x1, _] = uv_box(mesh, 0, width as f64, height as f64);
    let y = y0 as usize + 6;
    let row: Vec<u8> = ((x0 as usize + 3)..(x1 as usize - 3))
        .map(|x| normals[y * width + x][0])
        .collect();
    // Rounding alone gives plateaus over a hundred texels wide (nearly every neighbor equal); a
    // half-step white-noise offset makes neighbors differ about half the time and breaks every
    // plateau up within a few dozen texels.
    let longest = row.chunk_by(|a, b| a == b).map(<[u8]>::len).max().unwrap();
    let equal = row.windows(2).filter(|w| w[0] == w[1]).count() as f64 / (row.len() - 1) as f64;
    assert!(
        longest <= 24 && equal < 0.75,
        "plateau of {longest}, {equal:.2} equal neighbors in {row:?}"
    );
}

#[test]
fn every_chart_orientation_decodes_to_the_world_relief_normal() {
    // A planar height field h = g . world. On each face the shaded normal is the face normal
    // tilted against the in-plane part of g. Unequal sides make charts of both orientations, and
    // each face's two triangles cover the unturned and half-turned cases.
    let gradient = [0.03, -0.05, 0.04];
    let output = bake(
        &material(
            "baseColor: vec3(0.5), height: add(sub(mul(world.x, 0.03), mul(world.y, 0.05)), mul(world.z, 0.04))",
        ),
        cuboid([0., 0., 0.], [2., 0.6, 1.1]),
        256,
    );
    let mesh = mesh(&output);
    let (width, normals) = image(&output, true);
    let height = normals.len() / width;
    let sub = |a: [f64; 3], b: [f64; 3]| [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let unit = |a: [f64; 3]| {
        let l = dot(a, a).sqrt();
        a.map(|v| v / l)
    };
    let cross = |a: [f64; 3], b: [f64; 3]| {
        [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0],
        ]
    };
    for triangle in 0..mesh.indices.len() / 3 {
        let ids: Vec<usize> = mesh.indices[triangle * 3..triangle * 3 + 3]
            .iter()
            .map(|i| *i as usize)
            .collect();
        let p = ids.iter().map(|i| mesh.positions[*i]).collect::<Vec<_>>();
        let uv = ids.iter().map(|i| mesh.uvs[*i]).collect::<Vec<_>>();
        let n = unit(cross(sub(p[1], p[0]), sub(p[2], p[0])));
        // The renderer's frame: world directions of increasing texture u and v.
        let (e1, e2) = (sub(p[1], p[0]), sub(p[2], p[0]));
        let (du1, dv1, du2, dv2) = (
            uv[1][0] - uv[0][0],
            uv[1][1] - uv[0][1],
            uv[2][0] - uv[0][0],
            uv[2][1] - uv[0][1],
        );
        let r = 1. / (du1 * dv2 - du2 * dv1);
        let tangent = unit(std::array::from_fn(|i| (e1[i] * dv2 - e2[i] * dv1) * r));
        let bitangent = unit(std::array::from_fn(|i| (e2[i] * du1 - e1[i] * du2) * r));
        // A texel near the triangle's centroid, pulled toward its corner to stay inside.
        let centroid = [
            (uv[0][0] * 2. + uv[1][0] + uv[2][0]) / 4.,
            (uv[0][1] * 2. + uv[1][1] + uv[2][1]) / 4.,
        ];
        let x = (centroid[0] * width as f64) as usize;
        let y = ((1. - centroid[1]) * height as f64) as usize;
        let texel = normals[y * width + x];
        let local: [f64; 3] = std::array::from_fn(|i| texel[i] as f64 / 255. * 2. - 1.);
        let decoded = unit(std::array::from_fn(|i| {
            tangent[i] * local[0] + bitangent[i] * local[1] + n[i] * local[2]
        }));
        let along = dot(gradient, n);
        let in_plane: [f64; 3] = std::array::from_fn(|i| gradient[i] - n[i] * along);
        let expected = unit(sub(n, in_plane));
        let degrees = dot(decoded, expected).clamp(-1., 1.).acos().to_degrees();
        assert!(
            degrees < 1.5,
            "triangle {triangle}: {decoded:?} vs {expected:?} ({degrees:.2} deg)"
        );
    }
}

/// Flat quads in the XY plane facing +Z, each given by its low corner and size in meters.
fn quads(list: &[([f64; 2], [f64; 2])]) -> Receiver {
    let (mut positions, mut normals, mut uvs, mut indices) = (vec![], vec![], vec![], vec![]);
    for ([x, y], [w, h]) in list {
        let base = (positions.len() / 3) as u32;
        for [dx, dy] in [[0., 0.], [1., 0.], [1., 1.], [0., 1.]] {
            positions.extend([x + dx * w, y + dy * h, 0.]);
            normals.extend([0., 0., 1.]);
            uvs.extend([dx, dy]);
        }
        indices.extend([base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    Receiver {
        vertex_attributes: Default::default(),
        id: "quads".into(),
        object_id: "quads".into(),
        positions,
        normals,
        uvs,
        indices,
        object_to_world: None,
        contacts: Vec::new(),
    }
}

fn bake_at(receiver: Receiver, source: &str, density: Option<f64>) -> Result<Output, String> {
    let request = Request {
        entry: "main.material.ts".into(),
        source: source.into(),
        resolution: 512,
        receivers: vec![receiver],
        mapping: superspec_engine::authoring::Mapping::World,
        texel_density: density,
        ..Request::default()
    };
    Session::default()
        .build(
            &request,
            1,
            &|name| Err(format!("no asset {name}")),
            &|| false,
        )
        .map_err(|errors| format!("{errors:?}"))
}

#[test]
fn a_texel_density_gives_small_receivers_small_textures() {
    let plain = &material(BAKED_GREY);
    let atlas = |output: &Output| {
        let atlas = &output.metadata["atlases"][0];
        (
            atlas["width"].as_f64().unwrap(),
            atlas["height"].as_f64().unwrap(),
            atlas["texelsPerMeter"].as_f64().unwrap(),
        )
    };
    // A 20 x 10 x 10 cm block at 100 texels per meter: four 24 x 14 charts and two 14 x 14
    // charts (2-texel gutters included) first fit a 64-texel square, in three shelves.
    let block = || cuboid([0., 0., 0.], [0.2, 0.1, 0.1]);
    let sized = bake_at(block(), plain, Some(100.)).unwrap();
    assert_eq!(atlas(&sized), (64., 42., 100.));
    assert_eq!(image(&sized, false).0, 64);
    // Without a density the same block fills the requested resolution.
    let filled = bake_at(block(), plain, None).unwrap();
    assert_eq!(atlas(&filled).0, 512.);
    assert!(atlas(&filled).2 > 1000., "{:?}", atlas(&filled));
    // A wall that cannot reach the density keeps the resolution, exactly as without one.
    let wall = || cuboid([0., 0., 0.], [8., 0.22, 3.2]);
    let capped = bake_at(wall(), plain, Some(1000.)).unwrap();
    assert_eq!(
        atlas(&capped),
        atlas(&bake_at(wall(), plain, None).unwrap())
    );
    assert_eq!(
        image(&capped, false),
        image(&bake_at(wall(), plain, None).unwrap(), false)
    );
    assert!(atlas(&capped).2 < 100.);
    assert!(
        bake_at(block(), plain, Some(0.))
            .err()
            .expect("the density is rejected")
            .contains("Texel density")
    );
}

#[test]
fn charts_below_the_density_repeat_their_samples() {
    // A 1 m quad sets the receiver's density near 500 texels per meter; the 1 mm quads beside
    // it are far smaller than a texel, so each is padded to the minimum chart and sampled once.
    let mut list = vec![([0., 0.], [1., 1.])];
    list.extend((0..6).map(|i| ([1.2 + f64::from(i) * 0.0137, 0.], [0.001, 0.001])));
    // Color changes several times across each small quad, so finer sampling would show.
    let output = bake_at(
        quads(&list),
        &material("baseColor: vec3(fract(mul(world.x, 3100.0)), fract(mul(world.y, 2900.0)), 0.5)"),
        None,
    )
    .unwrap();
    let mesh = mesh(&output);
    let (width, texels) = image(&output, false);
    let height = texels.len() / width;
    let mut colors = std::collections::BTreeSet::new();
    for quad in 1..list.len() {
        let [x0, y0, x1, y1] = uv_box(mesh, quad * 2, width as f64, height as f64);
        // The whole padded chart, gutters included, holds one color.
        let (x0, y0, x1, y1) = (
            x0 as usize - 2,
            y0 as usize - 2,
            x1 as usize + 2,
            y1 as usize + 2,
        );
        assert_eq!((x1 - x0, y1 - y0), (8, 8));
        let first = texels[y0 * width + x0];
        for y in y0..y1 {
            for x in x0..x1 {
                assert_eq!(texels[y * width + x], first, "quad {quad} at {x},{y}");
            }
        }
        colors.insert(first);
    }
    assert!(colors.len() > 1, "each small quad has its own sample");
    // The large quad still varies texel by texel.
    let [x0, y0, ..] = uv_box(mesh, 0, width as f64, height as f64);
    let at = |dx: usize| texels[(y0 as usize + 3) * width + x0 as usize + dx];
    assert_ne!(at(3), at(4));
}
