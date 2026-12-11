use super::*;

fn source_mesh(points: Vec<V3>, indices: Vec<u32>) -> ItemMesh {
    let positions = points
        .into_iter()
        .map(|[x, y, z]| [x, -z, y].map(|v| f64::from(v as f32)))
        .collect();
    ItemMesh {
        id: "collision".into(),
        positions,
        indices,
        normals: vec![],
        uvs: vec![],
        additional_uvs: Default::default(),
        colors: vec![],
        tangents: vec![],
        vertex_attributes: Default::default(),
        roles: vec![],
        material_slot: "collision".into(),
    }
}

#[test]
fn opening_stays_usable_next_to_an_open_leaf() {
    let boxes = [
        [0., 0.2, 3., 3.1, 0., 2.],
        [0., 0.2, 5.1, 5.2, 0., 2.],
        [0., 0.2, 3.1, 5.1, 0., 0.1],
        [0., 0.2, 3.1, 5.1, 1.9, 2.],
        [-1., 0., 3.1, 3.13, 0.1, 1.9],
    ];
    let mut points = Vec::new();
    let mut indices = Vec::new();
    for [x0, x1, y0, y1, z0, z1] in boxes {
        let start = points.len() as u32;
        for x in [x0, x1] {
            for y in [y0, y1] {
                for z in [z0, z1] {
                    points.push([x, y, z]);
                }
            }
        }
        for [a, b, c, d] in [
            [0, 1, 3, 2],
            [4, 6, 7, 5],
            [0, 4, 5, 1],
            [2, 3, 7, 6],
            [0, 2, 6, 4],
            [1, 5, 7, 3],
        ] {
            indices.extend([a, b, c, a, c, d].map(|index| start + index));
        }
    }
    let mesh = source_mesh(points, indices);
    let result = window(&[&mesh], &|| false).unwrap();
    let solid = |x, y, z| {
        result.iter().any(|b| {
            b.min_x < x && x < b.max_x && b.min_y < y && y < b.max_y && b.min_z < z && z < b.max_z
        })
    };
    assert!(solid(-0.9, 1., -3.11));
    assert!(solid(0.1, 1., -5.15));
    assert!(solid(0.1, 1.95, -4.));
    assert!(!solid(0.1, 1., -4.));
    assert!(!solid(-0.9, 1., -4.));
}

#[test]
fn sloped_bearing_keeps_head_clearance_along_the_run() {
    let points = [-0.16, 0.16]
        .into_iter()
        .flat_map(|x| [[0., 2.4], [0.9, 2.7], [0.9, 3.], [0., 3.]].map(|[y, z]| [x, y, z]))
        .collect();
    let indices = vec![
        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6,
        3, 0, 4, 3, 4, 7,
    ];
    let mesh = source_mesh(points, indices);
    let result = bearing(&[&mesh], &|| false).unwrap();
    assert!(result.len() >= 30);
    for i in 0..=900 {
        let y = f64::from(i) / 1000.;
        let mut low = f64::INFINITY;
        for b in result.iter().filter(|b| (b.min_z..=b.max_z).contains(&-y)) {
            assert_eq!(b.max_y, 3.);
            low = low.min(b.min_y);
        }
        assert!(low <= 2.4 + y / 3. + 0.0001);
        assert!(low > 2.4 + y / 3. - 0.011);
    }
}
