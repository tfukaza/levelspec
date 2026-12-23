//! Fit a parcel's planting and work surfaces to the road and to its actual wall frontages.
//! All dimensions are metres. All generated placements use a common local floor frame.
mod apron;
mod compact;
mod curves;
mod furniture;
mod groves;
mod layers;
mod linework;
mod marshalling;
mod planting;
mod route;
mod street;
mod traffic;
mod verges;
mod walk_paths;
use super::procedural::{generated, text, vector};
use route::{Road, distance_to};
use superspec_geometry::{
    clipping::{difference_profile, intersect_profile},
    math::{add, area, atan2, dot, inside, length, lerp, scale, sub, unit},
};
use superspec_types::{
    architecture::{Node, V3, Value},
    diagnostic::Diagnostic,
};

type Plot = Vec<Vec<V3>>;

#[derive(Clone, Copy, Default)]
pub(super) struct PlantingPalette {
    pub lawn: bool,
    pub shade: bool,
    pub pine: bool,
    pub dogwood: bool,
}

pub(super) struct PavementDetails {
    pub utility_covers: bool,
    pub freight_staging: bool,
}

fn available_after_cut(plots: Vec<Plot>, occupied: &Plot) -> Vec<Plot> {
    plots
        .into_iter()
        .flat_map(|p| difference_profile(&p, occupied))
        .filter(|p| surface_area(p) > 1.)
        .collect()
}

fn surface_area(plot: &Plot) -> f64 {
    area(&plot[0]).abs() - plot.iter().skip(1).map(|r| area(r).abs()).sum::<f64>()
}

fn normal(t: V3) -> V3 {
    [-t[1], t[0], 0.]
}

#[derive(Clone, Copy)]
struct Front {
    start: V3,
    axis: V3,
    span: f64,
}

impl Front {
    fn between(start: V3, end: V3) -> Self {
        let d = sub(end, start);
        let span = length(d);
        Self {
            start,
            axis: scale(d, span.recip()),
            span,
        }
    }
    fn at(self, along: f64, inset: f64) -> V3 {
        add(
            self.start,
            add(scale(self.axis, along), scale(normal(self.axis), inset)),
        )
    }
    fn bounds(self, from: f64, to: f64, near: f64, far: f64) -> Vec<V3> {
        vec![
            self.at(from, near),
            self.at(to, near),
            self.at(to, far),
            self.at(from, far),
        ]
    }
    fn angle(self) -> f64 {
        atan2(self.axis[1], self.axis[0]).to_degrees()
    }
}

fn encloses(plot: &Plot, window: &[V3]) -> bool {
    let covered: f64 = intersect_profile(plot, window)
        .iter()
        .map(surface_area)
        .sum();
    (area(window).abs() - covered).abs() < 0.001
}
fn fits(plot: &Plot, point: V3, radius: f64) -> bool {
    inside(point, &plot[0])
        && plot.iter().skip(1).all(|r| !inside(point, r))
        && plot
            .iter()
            .all(|r| (0..r.len()).all(|i| distance_to(point, r[i], r[(i + 1) % r.len()]) >= radius))
}

struct Floor<'a> {
    source: &'a Node,
    children: &'a mut Vec<Node>,
    profiles: &'a mut Vec<Node>,
    free: Vec<Plot>,
    industrial: bool,
    density: usize,
    seed: u32,
    planting: PlantingPalette,
    paving_datum: Option<(V3, V3)>,
    striped: bool,
    staff_walks: Vec<traffic::Landing>,
    staff_aisles: Vec<Plot>,
    tire_wear: linework::Lines,
    /// Surfacing pieces (child id and plot) that may rest on one another.
    surfaces: &'a mut Vec<(String, Plot)>,
}

impl Floor<'_> {
    fn piece(&mut self, name: &str, plot: &Plot, top: f64, height: f64, finish: &str, solid: bool) {
        let id = format!("{}/{}", self.source.id, name);
        let profile_id = format!("{id}/outline");
        self.profiles
            .push(layers::outline(self.source, profile_id.clone(), plot));
        self.surfaces.push((id.clone(), plot.clone()));
        // The source floor is the walking slab. Coatings and raised kerbs have
        // thickness, but must not register as adjacent structural storeys.
        let mut surface = generated(
            self.source,
            "extrusion",
            id,
            [
                ("profile", text(&profile_id)),
                ("material", text(finish)),
                ("position", vector([0., 0., top - height])),
                ("distance", Value::Number(height)),
                ("collidable", Value::Boolean(solid)),
            ],
        );
        if finish == "quay-stripe"
            && let Some((origin, axis)) = self.paving_datum
        {
            surface
                .attributes
                .insert("uv-plane-origin".into(), vector(origin));
            surface.attributes.insert("uv-plane-u".into(), vector(axis));
            self.striped = true;
        }
        self.children.push(surface);
    }

    fn piece_aligned(
        &mut self,
        name: &str,
        plot: &Plot,
        top: f64,
        height: f64,
        finish: &str,
        front: Front,
    ) {
        self.piece(name, plot, top, height, finish, false);
        // Explicitly surveyed quay paving can continue across independently placed parcels.
        if finish != "quay-stripe" {
            let surface = self.children.last_mut().unwrap();
            surface
                .attributes
                .insert("uv-plane-origin".into(), vector(front.start));
            surface
                .attributes
                .insert("uv-plane-u".into(), vector(front.axis));
        }
    }
    fn placement(&mut self, name: &str, slot: &str, mut p: V3, z: f64, angle: f64, plant: bool) {
        p[2] = z;
        self.children.push(generated(
            self.source,
            if plant { "foliage" } else { "visual-item" },
            format!("{}/{}", self.source.id, name),
            [
                ("src", text(slot)),
                ("position", vector(p)),
                ("rotation", vector([0., 0., angle])),
            ],
        ));
        if !plant {
            furniture::collision(self.source, self.children, name, slot, p, angle);
        }
    }

    fn cuts(&self, window: &[V3]) -> Vec<Plot> {
        self.free
            .iter()
            .flat_map(|r| intersect_profile(r, window))
            .filter(|r| surface_area(r) > 1.)
            .collect()
    }
    fn occupy(&mut self, window: &Plot) {
        self.free = available_after_cut(std::mem::take(&mut self.free), window);
    }

    /// A course or drain laid on the paving `plot`, whose surface is `base`. It stands
    /// `relief` above the paving and rests on it, so it is cut into the paving.
    fn stripe(&mut self, name: &str, plot: &Plot, a: V3, b: V3, width: f64, base: f64, role: &str) {
        let relief = 0.004;
        let top = base + relief;
        let front = Front::between(a, b);
        if front.span < 0.05 {
            return;
        }
        let window = front.bounds(0., front.span, -width / 2., width / 2.);
        for (i, part) in intersect_profile(plot, &window).iter().enumerate() {
            if surface_area(part) > 0.005 {
                self.piece(&format!("{name}-{i}"), part, top, relief, role, false);
            }
        }
    }

    fn road(&mut self, road: &Road, loading: &[Plot]) {
        let plot = vec![road.ring.clone()];
        let mut mouths: Vec<_> = loading
            .into_iter()
            .flat_map(|plot| superspec_geometry::clipping::inset_profile(plot, -0.3))
            .collect();
        let role = if self.industrial {
            "plaza-traffic-asphalt"
        } else {
            "plaza-stripe-stone"
        };
        self.piece("route", &plot, 0.004, 0.004, role, false);
        if self.source.text("use") == Some("road") {
            self.children
                .last_mut()
                .unwrap()
                .attributes
                .insert("building-roadbed".into(), Value::Boolean(true));
        }
        if self.industrial {
            mouths.extend(self.terminal_traffic(road, &plot));
        }
        for (side, edge) in ["left", "right"].into_iter().zip(&road.edge_paint) {
            let mut runs = intersect_profile(&plot, edge);
            for mouth in &mouths {
                runs = runs
                    .into_iter()
                    .flat_map(|run| difference_profile(&run, mouth))
                    .collect();
            }
            for (i, run) in runs
                .iter()
                .enumerate()
                .filter(|(_, p)| surface_area(p) > 0.03)
            {
                // Edge lines rest on the asphalt and are cut into it.
                self.piece(
                    &format!("route/{side}-line-{i}"),
                    run,
                    0.012,
                    0.008,
                    if self.industrial {
                        "plaza-safety-paint"
                    } else {
                        "paving-tile"
                    },
                    false,
                );
            }
        }
    }

    fn forecourt(&mut self, walls: &[Front], parcel_area: f64) {
        for &f in walls.iter().take(16) {
            let depth = (0.31 * parcel_area / f.span).clamp(1.5, 8.);
            // Extend past the endpoints so the clipping polygon terminates at the
            // real wall returns, including chamfered and reentrant ones.
            let window = f.bounds(-depth, f.span + depth, 0., depth);
            let options = self.cuts(&window);
            if let Some(plot) = options
                .iter()
                .filter(|p| {
                    p[0].iter()
                        .zip(p[0].iter().cycle().skip(1))
                        .any(|(&a, &b)| {
                            distance_to(a, f.start, f.at(f.span, 0.)) < 0.015
                                && distance_to(b, f.start, f.at(f.span, 0.)) < 0.015
                                && length(sub(b, a)) >= 1.4
                        })
                })
                .max_by(|a, b| surface_area(a).total_cmp(&surface_area(b)))
            {
                self.occupy(plot);
                self.piece("forecourt", plot, 0.012, 0.012, "quay-stripe", false);
                return;
            }
        }
    }

    fn garden(&mut self, f: Front, index: usize) -> Result<bool, Diagnostic> {
        let span = f.span.min(26.);
        let center = (f.span - span) * 0.5;
        // Cover the full frontage on smaller walls; let adjacent edges clip the ends.
        let from = if span == f.span { -2.4 } else { center };
        let to = if span == f.span {
            span + 2.4
        } else {
            center + span
        };
        let depth = 2.40;
        let bed_window = vec![
            f.at(from, 0.),
            f.at(to, 0.),
            f.at(to, depth - 0.40),
            f.at(to - 0.65, depth),
            f.at(from + 1.30, depth),
            f.at(from, depth - 0.70),
        ];
        let mut fitted = false;
        for (j, bed) in self.cuts(&bed_window).into_iter().enumerate() {
            if surface_area(&bed) < 5.0 {
                continue;
            }
            let mut plants = Vec::new();
            let pitch = [0., 4.6, 3.35, 2.65][self.density];
            let n = (span / pitch).floor().clamp(1., 9.) as usize;
            for i in 0..n {
                let along = center + span * (i as f64 + 0.5) / n as f64;
                let tree = (i + index + (self.seed % 4) as usize) % 4 == 0 || (n < 4 && i == 0);
                let radius = if tree { 1.0 } else { 0.63 };
                let shifted = if self.planting.lawn && tree {
                    f.at(
                        along + (self.plant_noise(index, i, 0) - 0.5) * pitch * 0.68,
                        1.2 + (self.plant_noise(index, i, 1) - 0.5) * 0.55,
                    )
                } else {
                    f.at(along, 1.2)
                };
                if let Some(p) = [shifted, f.at(along, 1.2)].into_iter().find(|&p| {
                    fits(&bed, p, radius)
                        && plants.iter().all(|&(_, other_tree, other)| {
                            length(sub(p, other)) >= radius + if other_tree { 1.0 } else { 0.63 }
                        })
                }) {
                    plants.push((i, tree, p));
                }
            }
            if plants.is_empty() {
                continue;
            }
            let name = format!("garden-{index}/bed-{j}");
            self.occupy(&bed);
            self.piece(
                &format!("{name}/kerb"),
                &bed,
                0.16,
                0.16,
                "garden-kerb-concrete",
                true,
            );
            // An inset clipped on this same fitted bed gives constant kerb width even
            // where a diagonal road splits the frontage.
            let soils = superspec_geometry::clipping::inset_profile(&bed, 0.14);
            self.plant_bed(&name, &soils, f, 0.16)?;
            for (i, tree, p) in plants {
                let slot = if tree && self.planting.pine && i % 2 == 1 && fits(&bed, p, 1.1) {
                    "pine-tree"
                } else if tree {
                    "street-tree"
                } else if self.planting.dogwood && i % 3 == 1 && fits(&bed, p, 0.74) {
                    "tall-shrub"
                } else {
                    "shrub"
                };
                self.placement(
                    &format!("{name}/{slot}-{i}"),
                    slot,
                    p,
                    0.164,
                    (self.seed % 360) as f64 + 137.5 * i as f64,
                    true,
                );
            }
            fitted = true;
        }
        if !fitted {
            return Ok(false);
        }
        let outer = 6.1;
        // Terrace and curb share a datum, with a broader splay toward the free center.
        let terrace_window = vec![
            f.at(from, 0.),
            f.at(to, 0.),
            f.at(to, outer - 0.9),
            f.at(to - 1.45, outer),
            f.at(from + 2.8, outer + 0.65),
            f.at(from, outer - 0.35),
        ];
        for (j, terrace) in self.cuts(&terrace_window).into_iter().enumerate() {
            if surface_area(&terrace) < 5. {
                continue;
            }
            let name = format!("garden-{index}/terrace-{j}");
            self.occupy(&terrace);
            let paving = if index == 0 && self.paving_datum.is_some() {
                "quay-stripe"
            } else {
                "paving-tile"
            };
            self.piece(&name, &terrace, 0.012, 0.012, paving, false);
            // Edge-parallel double stone course belongs to this terrace only.
            for k in 0..if paving == "paving-tile" { 2 } else { 0 } {
                let inset = depth + 0.29 + k as f64 * 0.28;
                self.stripe(
                    &format!("{name}/course-{k}"),
                    &terrace,
                    f.at(from, inset),
                    f.at(to, inset),
                    0.13,
                    0.012,
                    "plaza-stripe-stone",
                );
            }
            let n = (span / if self.density == 1 { 10. } else { 6.5 })
                .floor()
                .clamp(1., 4.) as usize;
            for i in 0..n {
                let x = center + (i as f64 + 0.5) * span / n as f64;
                let slot = if (i + index) % 2 == 1 {
                    "bench"
                } else {
                    "cafe-table"
                };
                let radius = if slot == "bench" { 1.02 } else { 1.40 };
                let p = f.at(x, (depth + outer) / 2.);
                if fits(&terrace, p, radius) {
                    self.placement(
                        &format!("{name}/{slot}-{i}"),
                        slot,
                        p,
                        0.012,
                        f.angle(),
                        false,
                    );
                }
            }
            self.stripe(
                &format!("{name}/drain"),
                &terrace,
                f.at(from + 0.8, outer - 0.28),
                f.at(to - 0.8, outer - 0.28),
                0.18,
                0.012,
                "service-metal",
            );
        }
        Ok(true)
    }
}

/// Fits the parcel's surfacing and dressing, then cuts each surfacing layer into the
/// ground or layer it rests on, so no visible surface relies on depth precision to win.
pub(super) fn generate(
    source: &Node,
    boundary: &[[f64; 2]],
    assembly: &mut Node,
    profiles: &mut Vec<Node>,
    planting: PlantingPalette,
    pavement: PavementDetails,
) -> Result<(), Diagnostic> {
    let mut ring: Vec<_> = boundary.iter().map(|&[x, y]| [x, y, 0.]).collect();
    if area(&ring) < 0. {
        ring.reverse();
    }
    let mut surfaces = Vec::new();
    fit(
        source,
        ring.clone(),
        assembly,
        profiles,
        planting,
        pavement,
        &mut surfaces,
    )?;
    layers::cut_in(source, &ring, &mut assembly.children, profiles, &surfaces);
    Ok(())
}

fn fit(
    source: &Node,
    ring: Vec<V3>,
    assembly: &mut Node,
    profiles: &mut Vec<Node>,
    planting: PlantingPalette,
    pavement: PavementDetails,
    surfaces: &mut Vec<(String, Plot)>,
) -> Result<(), Diagnostic> {
    let density = match source.text("density") {
        Some("none") => 0,
        Some("sparse") => 1,
        Some("dense") => 3,
        _ => 2,
    };
    let industrial = source.text("use") == Some("road") || source.text("program") != Some("garden");
    let width = source.number("path-width", if industrial { 6. } else { 4.8 });
    let mut walls: Vec<_> = (0..ring.len())
        .map(|i| Front::between(ring[i], ring[(i + 1) % ring.len()]))
        .collect();
    // Preserve surveyed ring order for congruent frontages after mm quantization.
    walls.sort_by_key(|wall| std::cmp::Reverse((wall.span * 500.).round() as i64));
    let paving_datum = (source.text("paving") == Some("quay-stripe")).then(|| {
        let [x, y] = source.vector("paving-origin", [0., 0.]);
        let theta = source
            .number("paving-angle", walls.first().map_or(0., |f| f.angle()))
            .to_radians();
        (
            [x, y, 0.],
            [
                superspec_geometry::math::cos(theta),
                superspec_geometry::math::sin(theta),
                0.,
            ],
        )
    });
    let mut floor = Floor {
        source,
        children: &mut assembly.children,
        profiles,
        free: vec![vec![ring.clone()]],
        industrial,
        density,
        seed: source.number("seed", 0.) as u32,
        planting,
        paving_datum,
        striped: false,
        staff_walks: Vec::new(),
        staff_aisles: Vec::new(),
        tire_wear: linework::Lines::default(),
        surfaces,
    };
    if matches!(source.text("use"), Some("indoor" | "pedestrian")) {
        return Ok(());
    }
    if density == 0 {
        // With no dressing to fit, keep-clear areas remain part of the same flush
        // paving receiver. A reserved doorway should not change the stone finish.
        if paving_datum.is_some() {
            floor.forecourt(&walls, area(&ring));
        }
        return Ok(());
    }
    for rect in source.points("keep-clear").chunks_exact(2) {
        let (a, b) = (rect[0], rect[1]);
        floor.occupy(&vec![vec![a, [b[0], a[1], 0.], b, [a[0], b[1], 0.]]]);
    }
    if source.text("use") == Some("road") {
        let road = route::road(source, &ring, width)?;
        floor.road(&road, &[]);
        return floor.street_details(&road, width);
    }
    let mut field_frame = walls[0];
    let mut loading = Vec::new();
    let mut through_road = None;
    let mut frontages_generated = false;
    let mut open_frontages = None;
    if source.text("circulation") == Some("crossing") {
        let road = route::road(source, &ring, width)?;
        floor.occupy(&vec![road.ring.clone()]);
        if industrial {
            let mut frontage = floor.reserve_frontages(&ring, &walls, true);
            // A frontage walk on both sides of a shallow yard can consume its full
            // useful depth. Fit the operation first, then furnish the remaining edges.
            let shallow = area(&ring).abs() / walls[0].span < 16.;
            let receivers = if shallow {
                Vec::new()
            } else {
                floor.yard_frontages(&walls, Some(&road), frontage.take())?
            };
            frontages_generated = true;
            let runs = road.frontages();
            if let Some(run) = runs.first() {
                field_frame = *run;
            }
            for run in runs.iter().take(8).filter(|f| f.span >= 5.) {
                for face in [*run, Front::between(run.at(run.span, 0.), run.start)] {
                    loading.extend(floor.loading(face, width / 2., &receivers, Some(&road)));
                    if !loading.is_empty() {
                        break;
                    }
                }
                if !loading.is_empty() {
                    break;
                }
            }
            if loading.is_empty() {
                loading = floor.compact_loading(&road);
            }
            if shallow {
                floor.yard_frontages(&walls, Some(&road), frontage)?;
            }
        }
        floor.road(&road, &loading);
        through_road = Some(road);
    } else if industrial {
        open_frontages = floor.reserve_frontages(&ring, &walls, false);
    }
    if industrial && loading.is_empty() {
        for &wall in walls.iter().take(8) {
            if floor.loading(wall, 0., &[], None).is_some() {
                break;
            }
        }
    }
    if industrial {
        if !frontages_generated {
            floor.yard_frontages(&walls, None, open_frontages)?;
        }
    } else {
        floor.plant_groves(&ring, walls[0], through_road.as_ref())?;
        let mut gardens = 0;
        for &wall in walls.iter().take(16).filter(|f| f.span >= 4.) {
            if floor.garden(wall, gardens)? {
                gardens += 1;
            }
            if gardens >= density + 1 {
                break;
            }
        }
    }
    if paving_datum.is_some() && !floor.striped {
        floor.forecourt(&walls, area(&ring));
    }
    if industrial {
        let turning_head = floor.turnout_ends(&ring);
        floor.marshalling(
            &walls,
            turning_head.as_ref(),
            through_road.as_ref(),
            pavement.freight_staging,
        );
        if source.text("material").is_none() {
            floor.hardstand_joints(field_frame, pavement.utility_covers);
        }
        let wear = std::mem::take(&mut floor.tire_wear);
        wear.finish(&mut floor, "field/traffic-wear", 0.0085, "plaza-tire-wear");
    }
    Ok(())
}
