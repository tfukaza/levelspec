#[path = "support/catalog_asset.rs"]
mod catalog;
use catalog::catalog_asset;
use superspec_engine::Session;
#[path = "support/industrial_entry.rs"]
mod entry;
use entry::{door, partition_glb};

#[test]
fn studio_item_placement_moves_the_entry_and_releases_it_on_a_warm_edit() {
    use std::sync::Arc;
    use superspec_engine::authoring::Project;
    let aml = r#"<architecture version="1" id="street" theme="modern-industrial">
        <building id="office" width="6.5" depth="3" floors="1" height="2.32" subtheme="office-glass" front-edge="0"/>
    </architecture>"#;
    let item = r#"{"format":"studiospec-geometry","version":1,"id":"panels","parts": [{"id":"model","generator": {"kind":"glb","asset":"panels.glb"}}],"collision":"none"}"#;
    let mut project: Project = serde_json::from_value(serde_json::json!({
        "schemaVersion":1, "kind":"world", "entry":"scene.aml", "resolution":32,
        "modules":{"scene.aml":aml,"panels.geometry.json":item},
        "world":{"items": [{"id":"screen","entry":"panels.geometry.json",
            "transform":[[0,1,0],[-1.5,0,0],[0,0,1],[-6,-2.5,0]]}]}
    }))
    .unwrap();
    let bytes: Arc<[u8]> = partition_glb().into();
    let assets = |name: &str| {
        if name == "panels.glb" {
            Ok(bytes.clone())
        } else {
            catalog::catalog_asset(name).map(Into::into)
        }
    };
    let mut session = Session::default();
    let mut build = |project: &Project| {
        session
            .build_project(project, 0, &assets, &|| false)
            .unwrap()
            .scene(0)
            .unwrap()
    };
    let blocked = build(&project);
    let jambs = door(&blocked).unwrap();
    assert!(
        jambs
            .iter()
            .all(|p| p[0] > 3. && p[0] < 6. && p[1].abs() < 0.5),
        "{jambs:?}"
    );
    assert!(
        blocked
            .manifest
            .meshes
            .iter()
            .any(|m| m.visible && m.object_id == "item/screen")
    );
    // Keep the source, revision and cached item geometry, but lift this placement over headroom.
    project.world.as_mut().unwrap().items[0].transform[3][2] += 5.;
    let clear = build(&project);
    let plain = Session::default()
        .compile_collision(aml, 0, &|_| panic!())
        .unwrap();
    assert_eq!(door(&clear), door(&plain));
    assert_eq!(blocked.manifest.colliders, clear.manifest.colliders);
    assert!(
        blocked
            .manifest
            .colliders
            .iter()
            .all(|id| !id.starts_with("item/"))
    );
}

/// Coordinate of a triangle hit along the third of the requested axes.
fn triangle_hit(
    scene: &superspec_model::Scene,
    vertex_start: usize,
    indices: &[u32],
    axes: [usize; 3],
    point: [f64; 2],
) -> Option<f64> {
    let vertices = [indices[0], indices[1], indices[2]].map(|index| {
        let start = 3 * (vertex_start + index as usize);
        axes.map(|axis| f64::from(scene.positions[start + axis]))
    });
    let weights = superspec_geometry::grading::barycentric([point[0], point[1], 0.], vertices)?;
    Some((0..3).map(|i| vertices[i][2] * weights[i]).sum())
}

fn outer_collision(
    scene: &superspec_model::Scene,
    axes: [usize; 3],
    point: [f64; 2],
) -> Option<f64> {
    let mut highest: Option<f64> = None;
    for id in &scene.manifest.colliders {
        let mesh = scene.manifest.meshes.iter().find(|m| &m.id == id).unwrap();
        for triangle in
            scene.indices[mesh.index_start..mesh.index_start + mesh.index_count].chunks_exact(3)
        {
            if let Some(height) = triangle_hit(scene, mesh.vertex_start, triangle, axes, point) {
                highest = Some(highest.map_or(height, |z| z.max(height)));
            }
        }
    }
    highest
}

#[test]
fn office_delivery_roles_retain_the_envelope_and_circulation() {
    let source = r#"<architecture version="1" id="street" theme="modern-industrial">
        <building id="study" width="36" depth="14" height="8.4" floors="2"
                  subtheme="office-glass"/>
        </architecture>"#;
    let scene = Session::default()
        .compile_collision(source, 0, &|_| panic!("collision loaded a finish"))
        .unwrap();
    let objects = &scene.manifest.architecture.as_ref().unwrap().objects;
    for (family, role) in [
        ("/interior/planter/", Some("interior-decoration")),
        ("/meeting-table", Some("interior-furniture")),
        ("/interior/0/0/light-", Some("interior-fixture")),
        ("/interior/stair/", None),
        ("/body", None),
    ] {
        let mut members = objects.iter().filter(|o| o.id.contains(family)).peekable();
        assert!(members.peek().is_some(), "missing {family}");
        for object in members {
            assert!(object.assemblies.iter().any(|assembly| assembly == "study"));
            let attributes = serde_json::to_value(&object.attributes).unwrap();
            assert_eq!(attributes["building-role"].as_str(), role, "{}", object.id);
        }
    }
    let assembly = objects.iter().find(|object| object.id == "study").unwrap();
    let attributes = serde_json::to_value(&assembly.attributes).unwrap();
    assert_eq!(attributes["building-role"], "building");
}

#[test]
fn backdrop_collision_is_independent_of_its_facade_and_gameplay_proxy() {
    let source = r#"<architecture version="1" id="street" theme="modern-industrial">
        <box id="barrier" width="2" depth="2" height="1" visible="false"/>
        <building id="offices" width="54" depth="20" height="28" floors="7" massing="stepped"
                  subtheme="office-glass" collidable="false"/>
        </architecture>"#;
    let scene = Session::default()
        .compile_collision(source, 0, &|_| panic!("collision loaded a finish"))
        .unwrap();
    assert_eq!(outer_collision(&scene, [0, 1, 2], [0.7, 1.3]), Some(1.0));
    assert_eq!(outer_collision(&scene, [0, 1, 2], [22., 8.]), None);
}

#[test]
fn stepped_and_split_offices_have_physical_outdoor_space() {
    let session = Session::default();
    for seed in [3, 18] {
        for (form, width, depth) in [("stepped", 54, 20), ("split", 62, 32)] {
            let source = format!(
                r#"<architecture version="1" id="test" theme="modern-industrial" validation="premap">
                <building id="office" subtheme="office-glass" position="11 -9 1" rotation="0 0 90"
                          width="{width}" depth="{depth}" floors="7" height="28" seed="{seed}" massing="{form}"/>
                </architecture>"#
            );
            let scene = session
                .compile_collision(&source, 0, &|_| panic!("collision loaded a finish"))
                .unwrap();
            let roof = |x: f64, y: f64| {
                outer_collision(&scene, [0, 1, 2], [11. - y, x - 9.]).map(|z| z - 1.)
            };
            // Approach from the street at eye level. A continuous run of recessed hits
            // marks usable space before the lobby doors, with solid frontage beside it.
            let entry = (1..width)
                .map(|station| {
                    11. - outer_collision(&scene, [1, 2, 0], [f64::from(station) + 0.23 - 9., 2.65])
                        .unwrap()
                })
                .collect::<Vec<_>>();
            assert!(
                entry
                    .windows(4)
                    .any(|run| run.iter().all(|depth| (1.0..3.0).contains(depth)))
            );
            assert!(entry.iter().any(|depth| depth.abs() < 0.01));
            if form == "stepped" {
                let terrace = roof(26.33, 1.19).unwrap();
                assert!((16.0..24.0).contains(&terrace), "front roof at {terrace}");
                assert!((roof(26.33, 16.89).unwrap() - 28.).abs() < 0.01);
            } else {
                // Scan across the frontage. The lower podium should appear between two
                // occupied bars, and their roof heights should differ by one storey.
                let cross_section: Vec<_> = (1..width)
                    .map(|x| roof(f64::from(x) + 0.31, 15.27).unwrap())
                    .collect();
                let gap = cross_section
                    .iter()
                    .position(|z| (6.0..12.0).contains(z))
                    .expect("shared podium");
                let end = gap
                    + cross_section[gap..]
                        .iter()
                        .take_while(|z| (6.0..12.0).contains(*z))
                        .count();
                assert!(gap >= 6 && end - gap >= 3 && cross_section.len() - end >= 6);
                let left = cross_section[..gap].iter().copied().fold(0., f64::max);
                let right = cross_section[end..].iter().copied().fold(0., f64::max);
                assert!(
                    (left.max(right) - 28.).abs() < 0.01
                        && (2.5..5.).contains(&(left - right).abs())
                );
            }
            assert_eq!(roof(-1., 10.), None);
        }
    }
}

#[test]
fn mid_rise_collision_preserves_authored_voids() {
    let source = r#"<architecture version="1" id="test" theme="modern-industrial" validation="premap">
        <building id="court" footprint="0 0; 0 30; 20 30; 20 22; 56 22; 56 0" front-edge="5" floors="7" height="28" massing="split">
            <hole points="6 9; 6 16; 13 16; 13 9"/>
        </building></architecture>"#;
    let scene = Session::default()
        .compile_collision(source, 0, &|_| panic!("collision loaded a finish"))
        .unwrap();
    for point in [[9.1, 12.2], [38.7, 26.2]] {
        assert_eq!(outer_collision(&scene, [0, 1, 2], point), None);
    }
    assert!(outer_collision(&scene, [0, 1, 2], [4.2, 18.4]).unwrap() > 0.);
}

// Portable packets also contain the independently selectable distant meshes.
// Include the near member once when probing the geometry from the sidewalk.
fn near_meshes(scene: &superspec_model::Scene) -> impl Iterator<Item = &superspec_model::Mesh> {
    let distant: std::collections::BTreeSet<_> = scene
        .manifest
        .geometry_lods
        .iter()
        .flat_map(|g| g.levels.iter().skip(1))
        .flat_map(|l| &l.meshes)
        .chain(scene.manifest.assembly_lods.iter().flat_map(|g| &g.levels).flat_map(|l| &l.meshes))
        .collect();
    scene
        .manifest
        .meshes
        .iter()
        .filter(move |m| m.visible && !distant.contains(&m.id))
}

/// Nearest visible glazing and opaque surface along a line, measured in the requested
/// direction. Project actual triangles so a bounding box cannot close a courtyard or lobby.
fn sightlines(
    scene: &superspec_model::Scene,
    start: f64,
) -> impl Fn([usize; 3], [f64; 2], f64) -> [f64; 2] + '_ {
    use superspec_types::material::AlphaMode;
    let glazing: std::collections::BTreeSet<_> = scene
        .manifest
        .materials
        .iter()
        .filter(|m| {
            if m.effective_alpha_mode() != AlphaMode::Blend {
                return false;
            }
            let opacity = m.opacity.unwrap_or(1.);
            let clear = |alpha: u8| (0.01..0.7).contains(&(opacity * f64::from(alpha) / 255.));
            let Some(texture) = &m.texture else {
                return clear(255);
            };
            // Baked MaterialSpec glass stores its coverage in the base color atlas.
            let asset = scene
                .manifest
                .assets
                .iter()
                .find(|a| &a.id == texture)
                .unwrap();
            let image = superspec_codec::image::decode(
                &scene.asset_bytes[asset.byte_start..asset.byte_start + asset.byte_length],
            )
            .unwrap();
            image.rgba.chunks_exact(4).any(|pixel| clear(pixel[3]))
        })
        .map(|m| m.id.as_str())
        .collect();
    let meshes: Vec<_> = near_meshes(scene).collect();
    move |axes: [usize; 3], point: [f64; 2], sign: f64| {
        let mut nearest = [f64::INFINITY; 2];
        let [u, v, _] = axes;
        for mesh in &meshes {
            if !(mesh.bounds[0][u]..=mesh.bounds[1][u]).contains(&point[0])
                || !(mesh.bounds[0][v]..=mesh.bounds[1][v]).contains(&point[1])
            {
                continue;
            }
            let glass = mesh
                .material
                .as_deref()
                .is_some_and(|id| glazing.contains(id));
            for tri in
                scene.indices[mesh.index_start..mesh.index_start + mesh.index_count].chunks_exact(3)
            {
                if let Some(hit) = triangle_hit(scene, mesh.vertex_start, tri, axes, point) {
                    let distance = hit * sign;
                    let slot = if glass { 0 } else { 1 };
                    if distance >= start {
                        nearest[slot] = nearest[slot].min(distance);
                    }
                }
            }
        }
        nearest
    }
}

#[test]
fn curtain_wall_fins_cross_transoms_and_fascias_cover_floor_edges() {
    let source = r#"<architecture version="1" id="test" theme="modern-industrial">
        <building id="office" width="54" depth="20" height="27.6" floors="7"
                  subtheme="office-glass" massing="stepped" seed="12"/>
        </architecture>"#;
    let scene = Session::default()
        .compile(source, 0, &catalog_asset)
        .unwrap();
    let hit = sightlines(&scene, f64::NEG_INFINITY);
    // From the sidewalk look at the fourth floor of a full-height fin, then at
    // the adjacent face of the slab. Calculate the elevation from the actual slab.
    let slab = scene
        .manifest
        .meshes
        .iter()
        .find(|m| m.object_id == "office/mass/base/floor/4" && m.visible)
        .unwrap();
    let fin = near_meshes(&scene)
        .find(|m| m.id.contains("mass/base/facade/0/0/fin-8/run-0/") && m.id.ends_with("/front"))
        .unwrap();
    let x = (fin.bounds[0][0] + fin.bounds[1][0]) * 0.5;
    let top = slab.bounds[1][2];
    let face_y = hit([0, 2, 1], [x, top - 0.08], 1.)[1];
    assert!(face_y < -0.07);
    // Include the podium glazing field boundary as well as a typical slab.
    for floor in [2, 4] {
        let id = format!("office/mass/base/floor/{floor}");
        let z = near_meshes(&scene)
            .find(|m| m.object_id == id)
            .unwrap()
            .bounds[1][2];
        for dz in [-0.025, -0.004, 0.004, 0.025] {
            let [glass, solid] = hit([0, 2, 1], [x, z + dz], 1.);
            assert!(
                solid < glass && (solid - face_y).abs() < 0.001,
                "interrupted oxide face at floor {floor} + {dz}: face {face_y}, solid {solid}"
            );
        }
    }
    let edge_y = hit([0, 2, 1], [x + 0.85, top - 0.08], 1.)[1];
    for z in [slab.bounds[0][2] + 0.004, slab.bounds[0][2] - 0.004] {
        let surface = hit([0, 2, 1], [x + 0.85, z], 1.)[1];
        assert!(
            edge_y < slab.bounds[0][1] - 0.005 && (surface - edge_y).abs() < 0.001,
            "floor edge is exposed at {z}: opaque surface {surface}, fascia {edge_y}"
        );
    }
}

#[test]
fn office_glass_is_transparent_to_real_depth_and_metal_front_frames_one_recess() {
    let source = r##"<architecture version="1" id="offices" theme="modern-industrial">
        <material id="stone" color="#c9c4aa"/>
        <assembly id="block"><group id="business" subtheme="office-glass">
           <building id="pavilion" width="44" depth="16" floors="2" material="stone"/>
           <building id="headquarters" position="60 40 0" width="36" depth="14" floors="2" height="9.6" subtheme="office-metal"/>
        </group></assembly>
    </architecture>"##;
    let scene = Session::default()
        .compile(source, 0, &catalog_asset)
        .unwrap();
    let sightline = sightlines(&scene, f64::NEG_INFINITY);
    // Each furnishing is independently visible through the glazing in its bay.
    for suffix in ["/meeting-table", "/worktable"] {
        let table = scene.manifest.assembly_lods.iter()
            .find(|group| {
                group.covered_source_ids.len() == 1 && group.covered_source_ids[0].ends_with(suffix)
            })
            .expect("a table and its seats switch as a set");
        assert_eq!(table.levels.len(), 1);
        assert_eq!(table.levels[0].distance, Some(38.));
        assert!(!table.levels[0].meshes.is_empty());
    }
    let course = scene.manifest.assembly_lods.iter()
        .find(|g| g.id == "headquarters/facade/0/0/field/panel-0/visual-lod")
        .expect("continuous front panel course");
    let distant = &course.levels[0];
    assert_eq!(distant.distance, Some(90.));
    assert!(course.covered_source_ids.iter().all(|id| id.starts_with("headquarters/facade/0/0/field/panel-0-")));
    let near = near_meshes(&scene).filter(|m| course.covered_source_ids.contains(&m.object_id));
    let far = scene.manifest.meshes.iter().filter(|m| distant.meshes.contains(&m.id));
    let costs = |meshes: Vec<&superspec_model::Mesh>| {
        (meshes.len(), meshes.iter().map(|m| m.vertex_count).sum::<usize>())
    };
    let (near_draws, near_vertices) = costs(near.collect());
    let (far_draws, far_vertices) = costs(far.collect());
    assert!(far_draws > 0 && far_draws < near_draws && far_vertices < near_vertices);
    assert!(distant.meshes.iter().all(|id| !scene.manifest.colliders.contains(id)));
    // Probe two neighbouring cladding cassettes on the street front. A painted line
    // cannot leave space to the backing or supply sloped metal normals to the light.
    let mut edges: Vec<_> = near_meshes(&scene)
        .filter(|mesh| {
            mesh.id.contains("headquarters/facade/0/0/field/panel-0-")
                && mesh.id.contains("/folded-face/edge")
        })
        .collect();
    edges.sort_by(|a, b| a.bounds[0][0].total_cmp(&b.bounds[0][0]));
    assert!(edges.len() >= 2, "expected adjacent folded panels");
    let gap = edges[1].bounds[0][0] - edges[0].bounds[1][0];
    assert!(
        (0.035..0.055).contains(&gap),
        "major metal joint width {gap} m"
    );
    let station = edges[0].bounds[1][0] + gap * 0.5;
    let z = (edges[0].bounds[0][2] + edges[0].bounds[1][2]) * 0.5;
    let backing = sightline([0, 2, 1], [station, z], 1.)[1];
    let face = sightline([0, 2, 1], [station - 0.14, z], 1.)[1];
    assert!(
        backing.is_finite() && backing > face + 0.025,
        "joint liner and face at {backing}, {face}"
    );
    // The 9.6 m headquarters has an intermediate floor at 4.8 m. The joint
    // must still expose the same graphite liner in front of that slab's edge.
    let at_slab = sightline([0, 2, 1], [station, 4.8 - 0.08], 1.)[1];
    assert!(
        (at_slab - backing).abs() < 0.001,
        "slab interrupts the metal joint at {at_slab}, liner at {backing}"
    );
    let edge = edges[0];
    let normals =
        &scene.normals[3 * edge.vertex_start..3 * (edge.vertex_start + edge.vertex_count)];
    assert!(
        normals
            .chunks_exact(3)
            .any(|n| n[0].abs() > 0.18 && n[1].abs() > 0.18),
        "metal edge has no vertical bevel to catch oblique sun"
    );
    let trim = scene
        .manifest
        .materials
        .iter()
        .find(|m| Some(&m.id) == edge.material.as_ref())
        .unwrap();
    assert!(
        trim.emissive.is_none()
            || trim.emissive_strength == Some(0.)
            || trim.emissive.as_deref() == Some("#000000")
    );
    assert!(
        scene.manifest.meshes.iter().any(|m| m.visible
            && m.material.as_deref() == Some("stone")
            && m.object_id.starts_with("pavilion/")
            && m.object_id != "pavilion/body"),
        "the explicit finish only reached the hidden collision hull"
    );
    // A first opaque hit directly behind the glass would reproduce the old applied-window appearance.
    // A sightline through the glazing on both sides can reach daylight.
    let reads_inside = |[glass, solid]: [f64; 2]| glass.is_finite() && solid > glass + 0.65;
    for z in [1.62, 5.48] {
        let clear = (0..40)
            .filter(|i| {
                let x = (*i as f64 + 0.37) * 1.1;
                reads_inside(sightline([0, 2, 1], [x, z], 1.))
            })
            .count();
        assert!(
            clear >= 32,
            "only {clear}/40 pavilion sightlines have clear glass at {z}m"
        );
    }
    // The pavilion must also contain real occupied depth on both floors. A glass
    // box with all of its opaque surfaces on the perimeter would fail this check.
    for z in [1.02, 4.62] {
        let furnished = (0..48)
            .filter(|i| {
                let x = (*i as f64 + 0.31) * 44. / 48.;
                let hit = sightline([0, 2, 1], [x, z], 1.);
                reads_inside(hit) && hit[1] < 14.
            })
            .count();
        assert!(furnished >= 4, "{furnished}/48 interior hits at {z}m");
    }
    // The right corner return must also have actual clear panes.
    let side_hits = (0..8)
        .filter(|i| {
            let y = (*i as f64 + 0.43) * 0.5;
            reads_inside(sightline([1, 2, 0], [y, 1.62], -1.))
        })
        .count();
    assert!(
        side_hits >= 3,
        "no legible glazed corner return ({side_hits}/8)"
    );
    // A single tall opening should read on both floors, with a broad closed wall beside it.
    for z in [1.71, 5.73] {
        let mut recessed = Vec::new();
        let mut solid = 0;
        for i in 0..40 {
            let x = 60. + (i as f64 + 0.37) * 0.9;
            let hit = sightline([0, 2, 1], [x, z], 1.).map(|y| y - 40.);
            if hit[0] > 0.35 && reads_inside(hit) {
                recessed.push(i);
            } else if hit[1].abs() < 0.25 {
                solid += 1;
            }
        }
        assert!((8..=25).contains(&recessed.len()), "{recessed:?} at {z}m");
        assert!(
            solid >= 14,
            "only {solid}/40 solid metal-front sightlines at {z}m"
        );
        assert!(
            recessed.last().unwrap() - recessed.first().unwrap() < recessed.len() + 4,
            "front glazing is scattered at {z}m: {recessed:?}"
        );
    }
}

#[test]
fn office_slabs_and_interior_respect_a_reversed_lot_with_a_courtyard_near_the_front() {
    // Clockwise outer and counterclockwise hole. The selected front runs across y=0.
    let source = r#"<architecture version="1" id="campus" theme="modern-industrial">
      <building id="lab" footprint="0 0; 0 14; 8 14; 8 8; 20 8; 20 0" front-edge="5"
                floors="3" seed="11" subtheme="office-glass">
        <hole points="10 1; 17 1; 17 5; 10 5"/>
      </building></architecture>"#;
    let session = Session::default();
    for style in ["office-glass", "office-metal"] {
        let scene = session
            .compile(&source.replace("office-glass", style), 0, &catalog_asset)
            .unwrap();
        let sightline = sightlines(&scene, f64::NEG_INFINITY);
        // Vertical probes through the open courtyard and L-shaped notch must miss
        // *all* floors, the roof, and furniture. Small clearance allows for jamb depth.
        for y in [1.4, 2.9, 4.6, 9.2, 12.8] {
            for x in [10.5, 12., 14.6, 16.5] {
                let hit = sightline([0, 1, 2], [x, y], -1.);
                assert!(
                    hit.iter().all(|v| v.is_infinite()),
                    "{style} enters a void at {x},{y}: {hit:?}"
                );
            }
        }
        // A roof remains over the wings on either side.
        for point in [[3.53, 11.6], [18.52, 6.53]] {
            let [_, roof] = sightline([0, 1, 2], point, -1.);
            assert!(
                (roof + 10.8).abs() < 0.25,
                "missing roof on {style} at {point:?}: {roof}"
            );
        }
    }
}

#[test]
fn ribbon_wings_alternate_bands_and_the_production_roof_admits_daylight() {
    let source = r#"<architecture version="1" id="blocks" theme="modern-industrial">
      <building id="studio" subtheme="office-ribbon" width="23" depth="9" floors="3"/>
      <building id="shop" subtheme="production-hall" width="23" depth="9" height="6.8" position="35 20 0"/>
    </architecture>"#;
    let scene = Session::default()
        .compile(source, 0, &catalog_asset)
        .unwrap();
    let sightline = sightlines(&scene, f64::NEG_INFINITY);
    for floor in 0..3 {
        let z = 3.6 * f64::from(floor);
        let mut stripes = 0;
        for i in 0..23 {
            let x = f64::from(i) + 0.37;
            let [glass, behind] = sightline([0, 2, 1], [x, z + 1.71], 1.);
            let [_, band] = sightline([0, 2, 1], [x, z + 3.31], 1.);
            if glass > 0.07 && behind > glass + 0.4 && glass.is_finite() && band.abs() < 0.18 {
                stripes += 1;
            }
        }
        assert!(
            stripes >= 13,
            "ribbon front loses its horizontal bands at floor {floor}: {stripes}/23"
        );
    }
    let roof = (0..92)
        .map(|i| {
            let x = 35. + (f64::from(i) + 0.33) * 0.25;
            -sightline([0, 1, 2], [x, 23.73], -1.)[1]
        })
        .collect::<Vec<_>>();
    assert!(roof.iter().all(|z| z.is_finite() && *z > 4. && *z < 7.1));
    let crests = roof
        .windows(2)
        .filter(|pair| pair[0] - pair[1] > 0.4)
        .count();
    assert!(
        crests >= 2,
        "missing repeating sawtooth roof, found {crests} drops"
    );
    // Cast down from inside the sawteeth, just above the eave. An intact deck
    // under glazed roof props would block every one of these daylight paths.
    let eave = roof.iter().copied().reduce(f64::min).unwrap();
    let down = sightlines(&scene, -(eave + 0.08));
    let open = (0..23)
        .filter(|i| {
            let x = 35. + f64::from(*i) + 0.43;
            let [_, hit] = down([0, 1, 2], [x, 23.73], -1.);
            hit.is_finite() && -hit < eave - 1.
        })
        .count();
    assert!(open >= 12, "only {open}/23 roof paths reach the hall");
    let [clerestory, inside] = sightline([1, 2, 0], [23.73, 6.19], -1.);
    assert!(
        clerestory.is_finite() && inside.is_finite() && inside > clerestory + 0.4,
        "sawtooth ends must include clear vertical glazing: {clerestory}, {inside}"
    );
}
