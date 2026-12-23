use superspec_engine::Session;

#[test]
fn street_landing_has_a_recessed_lane_tactile_crossing_and_clear_posts() {
    let aml = r#"<architecture version="1" id="site" theme="standard">
      <floor id="street" use="road" points="0 0;28 0;28 8;0 8" circulation="crossing"
        gates="0 4;28 4" path-width="3" sidewalk-left="1.8" sidewalk-right="2.25"
        curb-height=".1" crossings="13 4" bollards="true"/>
      <floor id="hall" use="indoor" points="0 0;12 0;12 7;0 7" position="0 10 0"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let mesh = |id: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|m| m.visible && m.object_id == id)
            .unwrap()
    };
    let road = mesh("street/route");
    for (side, span) in [("left", 1.8), ("right", 2.25)] {
        let sidewalk = mesh(&format!("street/street/{side}-sidewalk-0"));
        assert!((sidewalk.bounds[1][2] - road.bounds[1][2] - 0.1).abs() < 0.0001);
        assert!((sidewalk.bounds[1][1] - sidewalk.bounds[0][1] - span).abs() < 0.0001);
        let ramp = mesh(&format!("street/street/crossing-0/{side}-ramp"));
        assert!((ramp.bounds[0][2] - road.bounds[1][2]).abs() < 0.0001);
        assert!((ramp.bounds[1][2] - sidewalk.bounds[1][2]).abs() < 0.0001);
        let tactile = mesh(&format!("street/street/crossing-0/{side}-tactile"));
        assert!(!scene.manifest.colliders.contains(&tactile.id));
    }
    let posts: Vec<_> = scene
        .manifest
        .meshes
        .iter()
        .filter(|m| m.object_id.starts_with("street/street/bollard-") && m.visible)
        .collect();
    assert!(!posts.is_empty());
    assert!(
        posts
            .iter()
            .all(|p| p.bounds[1][0] < 11.9 || p.bounds[0][0] > 14.1)
    );
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .filter(|m| m.object_id.starts_with("hall/"))
            .all(|m| m.object_id == "hall/ground")
    );
}

#[test]
fn oblique_walk_gate_cuts_a_clear_opening_through_the_verge_kerb() {
    let aml = r#"<architecture version="1" id="site" theme="standard">
      <floor id="yard" points="0 0;13.053 5.063;5.933 34.479;-10.848 27.97"
          density="sparse" circulation="crossing" path-width="4.4"
          gates="-5.063 13.053;7.921 26.268"
          centerline="-5.063 13.053;-2.806 13.928;-2.056 14.244;-1.326 14.605;-0.619 15.008;
              0.063 15.453;0.718 15.937;1.343 16.458;1.936 17.016;2.495 17.608;3.018 18.233;
              3.503 18.887;3.949 19.568;4.354 20.275;4.715 21.004;5.034 21.754;5.352 22.503;
              5.714 23.233;6.118 23.939;6.564 24.621;7.049 25.275;7.572 25.899;7.921 26.268;
              8.131 26.491;8.724 27.049;9.042 27.314"
          walk-gates="12.559 7.102;12.217 8.514;6.427 32.439;6.769 31.027"/>
      </architecture>"#;
    let collision = Session::default()
        .compile_collision(aml, 0, &|_| unreachable!())
        .unwrap();
    assert!(
        collision
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id.starts_with("yard/verge-")
                && m.object_id.ends_with("/kerb")
                && collision.manifest.colliders.contains(&m.id))
    );
}

#[test]
fn shared_road_gate_can_cross_a_rotated_parcel_edge() {
    // This seam and terminal are oblique to world axes. Projection of the
    // millimetre gate onto the wall can leave a floating-point orientation residual.
    let aml = r#"<architecture version="1" id="site" theme="standard">
        <floor id="angled" points="0 0;18.647 7.232;7.798 35.202;-4.322 30.501"
            program="industrial" density="sparse" circulation="crossing" path-width="4.4"
            gates="-2.979 21.023;13.584 20.285"
            centerline="-4.005 21.198;-3.601 21.144;-2.979 21.023;-2.802 20.988;-2.013 20.785;
                        -1.238 20.536;-0.479 20.242;0.261 19.903;6.557 18.481;11.328 19.41;13.584 20.285"/>
        </architecture>"#;
    Session::default()
        .compile_collision(aml, 0, &|_| unreachable!())
        .unwrap();
}

#[test]
fn adjoining_floors_share_the_asphalt_and_paint_of_one_curved_road() {
    // A radius-12 arc centered on (12, 21) crosses a vertical parcel edge at
    // x=20. The offset curbs cross the edge at different angles on the arc.
    let gate = [20., 21. - (12_f64.powi(2) - 8_f64.powi(2)).sqrt()];
    let mut curve: Vec<_> = (0..=30)
        .map(|i| {
            let a = (3. * f64::from(i)).to_radians();
            [12. + 12. * a.sin(), 21. - 12. * a.cos()]
        })
        .collect();
    let split = curve.partition_point(|p| p[0] < 20.);
    curve.insert(split, gate);
    let stations = |path: &[[f64; 2]], origin: f64| {
        path.iter()
            .map(|[x, y]| format!("{:.3} {y:.3}", x - origin))
            .collect::<Vec<_>>()
            .join("; ")
    };
    let west = stations(&curve[..split + 10], 0.);
    let east = stations(&curve[split - 9..], 20.);
    let gate_y = gate[1];
    let aml = format!(
        r#"<architecture version="1" id="site" theme="standard">
          <floor id="west" points="0 0;20 0;20 30;0 30" path-width="2" density="sparse" circulation="crossing"
                 keep-clear="0 0;20 30" gates="0 9;20 {gate_y:.3}" centerline="0 9;4 9;8 6;{west}"/>
          <floor id="east" position="20 0 0" points="0 0;12 0;12 30;0 30" path-width="2" density="sparse" circulation="crossing"
                 keep-clear="0 0;12 30" gates="0 {gate_y:.3};4 30" centerline="{east};4 30"/>
        </architecture>"#,
    );
    let session = Session::default();
    let scene = session
        .compile(&aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let vertices = |id: &str, prefix: bool| {
        scene
            .manifest
            .meshes
            .iter()
            .filter(|m| {
                m.visible
                    && (m.object_id == id
                        || (prefix && m.object_id.starts_with(id))
                        // Lines cut into the asphalt leave it in parts.
                        || m.object_id.starts_with(&format!("{id}/part-")))
            })
            .flat_map(|m| m.vertex_start..m.vertex_start + m.vertex_count)
            .map(|i| [scene.positions[i * 3], scene.positions[i * 3 + 1]])
            .collect::<Vec<_>>()
    };
    let seam = |floor: &str, target: &str| {
        let mut points: Vec<_> = vertices(&format!("{floor}/route{target}"), target.ends_with('-'))
            .into_iter()
            .filter(|[x, _]| (*x - 20.).abs() < 0.0001)
            .map(|[_, y]| y)
            .collect();
        points.sort_by(f32::total_cmp);
        points.dedup_by(|a, b| (*a - *b).abs() < 0.0001);
        points
    };
    let west_edge = seam("west", "");
    assert_eq!(west_edge, seam("east", ""));
    // The asphalt spans curb to curb; its inner seam points are where the edge
    // lines are cut into it.
    for (&y, r) in [west_edge[0], *west_edge.last().unwrap()]
        .iter()
        .zip([13_f32, 11.])
    {
        assert!((y - (21. - (r * r - 64.).sqrt())).abs() < 0.012);
    }
    for target in ["/left-line-", "/right-line-"] {
        let paint = seam("west", target);
        assert_eq!(paint.len(), 2);
        assert_eq!(paint, seam("east", target));
    }
    assert!(vertices("west/route/traffic-paint", false).is_empty());
    let interior_vertices = vertices("west/route", false)
        .into_iter()
        .filter(|&[x, y]| (5. ..=10.).contains(&x) && y < 8.)
        .count();
    assert!(
        interior_vertices > 35,
        "the shared road still has an angular interior bend"
    );
    assert!(
        vertices("east/route/traffic-paint", false)
            .iter()
            .any(|[_, y]| *y > 27.)
    );

    let invalid = aml.replace(
        &format!("centerline=\"{east};4 30"),
        &format!("centerline=\"1 {gate_y:.3};{east};4 30"),
    );
    let error = session
        .compile_collision(&invalid, 1, &|_| unreachable!())
        .unwrap_err();
    assert_eq!(error.objects, ["east"]);
    assert!(error.message.contains("shared gate"), "{error:?}");
}

#[test]
fn authored_elbow_keeps_the_gate_caps_and_cuts_two_tangent_asphalt_curbs() {
    let aml = r#"<architecture version="1" id="site" theme="standard">
        <floor id="bend" points="0 0; 30 0; 30 30; 0 30" circulation="crossing"
            path-width="4" density="sparse" gates="0 10;20 30" centerline="0 10;20 10;20 30"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let road = scene
        .manifest
        .meshes
        .iter()
        .find(|m| m.object_id == "bend/route" && m.visible)
        .unwrap();
    let vertices: Vec<_> = (road.vertex_start..road.vertex_start + road.vertex_count)
        .map(|i| [scene.positions[i * 3], scene.positions[i * 3 + 1]])
        .collect();
    for cap in [[0., 8.], [0., 12.], [18., 30.], [22., 30.]] {
        assert!(vertices.contains(&cap), "missing fixed gate cap {cap:?}");
    }
    // A 6.8-metre radius around (13.2, 16.8), measured separately on each
    // curb over the middle of the turn, away from the two tangent joins.
    let mut sides = [Vec::new(), Vec::new()];
    for [x, y] in vertices {
        let dx = x - 13.2;
        let dy = 16.8 - y;
        let angle = dy.atan2(dx).to_degrees();
        if !(20. ..=70.).contains(&angle) {
            continue;
        }
        let radius = dx.hypot(dy);
        let outer = radius > 6.8;
        let expected = if outer { 8.8 } else { 4.8 };
        // Edge lines cut into the asphalt start 2.5% of the width inside each curb.
        if (radius - expected).abs() > 0.03 {
            assert!(
                (radius - expected).abs() > 0.045,
                "wrong curb radius {radius}"
            );
            continue;
        }
        assert!(
            (radius - expected).abs() < 0.012,
            "wrong curb radius {radius}"
        );
        sides[usize::from(outer)].push(angle);
    }
    for side in &mut sides {
        side.sort_by(f32::total_cmp);
        side.dedup_by(|a, b| (*a - *b).abs() < 0.001);
        assert!(
            side.len() >= 25 && side.windows(2).all(|a| a[1] - a[0] <= 2.01),
            "visible facets at {side:?}"
        );
    }
}

#[test]
fn equipment_apron_follows_the_quarter_circle_to_its_tangent_leg() {
    // Two 9.46 m quarter circles joined by a 13 m east-west straight. The usable
    // south apron lies on the inside of the first turn, 3.2 m off the centreline.
    let mut path = vec![(62., 0.)];
    for k in 0..=21 {
        let a = std::f64::consts::FRAC_PI_2 * f64::from(k) / 21.;
        path.push((52.54 + 9.46 * a.cos(), 12.54 + 9.46 * a.sin()));
    }
    for k in 0..=21 {
        let a = std::f64::consts::FRAC_PI_2 * f64::from(k) / 21.;
        path.push((39.46 - 9.46 * a.sin(), 31.46 - 9.46 * a.cos()));
    }
    path.push((30., 44.));
    let points = path
        .iter()
        .map(|(x, y)| format!("{x:.3} {y:.3}"))
        .collect::<Vec<_>>()
        .join(";");
    let aml = format!(
        r#"<architecture version="1" id="site" theme="standard"><floor id="yard" points="0 30;8 30;8 44;74 44;74 28;88 28;88 16;74 16;74 0;8 0;8 14;0 14" circulation="crossing" path-width="6.4" seed="1" gates="62 0;30 44" centerline="{points}"/></architecture>"#
    );
    let scene = Session::default()
        .compile(&aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let points = |id: &str| {
        let mesh = scene
            .manifest
            .meshes
            .iter()
            .find(|m| m.object_id == format!("yard/loading/{id}") && m.visible)
            .unwrap();
        (mesh.vertex_start..mesh.vertex_start + mesh.vertex_count)
            .map(|i| [scene.positions[i * 3], scene.positions[i * 3 + 1]])
            .collect::<Vec<_>>()
    };
    let apron = points("apron");
    assert!(
        apron
            .iter()
            .any(|p| (p[0] - 58.8).abs() < 0.006 && p[1] < 10.),
        "concrete reaches the 62-3.2 m tangent edge"
    );
    for degrees in [20.0f32, 45., 70.] {
        let a = degrees.to_radians();
        let seek = [
            52.54 + (9.46 - 3.2) * a.cos(),
            12.54 + (9.46 - 3.2) * a.sin(),
        ];
        assert!(
            apron
                .iter()
                .any(|p| (p[0] - seek[0]).hypot(p[1] - seek[1]) < 0.31),
            "missing fitted curve at {degrees}°"
        );
    }
    assert!(
        points("safety-paint")
            .iter()
            .any(|p| p[0] > 57. && p[1] < 14.),
        "clearance hatch projects into the real bend"
    );
}

#[test]
fn skew_apron_concrete_and_sawcuts_use_the_same_metric_frontage() {
    // Longest wall is a 32 m frontage with tangent (4/5, 3/5).
    let aml = r#"<architecture version="1" id="site" theme="standard">
        <floor id="skew" points="1 2;26.6 21.2;15 34.4;-9.2 15.6"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let mesh = |name: &str| {
        scene
            .manifest
            .meshes
            .iter()
            .find(|m| m.visible && m.object_id == format!("skew/loading/{name}"))
            .unwrap()
    };
    let coords = |i: usize| {
        let x = f64::from(scene.positions[3 * i]) - 1.;
        let y = f64::from(scene.positions[3 * i + 1]) - 2.;
        [x * 0.8 + y * 0.6, -x * 0.6 + y * 0.8]
    };
    let concrete = mesh("apron");
    let repeat = scene
        .manifest
        .materials
        .iter()
        .find(|m| Some(&m.id) == concrete.material.as_ref())
        .unwrap()
        .repeat;
    for i in concrete.vertex_start..concrete.vertex_start + concrete.vertex_count {
        if scene.normals[3 * i + 2] < 0.99 {
            continue;
        }
        for (k, v) in coords(i).into_iter().enumerate() {
            assert!((f64::from(scene.uvs[2 * i + k]) - v * repeat).abs() < 1e-5);
        }
    }
    let joints = mesh("slab-joints");
    let seam_distance = |v: f64, pitch: f64| (v - (v / pitch).round() * pitch).abs();
    let mut sawcuts = Vec::new();
    for i in joints.vertex_start..joints.vertex_start + joints.vertex_count {
        let [along, depth] = coords(i);
        // Each 42 mm wide sawcut is parallel or perpendicular to the local road.
        assert!(seam_distance(along, 6.) <= 0.0211 || seam_distance(depth, 4.) <= 0.0211);
        if (depth - 2.).abs() > 1.8 && seam_distance(along, 6.) <= 0.0211 {
            sawcuts.push((along / 6.).round() as i32);
        }
    }
    sawcuts.sort_unstable();
    sawcuts.dedup();
    assert!(sawcuts.windows(3).any(|v| v == [1, 2, 3]));
}

#[test]
fn freight_shell_uses_the_placed_container_envelope_including_parent_yaw() {
    let source = r#"<architecture version="1" id="site" theme="standard">
        <floor id="quay" points="0 0;32 0;32 17;0 17" program="industrial" seed="4294967295"
            position="20 10 5" rotation="0 0 90"/>
        <floor id="small" points="0 0;14 0;14 9;0 9" position="75 10 0"/>
    </architecture>"#;
    let collision = Session::default()
        .compile_collision(source, 0, &|k| panic!("Collision used visual asset {k}"))
        .unwrap();
    let mesh = collision
        .manifest
        .meshes
        .iter()
        .find(|m| m.object_id == "quay/loading/freight-container-0/collision/shell")
        .unwrap();
    assert!(collision.manifest.colliders.contains(&mesh.id));
    assert!(!mesh.visible);
    // 20-foot ISO unit in its eight-metre bay. Its center transforms from (4,2.85)
    // to (17.15,14); the shorter container axis is world X after the quarter turn.
    let expected = [[15.931, 10.971, 5.004], [18.369, 17.029, 7.595]];
    for (actual, want) in mesh.bounds.iter().flatten().zip(expected.iter().flatten()) {
        assert!(
            (actual - want).abs() < 0.0001,
            "container bounds: {:?}",
            mesh.bounds
        );
    }
    // On a roadless yard the parking mouth and equipment tail face the interior.
    // With the parent quarter-turn, parked forks point along world +X toward the wall.
    let fork = collision
        .manifest
        .meshes
        .iter()
        .find(|m| m.object_id.ends_with("/collision/left-fork"))
        .unwrap();
    let vehicle_id = fork
        .object_id
        .replace("/collision/left-fork", "/collision/vehicle");
    let vehicle = collision
        .manifest
        .meshes
        .iter()
        .find(|m| m.object_id == vehicle_id)
        .unwrap();
    let x = |b: &[[f64; 3]; 2]| (b[0][0] + b[1][0]) * 0.5;
    assert!((x(&fork.bounds) - x(&vehicle.bounds) - 1.635).abs() < 0.001);
    // A painted parking row would take the whole little parcel and have no manoeuvring aisle.
    assert!(
        !collision
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id.starts_with("small/loading/"))
    );
    assert!(
        collision
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id.ends_with("/collision/post"))
    );
    assert!(
        collision
            .manifest
            .meshes
            .iter()
            .all(|m| !m.object_id.contains("/hatch-"))
    );
}

#[test]
fn diagonal_editor_gate_can_wrap_a_convex_corner_but_an_interior_cut_is_rejected() {
    // Editor diagonal loading yard: the center of the first 6.4m gate is just 2.761m from the corner.
    let source = r#"<architecture version="1" id="site" theme="standard">
        <floor id="quay" points="0 30;8 30;8 44;74 44;74 28;88 28;88 16;74 16;74 0;8 0;8 14;0 14"
         circulation="crossing" path-width="6.4" gates="74 2.761;40.419 44" seed="4294967295"
         centerline="74 2.761;66.8 10.8;46.335 32.781;45.899 33.278;45.495 33.801;45.123 34.347;44.785 34.915;44.482 35.502;40.419 44"/>
    </architecture>"#;
    let session = Session::default();
    let yard = session
        .compile_collision(source, 0, &|k| panic!("collision used {k}"))
        .unwrap();
    let meshes = &yard.manifest.meshes;
    // A continuous verge reaches both projecting side piers. Two rectangles on
    // the middle of the long walls would leave the entire frontages bare.
    let kerbs: Vec<_> = meshes
        .iter()
        .filter(|m| m.object_id.starts_with("quay/verge-") && m.object_id.ends_with("/kerb"))
        .collect();
    assert!(kerbs.iter().any(|m| m.bounds[0][0] < 0.01));
    assert!(kerbs.iter().any(|m| m.bounds[1][0] > 87.99));
    // Keep rest stops on the staff walk and sightlines clear along the lane.
    assert!(!meshes.iter().any(|m| m.object_id.contains("cafe-table")));
    assert!(
        meshes
            .iter()
            .filter(
                |m| m.object_id.contains("staff-walk-") && m.object_id.ends_with("/collision/seat")
            )
            .count()
            >= 3
    );
    assert!(
        meshes
            .iter()
            .any(|m| m.object_id.contains("freight-container")
                && m.object_id.ends_with("/collision/shell"))
    );
    // Surveying the same gates on a rotated grid rounds the gate and the
    // boundary independently. The far cap must still meet its oblique edge.
    let mut turned = source.to_owned();
    let (sin, cos) = 37f64.to_radians().sin_cos();
    for attr in ["points", "gates", "centerline"] {
        let key = format!("{attr}=\"");
        let start = turned.find(&key).unwrap() + key.len();
        let end = start + turned[start..].find('"').unwrap();
        let points = turned[start..end]
            .split(';')
            .map(|pair| {
                let (x, y) = pair.trim().split_once(' ').unwrap();
                let (x, y): (f64, f64) = (x.parse().unwrap(), y.parse().unwrap());
                format!(
                    "{:.3} {:.3}",
                    290. + x * cos - y * sin,
                    -137. + x * sin + y * cos
                )
            })
            .collect::<Vec<_>>()
            .join(";");
        turned.replace_range(start..end, &points);
    }
    session
        .compile_collision(&turned, 0, &|_| unreachable!())
        .unwrap();
    let invalid = r#"<architecture version="1" id="site"><floor id="quay"
        points="0 0;20 0;20 20;12 20;12 8;8 8;8 20;0 20" circulation="crossing" path-width="3"
        gates="0 14;20 14" centerline="0 14;20 14"/></architecture>"#;
    let err = session
        .compile_collision(invalid, 0, &|_| unreachable!())
        .unwrap_err();
    assert_eq!(err.code, "AML_FLOOR");
    assert_eq!(err.objects, ["quay"]);
    // With only gates specified, the planner can take the clear route below this notch.
    let around_notch = invalid.replace(" centerline=\"0 14;20 14\"", "");
    session
        .compile_collision(&around_notch, 0, &|_| unreachable!())
        .unwrap();
}

#[test]
fn adjoining_empty_parcels_share_a_metric_quay_pattern_only_along_their_frontage() {
    let aml = r#"<architecture version="1" id="site" theme="standard">
      <floor id="west" points="0 0;16 0;16 12;0 12" density="none" paving="quay-stripe" paving-origin="1 -3" paving-angle="30" keep-clear="0 0;16 1.2"/>
      <floor id="east" points="0 0;16 0;16 12;0 12" position="16 0 2" density="none" paving="quay-stripe" paving-origin="-15 -3" paving-angle="30"/>
      <floor id="rotated" points="0 0;16 0;16 12;0 12" position="50 10 0" rotation="0 0 90" scale="2 2 2" density="none" paving="quay-stripe" paving-origin="-6.5 24.5" paving-angle="-60"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let tiled: Vec<_> = scene
        .manifest
        .meshes
        .iter()
        .filter(|m| m.visible && m.material.as_deref() == Some("builtin:quay-stripe"))
        .collect();
    assert_eq!(tiled.len(), 3);
    let mut joint = Vec::new();
    for mesh in tiled {
        assert!(mesh.object_id.ends_with("/forecourt"));
        if mesh.object_id.starts_with("rotated/") {
            assert!((mesh.bounds[0][0] - (50. - 3.72 * 2.)).abs() < 0.001);
        } else {
            assert!(
                (mesh.bounds[1][1] - 3.72).abs() < 0.001,
                "forecourt must stop before the main yard"
            );
        }
        for i in mesh.vertex_start..mesh.vertex_start + mesh.vertex_count {
            if scene.normals[i * 3 + 2] < 0.99 {
                continue;
            }
            let x = scene.positions[i * 3] as f64;
            let y = scene.positions[i * 3 + 1] as f64;
            let delta = [x - 1., y + 3.];
            // 12m atlas, three identical 4m courses printed into V. Both parcels
            // share world datum (1,-3) despite independent local coordinates and Z.
            let expected = [
                (delta[0] * 3f64.sqrt() / 2. + delta[1] * 0.5) / 12.,
                (-delta[0] * 0.5 + delta[1] * 3f64.sqrt() / 2.) / 12.,
            ];
            let actual = [scene.uvs[2 * i], scene.uvs[2 * i + 1]];
            for k in 0..2 {
                assert!(
                    (expected[k] - actual[k] as f64).abs() < 1e-5,
                    "{}: {actual:?} at {x},{y}",
                    mesh.object_id
                );
            }
            if (x - 16.).abs() < 1e-5 && y.abs() < 1e-5 {
                joint.push(actual);
            }
        }
    }
    assert!(joint.len() >= 2);
    assert!(joint.windows(2).all(|uv| uv[0] == uv[1]));
}

#[test]
fn hardstand_utility_covers_follow_casting_joints_outside_road_and_keep_clear() {
    let aml = r#"<architecture version="1" id="site" theme="standard">
      <floor id="yard" points="0 0;36 0;36 13;0 13" circulation="crossing"
        density="sparse" path-width="2" gates="0 2;36 2" keep-clear="14 0;22 13"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let rims = scene
        .manifest
        .meshes
        .iter()
        .find(|mesh| mesh.visible && mesh.object_id == "yard/field/utility-cover-frames")
        .expect("the clear hardstand should contain utility covers");
    for i in rims.vertex_start..rims.vertex_start + rims.vertex_count {
        let x = scene.positions[3 * i] as f64;
        let y = scene.positions[3 * i + 1] as f64;
        let joint = (x / 6.).round() * 6.;
        assert!((x - joint).abs() <= 0.201);
        assert!(y > 3. && !(14. ..=22.).contains(&x));
    }
    assert!(
        scene
            .manifest
            .meshes
            .iter()
            .any(|mesh| { mesh.visible && mesh.object_id == "yard/field/utility-cover-lids" })
    );
}

#[test]
fn terminal_crossings_require_two_staff_landings_and_drains_follow_the_wall_grid() {
    // Only the 44 m frontages receive staff walks. One road cuts both of them;
    // the second runs between them, with no pedestrian destination at either gate.
    let aml = r#"<architecture version="1" id="site" theme="standard">
        <floor id="across" points="0 0;44 0;44 24;0 24" circulation="crossing" path-width="5.2" gates="22 0;22 24"/>
        <floor id="between" position="0 30 0" points="0 0;44 0;44 24;0 24" circulation="crossing" path-width="5.2" gates="0 12;44 12"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let vertices = |id: &str| -> Vec<[f32; 2]> {
        let mesh = scene
            .manifest
            .meshes
            .iter()
            .find(|m| m.visible && m.object_id == id)
            .unwrap();
        (mesh.vertex_start..mesh.vertex_start + mesh.vertex_count)
            .map(|i| [scene.positions[i * 3], scene.positions[i * 3 + 1]])
            .collect()
    };
    let marks = vertices("across/route/traffic-paint");
    // Broad stripes extend across the road into the aligned southern and northern
    // aisles. Unconditionally painting across the gate would put their ends at y=1..2.
    for y in [3.34, 20.66] {
        let mut xs: Vec<_> = marks
            .iter()
            .filter(|p| (p[1] - y).abs() < 0.85)
            .map(|p| p[0])
            .collect();
        xs.sort_by(f32::total_cmp);
        xs.dedup_by(|a, b| (*a - *b).abs() < 0.001);
        assert!(
            xs.len() >= 10 && xs.last().unwrap() - xs[0] > 4.6,
            "crosswalk at {y}: {xs:?}"
        );
    }
    assert!(
        vertices("between/route/traffic-paint")
            .iter()
            .all(|p| p[0] > 4.0)
    );
    let ribs = vertices("across/staff-walks/grate-bars");
    let foot = (44.0_f32 * 24.).sqrt() * 0.059 + 2.6 - 0.23;
    // On both cut walks and at both ends of the crossing, full panel joints (1.8 m)
    // and narrower transverse ribs (180 mm) must retain the same frontage datum.
    for station in [9., 34.2] {
        for edge in [station - 0.0475, station + 0.0475, station + 0.18 - 0.026] {
            for y in [foot - 0.113, foot + 0.113] {
                assert!(
                    ribs.iter()
                        .any(|p| (p[0] - edge).abs() < 0.001 && (p[1] - y).abs() < 0.001)
                );
                assert!(
                    ribs.iter().any(
                        |p| (44. - p[0] - edge).abs() < 0.001 && (24. - p[1] - y).abs() < 0.001
                    )
                );
            }
        }
    }
}

#[test]
fn a_long_shallow_freight_yard_reserves_depth_for_handling() {
    // A 2 m access lane beside an 11 m deep yard leaves room for a loading row.
    // Full-width staff terraces on both long sides would consume that row.
    let aml = r#"<architecture version="1" id="site" theme="standard">
        <floor id="pier" points="0 0;62 0;62 11;0 11" circulation="crossing"
               gates="0 2;62 2" path-width="2" seed="7"/>
    </architecture>"#;
    let scene = Session::default()
        .compile_collision(aml, 0, &|_| unreachable!())
        .unwrap();
    let meshes = &scene.manifest.meshes;
    assert!(
        meshes
            .iter()
            .any(|m| m.object_id.contains("/loading/freight-container-"))
    );
    assert!(!meshes.iter().any(|m| m.object_id.contains("/staff-walk-")));
}

#[test]
fn compact_freight_positions_require_a_clear_opening_to_the_lane() {
    // Restrict the usable shoulder to 3.1 m. A full handling row cannot fit.
    // The two 1 m reservations also prevent a single uninterrupted staging pad.
    let floor = r#"<architecture version="1" id="site" theme="standard">
        <floor id="dock" points="0 0;26 0;26 9;0 9" circulation="crossing"
               gates="0 1;26 1" path-width="2" keep-clear="0 5.1;26 9;8 2;9 5.1;17 2;18 5.1"/>
    </architecture>"#;
    let compile = |aml: &str| {
        Session::default()
            .compile_collision(aml, 0, &|_| unreachable!())
            .unwrap()
    };
    let usable = compile(floor);
    let ids: Vec<_> = usable
        .manifest
        .meshes
        .iter()
        .map(|m| m.object_id.as_str())
        .collect();
    assert!(ids.contains(&"dock/compact-loading/0/freight-container/collision/shell"));
    assert!(ids.contains(&"dock/compact-loading/1/forklift/collision/vehicle"));
    // A continuous operating exclusion separates all three pockets from the lane.
    let sealed = compile(&floor.replace("0 5.1;26 9;", "0 2;26 2.55;0 5.1;26 9;"));
    assert!(
        !sealed
            .manifest
            .meshes
            .iter()
            .any(|m| m.object_id.contains("/compact-loading/"))
    );
}

#[test]
fn staging_markings_fit_a_shallow_yard_with_an_open_approach() {
    let aml = r#"<architecture version="1" id="site" theme="standard">
      <floor id="open" points="0 0;38 0;38 11;0 11" circulation="crossing"
        gates="0 1;38 1" path-width="2" density="sparse" keep-clear="17 2;20 11"/>
      <floor id="sealed" points="0 0;38 0;38 11;0 11" position="0 15 0" circulation="crossing"
        gates="0 1;38 1" path-width="2" density="sparse" keep-clear="0 2;38 2.8"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(aml, 0, &super::catalog::catalog_asset)
        .unwrap();
    let meshes = &scene.manifest.meshes;
    let pad = meshes
        .iter()
        .find(|m| m.object_id == "open/staging/stand-0" && m.visible)
        .expect("connected hardstand should admit one staging position");
    let [lo, hi] = pad.bounds;
    assert!((hi[0] - lo[0] - 7.25).abs() < 0.001);
    assert!((hi[1] - lo[1] - 3.05).abs() < 0.001);
    assert!(lo[1] > 2. && (hi[0] <= 17. || lo[0] >= 20.));
    assert!(!scene.manifest.colliders.contains(&pad.id));
    for id in ["open/staging/head-hatching", "open/staging/stand-lines"] {
        let decal = meshes
            .iter()
            .find(|m| m.object_id == id && m.visible)
            .unwrap();
        assert!(!scene.manifest.colliders.contains(&decal.id));
        assert!(decal.bounds[0][0] >= lo[0] && decal.bounds[1][0] <= hi[0]);
        assert!(decal.bounds[0][1] >= lo[1] && decal.bounds[1][1] <= hi[1]);
    }
    assert!(
        !meshes
            .iter()
            .any(|m| m.object_id.starts_with("sealed/staging/"))
    );
}
