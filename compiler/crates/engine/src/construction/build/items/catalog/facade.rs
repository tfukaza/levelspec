//! Fit catalog component prototypes along a resolved facade guide.
use super::*;
use serde_json::{Value, json};
use superspec_geometry::math::{V3, add, length, lerp, stations, sub, unit};

pub(super) const RUN: &str = "@standard/tokyo-office/teal-kit/curtain-wall.geometry.json";
pub(super) const BAY: &str = "@standard/tokyo-office/teal-kit/curtain-wall-bay.geometry.json";
pub(super) const CAP: &str = "@standard/tokyo-office/teal-kit/pressure-cap.geometry.json";
pub(super) const PROTOTYPES: [&str; 2] = [BAY, CAP];

const WIDTH: f64 = 1.53;
const HEIGHT: f64 = 3.72;
const MIN_TAIL: f64 = 0.45;
const MIN_WIDTH: f64 = 0.12;
const MAX_LOBBY_DEPARTURE: f64 = 0.02;
const TOLERANCE: f64 = 1e-6;
// Profile interruptions at meaningful corners, independent of AML path tessellation.
const TURN: f64 = 0.978_147_600_733_805_7; // cos(12 degrees)

pub(super) fn is_run(node: &Node, key: &str) -> Result<bool, Diagnostic> {
    let bound = node.text("path").is_some() || node.text("host").is_some();
    if bound && key != RUN {
        return Err(node.fail(
            "AML_FACADE",
            format!("{key} is not registered for path-aware visual placement."),
        ));
    }
    Ok(bound)
}

pub(super) fn controls(node: &Node) -> Result<definition::Values, Diagnostic> {
    node.text("parameters")
        .map_or(Ok(definition::Values::new()), |parameters| {
            serde_json::from_str(parameters).map_err(|error| {
                node.fail("AML_FACADE", format!("Invalid facade parameters: {error}"))
            })
        })
}

fn metres(value: f64) -> f64 {
    (value * 1_000_000.).round() / 1_000_000.
}

pub(super) struct PlacementGroup {
    pub key: &'static str,
    pub controls: definition::Values,
    pub placements: Vec<Matrix>,
    pub courses: usize,
    pub course_height: f64,
}

pub(super) fn fit(
    physical: &PhysicalBuild<'_>,
    node: &crate::resolve::Resolved,
) -> Result<Vec<PlacementGroup>, Diagnostic> {
    let fail = |message: &str| node.source.fail("AML_FACADE", message);
    let attachment = physical.facade_attachment(node)?;
    shared_placement(attachment.matrix).map_err(|error| fail(&error))?;
    let mut controls = controls(&node.source)?;
    let count = controls
        .remove("courses")
        .map(|value| {
            value
                .as_u64()
                .filter(|v| *v > 0)
                .ok_or_else(|| fail("courses must be a positive integer."))
        })
        .transpose()?;
    let course_height = controls
        .remove("courseHeight")
        .map(|value| {
            value
                .as_f64()
                .filter(|v| (0.45..=12.).contains(v))
                .ok_or_else(|| fail("courseHeight must be 0.45–12 m."))
        })
        .transpose()?;
    let seed = controls
        .remove("seed")
        .map(|value| {
            value
                .as_u64()
                .filter(|v| *v <= u32::MAX.into())
                .ok_or_else(|| fail("seed must be an unsigned 32-bit integer."))
        })
        .transpose()?
        .unwrap_or(0);
    for name in controls.keys() {
        if !matches!(name.as_str(), "glazing" | "backing") {
            return Err(fail(&format!("Unknown facade parameter {name}.")));
        }
    }
    let courses = count.unwrap_or_else(|| {
        attachment.wall_height.map_or(1, |h| {
            (h / course_height.unwrap_or(HEIGHT)).round().max(1.) as u64
        })
    });
    let height = course_height.unwrap_or_else(|| {
        attachment
            .wall_height
            .map_or(HEIGHT, |h| h / courses as f64)
    });
    let total_height = height * courses as f64;
    if !(0.45..=12.).contains(&height) {
        return Err(fail("The resolved course height must be 0.45–12 m."));
    }
    if attachment
        .wall_height
        .is_some_and(|wall| total_height > wall + TOLERANCE)
    {
        return Err(fail("Facade courses extend above the resolved host wall."));
    }
    if let Some((id, _)) = attachment
        .apertures
        .iter()
        .find(|(_, [low, high])| *low < total_height - TOLERANCE && *high > TOLERANCE)
    {
        return Err(fail(&format!(
            "Facade courses cover opening {id}; terminate the facade runs at a separate portal wall."
        )));
    }
    let lobby = controls.get("glazing").and_then(Value::as_str) == Some("lobby");
    let panel_points = divide(&attachment.path, &attachment.joints, lobby).map_err(fail)?;
    if attachment.crosses_host(&panel_points) {
        return Err(fail(
            "A fitted glazing bay crosses the host wall face. Move the facade guide or add a fitted return.",
        ));
    }
    let segments = panel_points.len() - 1;
    if courses.saturating_mul(segments as u64) > superspec_types::limits::MAX_INSTANCES as u64 {
        return Err(fail(
            "Facade placement exceeds the scene batch instance budget.",
        ));
    }
    let closed = length(sub(panel_points[0], panel_points[segments])) < TOLERANCE;
    let tangents = panel_points
        .windows(2)
        .map(|p| unit(sub(p[1], p[0])).map_err(|_| fail("Facade has a zero-width bay.")))
        .collect::<Result<Vec<_>, _>>()?;
    let mut groups = BTreeMap::<(usize, usize, &'static str, i64, u8), PlacementGroup>::new();
    // A single run may wrap a wing. Limit the culling bounds of each draw to a
    // local facade section and a short vertical stack.
    const SECTOR_BAYS: usize = 64;
    const SECTOR_COURSES: usize = 48;
    let sectors = segments.div_ceil(SECTOR_BAYS);

    // Share bounded stacks so the renderer does not need a separate transform
    // for each material on every storey. The nearest lobby keeps pane sorting.
    const STACK_COURSES: usize = 8;
    let stack_limit = if lobby { 1 } else { STACK_COURSES };
    for row in (0..courses as usize).step_by(stack_limit) {
        physical.check_cancelled()?;
        let rise = height * row as f64;
        let stack = stack_limit.min(courses as usize - row);
        for index in 0..=segments {
            if index == segments && closed {
                break;
            }
            let sector = row / SECTOR_COURSES * sectors + index.min(segments - 1) / SECTOR_BAYS;
            let point = add(panel_points[index], [0., 0., rise]);
            let outgoing = tangents[index.min(segments - 1)];
            let incoming = if index == 0 && closed {
                tangents[segments - 1]
            } else {
                tangents[index.saturating_sub(1)]
            };
            let bisector = unit(add(incoming, outgoing))
                .map_err(|_| fail("Facade cap cannot fit a path that reverses direction."))?;
            let cap = groups
                .entry((sector, stack, CAP, 0, 0))
                .or_insert_with(|| PlacementGroup {
                    key: CAP,
                    controls: [("height".into(), json!(metres(height)))].into(),
                    placements: Vec::new(),
                    courses: stack,
                    course_height: height,
                });
            cap.placements
                .push(attachment.matrix.then(frame(point, bisector)));
            if index == segments {
                break;
            }
            let width = length(sub(panel_points[index + 1], panel_points[index]));
            let variation = if controls.contains_key("backing")
                || controls
                    .get("glazing")
                    .and_then(Value::as_str)
                    .is_some_and(|value| value != "vision")
            {
                0
            } else {
                match ((row / stack_limit) as u64 * 17 + (index / 2) as u64 * 23 + seed * 13) % 19 {
                    0..=3 => 1,
                    4..=6 => 2,
                    _ => 0,
                }
            };
            let width_key = (width * 1_000_000.).round() as i64;
            let bay = groups
                .entry((sector, stack, BAY, width_key, variation))
                .or_insert_with(|| {
                    let mut bay_controls = controls.clone();
                    bay_controls.extend([
                        ("width".into(), json!(metres(width))),
                        ("height".into(), json!(metres(height))),
                        ("startCap".into(), json!(false)),
                    ]);
                    if variation > 0 {
                        bay_controls.insert(
                            "backing".into(),
                            json!(if variation == 1 { "lit" } else { "shade" }),
                        );
                    }
                    PlacementGroup {
                        key: BAY,
                        controls: bay_controls,
                        placements: Vec::new(),
                        courses: stack,
                        course_height: height,
                    }
                });
            bay.placements
                .push(attachment.matrix.then(frame(point, outgoing)));
        }
    }
    Ok(groups.into_values().collect())
}

fn frame(position: V3, tangent: V3) -> Matrix {
    Matrix([
        tangent,
        [-tangent[1], tangent[0], 0.],
        [0., 0., 1.],
        position,
    ])
}

fn divide(path: &[V3], joints: &[usize], lobby: bool) -> Result<Vec<V3>, &'static str> {
    let mut boundaries = vec![0];
    for (index, pair) in path.windows(3).enumerate() {
        let a = unit(sub(pair[1], pair[0])).map_err(|_| "Zero-length facade guide segment.")?;
        let b = unit(sub(pair[2], pair[1])).map_err(|_| "Zero-length facade guide segment.")?;
        let alignment = dot(a, b);
        if alignment < -0.8 {
            return Err("Facade guide turns too sharply for a sealed corner.");
        }
        if alignment < TURN && joints.binary_search(&(index + 1)).is_ok() {
            boundaries.push(index + 1);
        }
    }
    boundaries.push(path.len() - 1);
    let mut points = vec![path[0]];
    for section in boundaries.windows(2) {
        let section = &path[section[0]..=section[1]];
        let cumulative = stations(section);
        let mut fit = fit_section(section, &cumulative, WIDTH)?;
        if lobby && chord_departure(section, &cumulative, &fit) > MAX_LOBBY_DEPARTURE {
            // Reuse integral subdivisions of the full curtain-wall module. Tight
            // curves require closer faceting near a visible physical barrier.
            let shorter = (2..=(WIDTH / MIN_WIDTH) as u32).find_map(|parts| {
                let fit = fit_section(section, &cumulative, WIDTH / f64::from(parts)).ok()?;
                (chord_departure(section, &cumulative, &fit) <= MAX_LOBBY_DEPARTURE).then_some(fit)
            });
            fit = shorter.ok_or("Lobby glazing cannot follow this curve within 20 mm at the minimum bay width; use a broader curve or shorten the run.")?;
        }
        points.extend(fit.into_iter().skip(1).map(|(_, point)| point));
    }
    Ok(points)
}

fn fit_section(path: &[V3], stations: &[f64], pitch: f64) -> Result<Vec<(f64, V3)>, &'static str> {
    let end = *path.last().unwrap();
    let total = *stations.last().unwrap();
    let mut fit = vec![(0., path[0])];
    while let Some(station) = advance(path, stations, *fit.last().unwrap(), pitch) {
        if total - station < TOLERANCE {
            break;
        }
        if fit.len() >= superspec_types::limits::MAX_INSTANCES {
            return Err("Facade guide exceeds the scene batch instance budget.");
        }
        fit.push((station, sample(path, stations, station)));
    }
    if fit.len() > 1
        && length(sub(end, fit.last().unwrap().1)) < MIN_TAIL.min(pitch * 0.3).max(MIN_WIDTH)
    {
        let midpoint = (fit[fit.len() - 2].0 + total) / 2.;
        *fit.last_mut().unwrap() = (midpoint, sample(path, stations, midpoint));
    }
    fit.push((total, end));
    if fit
        .windows(2)
        .any(|bay| metres(length(sub(bay[1].1, bay[0].1))) < MIN_WIDTH)
    {
        return Err(
            "A fitted facade bay is narrower than 0.12 m; join the adjacent guide runs or move the corner.",
        );
    }
    Ok(fit)
}

fn chord_departure(path: &[V3], stations: &[f64], fit: &[(f64, V3)]) -> f64 {
    fit.windows(2)
        .map(|span| {
            let [(start, a), (end, b)] = [span[0], span[1]];
            let left = stations.partition_point(|&s| s <= start);
            let right = stations.partition_point(|&s| s < end);
            let direction = sub(b, a);
            path[left..right]
                .iter()
                .map(|&point| {
                    let t =
                        (dot(sub(point, a), direction) / dot(direction, direction)).clamp(0., 1.);
                    length(sub(point, lerp(a, b, t)))
                })
                .fold(0., f64::max)
        })
        .fold(0., f64::max)
}

fn sample(path: &[V3], stations: &[f64], distance: f64) -> V3 {
    let i = stations
        .partition_point(|&pos| pos <= distance)
        .clamp(1, path.len() - 1);
    lerp(
        path[i - 1],
        path[i],
        (distance - stations[i - 1]) / (stations[i] - stations[i - 1]),
    )
}

fn advance(path: &[V3], stations: &[f64], (start, origin): (f64, V3), pitch: f64) -> Option<f64> {
    let next = stations.partition_point(|&pos| pos <= start);
    let index = (next..path.len()).find(|&index| length(sub(path[index], origin)) >= pitch)?;
    let mut lower = start.max(stations[index - 1]);
    let mut upper = stations[index];
    for _ in 0..32 {
        let midpoint = (lower + upper) / 2.;
        if length(sub(sample(path, stations, midpoint), origin)) >= pitch {
            upper = midpoint;
        } else {
            lower = midpoint;
        }
    }
    Some(upper)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prototype_pitch_survives_curvature_and_a_small_tail() {
        let path: Vec<_> = (0..=30)
            .map(|i| {
                let t = f64::from(i) * 0.02;
                [25. * t.sin(), 25. * (1. - t.cos()), 0.]
            })
            .collect();
        let fit = divide(&path, &[], false).unwrap();
        for pair in fit.windows(2).take(fit.len() - 3) {
            assert_eq!(metres(length(sub(pair[1], pair[0]))), WIDTH);
        }
        let fit = divide(&[[0., 0., 0.], [3.18, 0., 0.]], &[], false).unwrap();
        assert_eq!(fit.len(), 4);
        assert_eq!(metres(fit[2][0] - fit[1][0]), 0.825);
        assert_eq!(metres(fit[3][0] - fit[2][0]), 0.825);
    }

    #[test]
    fn hard_corners_keep_the_exact_glazing_joint() {
        let corner = [4.7, 0., 0.];
        let fit = divide(&[[0., 0., 0.], corner, [4.7, 3., 0.]], &[1], false).unwrap();
        assert!(fit.contains(&corner));
        assert_eq!(fit.last(), Some(&[4.7, 3., 0.]));
    }

    #[test]
    fn lobby_chords_stay_close_to_a_tight_wall_curve() {
        let path: Vec<_> = (0..=40)
            .map(|i| {
                let angle = f64::from(i) / 40. * std::f64::consts::FRAC_PI_2;
                [2. * angle.cos(), 2. * angle.sin(), 0.]
            })
            .collect();
        let glazed = divide(&path, &[], true).unwrap();
        let upper = divide(&path, &[], false).unwrap();
        assert!(glazed.len() > upper.len());
        for pair in glazed.windows(2) {
            let sag = 2. - length(lerp(pair[0], pair[1], 0.5));
            assert!(sag <= MAX_LOBBY_DEPARTURE + 0.001);
        }
        assert_eq!(glazed.first(), path.first());
        assert_eq!(glazed.last(), path.last());
    }

    fn draft(source: &str) -> Result<crate::Scene, Diagnostic> {
        Session::default().compile_draft(source, 1, &|name| Err(name.into()), &|| false)
    }

    #[test]
    fn hosted_curve_uses_wall_transform_and_preserves_physical_ownership() {
        let source = format!(
            r#"<architecture version="1" id="curtain-wall-study">
          <path id="wall-guide" points="0 0 0; 4.59 0 0"/>
          <path id="glass-guide" points="0 -0.6 0">
            <cubic controls="1.2 -1.35 0; 3.39 -1.35 0" to="4.59 -0.6 0"/>
          </path>
          <definition id="module">
            <wall id="wall" path="wall-guide" position="0 0 0.45" thickness="0.18"
                  alignment="left" height="3.72" visible="false"/>
            <visual-item id="skin" src="{RUN}" host="wall" facade-path="glass-guide"/>
          </definition>
          <instance id="turned" ref="module" position="10 2 0" rotation="0 0 90"/>
        </architecture>"#
        );
        let scene = draft(&source).expect("resolve curved hosted facade");
        let architecture = scene.manifest.architecture.as_ref().unwrap();
        let skin = architecture
            .objects
            .iter()
            .find(|object| object.id == "turned/skin")
            .expect("authored facade provenance");
        assert_eq!(skin.matrix[3], [10., 2., 0.45]);
        let cap = scene
            .manifest
            .batches
            .iter()
            .find(|batch| {
                batch.object_id == "turned/skin"
                    && scene
                        .batches
                        .view(batch)
                        .placements
                        .chunks_exact(superspec_model::batches::PLACEMENT_FLOATS)
                        .any(|pose| (pose[0] - 10.6).abs() < 0.001 && (pose[1] - 2.).abs() < 0.001)
            })
            .expect("independent curved guide transformed with the wall exactly once");
        assert!(cap.instance_count >= 2);
        assert_eq!(cap.collision, superspec_model::batches::Collision::None);
        assert!(scene.manifest.meshes.iter().any(|mesh| {
            mesh.object_id == "turned/wall" && scene.manifest.colliders.contains(&mesh.id)
        }));
        assert!(!scene.manifest.geometry_lods.is_empty());
    }

    #[test]
    fn facade_reports_crossed_wall_and_reserved_opening() {
        let source = |guide, opening| {
            format!(
                r#"<architecture version="1" id="facade-errors">
          <path id="wall-guide" points="0 0 0; 5 0 0"/>
          <path id="guide" points="{guide}"/>
          <wall id="wall" path="wall-guide" height="3.72" alignment="left"/>
          {opening}
          <visual-item id="skin" src="{RUN}" host="wall" facade-path="guide"/>
        </architecture>"#
            )
        };
        let crossed = draft(&source("0 -1 0; 5 1 0", "")).unwrap_err();
        assert_eq!(crossed.code, "AML_FACADE");
        assert!(crossed.message.contains("crosses"));
        let opening =
            r#"<opening id="door" host="wall" center="2 1" width="1.5" height="2" mode="notch"/>"#;
        let blocked = draft(&source("0 -1 0; 5 -1 0", opening)).unwrap_err();
        assert_eq!(blocked.code, "AML_FACADE");
        assert!(blocked.message.contains("opening door"));
    }

    #[test]
    fn path_guide_repeats_keep_geometry_artifact_identity() {
        let scene = |count| {
            let runs = (0..count).map(|i| format!(
                r#"<visual-item id="skin-{i}" src="{RUN}" path="glass-guide" position="{} 0 0" rotation="0 0 {}" parameters='{{"courses":7}}'/>"#,
                i * 12, i * 90,
            )).collect::<String>();
            draft(&format!(
                r#"<architecture version="1" id="facade-repeat">
              <path id="glass-guide"><arc center="0 0 0" radii="7 7" start="-90" sweep="75"/></path>
              {runs}
            </architecture>"#
            ))
            .unwrap()
        };
        let artifacts = |scene: &crate::Scene| {
            scene
                .manifest
                .batches
                .iter()
                .map(|batch| batch.mesh_artifact_id.clone())
                .collect::<BTreeSet<_>>()
        };
        let one = scene(1);
        let many = scene(16);
        assert!(!artifacts(&one).is_empty());
        assert_eq!(artifacts(&one), artifacts(&many));
        assert_eq!(one.manifest.batches.len() * 16, many.manifest.batches.len());
    }

    #[test]
    fn full_height_teal_facades_stay_within_scene_batch_admission() {
        let repeats = (0..16).map(|i| format!(
            r#"<object id="tower-{i}" src="full-height-upper.prefab.json" position="{} {} 0" rotation="0 0 {}"/>"#,
            (i % 4) * 100, (i / 4) * 100, i * 90,
        )).collect::<String>();
        let source =
            format!(r#"<architecture version="1" id="tower-repeat">{repeats}</architecture>"#);
        let load = |key: &str| {
            if key == "full-height-upper.prefab.json" {
                return Ok(include_bytes!(
                    "../../../../studiospec/fixtures/teal/full-height-upper.prefab.json"
                )
                .to_vec());
            }
            let source = superspec_catalog::asset(key)
                .ok_or_else(|| key.to_owned())?
                .source;
            std::fs::read(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("src")
                    .join(source),
            )
            .map_err(|error| error.to_string())
        };
        let scene = Session::default()
            .compile_draft(&source, 1, &load, &|| false)
            .unwrap();
        assert!(
            scene
                .manifest
                .batches
                .iter()
                .any(|batch| batch.instance_count >= 39)
        );
        assert!(
            scene
                .manifest
                .batches
                .iter()
                .any(|batch| batch.object_id.starts_with("tower-15/"))
        );
    }
}
