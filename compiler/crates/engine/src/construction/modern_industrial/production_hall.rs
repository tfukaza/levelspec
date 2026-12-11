//! A long-span production hall. Each sawtooth admits light through a roof
//! aperture; acceptable spans come from the perpendicular clearance to the
//! next lot boundary (including courts), independently for each structural bay.
use super::elevation::Face;
use crate::{
    construction::procedural::{Building, Edge, Footprint},
    resolve::MAX_EXPANDED_ELEMENTS,
};
use superspec_geometry::math::{atan2, hypot};
use superspec_types::{architecture::V3, diagnostic::Diagnostic};

const ZINC: &str = "office-silver";
const STEEL: &str = "office-graphite";
const BASE: &str = "industrial-service-concrete";
const GLASS: &str = "office-glass";

struct Monitor {
    x: f64,
    width: f64,
    length: f64,
}

impl Monitor {
    const Y: f64 = 0.32;

    fn aperture(&self, edge: &Edge) -> Vec<V3> {
        let x = self.x + 0.12;
        let end = self.x + self.width - 0.12;
        let y = Self::Y + 0.12;
        let far = Self::Y + self.length - 0.12;
        [(x, y), (x, far), (end, far), (end, y)]
            .map(|(along, inward)| edge.at(along, -inward, 0.))
            .into()
    }

    fn place(
        &self,
        b: &mut Building<'_, '_>,
        edge: &Edge,
        index: usize,
        eave: f64,
        crest: f64,
    ) -> Result<(), Diagnostic> {
        let Self {
            x,
            width: w,
            length,
        } = *self;
        let y = Self::Y;
        let rise = crest - eave - 0.11;
        let angle = atan2(rise, w).to_degrees();
        let id = format!("roof/monitor-{index}");
        // A native AML wedge keeps the upper half-space. Turning it over
        // places a horizontal foot on the curb and a slope rising to +X.
        for (end, depth) in [("near", y), ("far", y + length - 0.11)] {
            b.solid(
                "wedge",
                &format!("{id}/{end}-gable"),
                edge.at(x + w, -depth, eave + rise),
                [0., 180., edge.yaw()],
                [w, 0.11, rise],
                ZINC,
            )?;
        }
        b.solid(
            "box",
            &format!("{id}/folded-roof"),
            edge.at(x, -y, eave),
            [0., -angle, edge.yaw()],
            [hypot(w, rise), length, 0.105],
            ZINC,
        )?;
        let face = x + w - 0.063;
        b.block(
            &format!("{id}/daylight"),
            edge,
            [face, y + 0.11, eave + 0.09],
            [0.016, length - 0.22, rise - 0.18],
            GLASS,
        )?;
        for (key, z) in [("sill", eave), ("head", eave + rise - 0.092)] {
            b.block(
                &format!("{id}/{key}"),
                edge,
                [face - 0.018, y, z],
                [0.092, length, 0.094],
                STEEL,
            )?;
        }
        let panes = (length / 2.3).ceil() as usize;
        for j in 1..panes {
            let depth = y + length * j as f64 / panes as f64;
            b.block(
                &format!("{id}/pressure-bar-{j}"),
                edge,
                [face - 0.013, depth - 0.026, eave + 0.087],
                [0.061, 0.052, rise - 0.174],
                STEEL,
            )?;
        }
        Ok(())
    }
}

pub(super) fn dress(
    building: &mut Building<'_, '_>,
    footprint: &Footprint,
    height: f64,
    floors: usize,
) -> Result<(), Diagnostic> {
    let pitch = height / floors as f64;
    let front = footprint.front_edge();
    if front.span < 2.5 || pitch < 1.9 || !footprint.has_frontage_depth(0.45) {
        return Ok(());
    }
    if footprint
        .edges
        .iter()
        .map(|edge| edge.span.max(1.))
        .sum::<f64>()
        * floors as f64
        > MAX_EXPANDED_ELEMENTS as f64
    {
        return Err(building.source.fail(
            "AML_COMPLEXITY",
            "Production hall elevations exceed the element expansion budget.",
        ));
    }
    let spacing = 5.3 + f64::from((building.source.number("seed", 0.) as u32) % 6) * 0.19;
    let bays = (front.span / spacing).round().max(1.) as usize;
    let bay = front.span / bays as f64;
    let obstacles = front.inward_segments(&footprint.edges);
    let monitors: Vec<_> = (0..bays)
        .filter_map(|index| {
            let x = index as f64 * bay + 0.32;
            let width = bay - 0.64;
            let length =
                Edge::strip_depth(x - 0.12, x + width + 0.12, &obstacles) - Monitor::Y - 0.4;
            (pitch >= 2.75 && width >= 2.65 && length >= 2.45 && length.is_finite())
                .then_some(Monitor { x, width, length })
        })
        .take(footprint.remaining_profile_vertices() / 4)
        .collect();
    let eave = if monitors.is_empty() {
        height
    } else {
        height - (pitch * 0.24).clamp(0.68, 2.35)
    };
    building.open_envelope();
    let full = format!("{}/footprint", building.source.id);
    building.slab("floor/ground", &full, 0., 0.045, "office-lining")?;
    for i in 1..floors {
        building.slab(
            &format!("floor/{i}"),
            &full,
            pitch * i as f64 - 0.17,
            0.17,
            BASE,
        )?;
    }
    let roof = if monitors.is_empty() {
        full
    } else {
        building.slab_profile(
            "northlight-apertures",
            footprint,
            None,
            monitors.iter().map(|m| m.aperture(front)),
        )?
    };
    building.slab("roof/deck", &roof, eave - 0.16, 0.16, ZINC)?;
    for (index, monitor) in monitors.iter().enumerate() {
        monitor.place(building, front, index, eave, height)?;
    }
    for edge in &footprint.edges {
        let street = edge.ring == 0 && edge.index == footprint.front;
        let count = (edge.span / spacing).round().max(1.) as usize;
        let width = edge.span / count as f64;
        let loading_at = |preferred: usize| {
            (0..count)
                .filter_map(|i| {
                    let center = (i as f64 + 0.5) * width;
                    let (rank, _) = footprint.approach.fit(
                        [center, center],
                        (width * 0.76).min(5.1),
                        center,
                        width,
                    )?;
                    Some((rank, std::cmp::Reverse(i.abs_diff(preferred)), i))
                })
                .max()
                .map(|(_, _, i)| i)
        };
        let loading = if street {
            [
                loading_at(count.saturating_sub(2)),
                (count >= 6).then(|| loading_at(1)).flatten(),
            ]
        } else {
            [None; 2]
        };
        let mut face = Face::new(building, edge, 2.15, pitch);
        for tier in 0..floors {
            let lower = tier as f64 * pitch;
            let top = ((tier + 1) as f64 * pitch).min(eave);
            let h = top - lower;
            let sill = lower + h * 0.71;
            let head = top - h.min(2.) * 0.12;
            for i in 0..count {
                let left = i as f64 * width;
                let right = left + width;
                let loading =
                    street && tier == 0 && sill > 2.48 && width > 3.6 && loading.contains(&Some(i));
                let key = format!("bay-{i}/{tier}");
                if loading {
                    loading_bay(&mut face, &key, left, right, sill)?;
                } else {
                    let plinth = lower + (h * 0.115).min(0.78);
                    face.opaque(&format!("{key}/plinth"), left, right, lower, plinth, BASE)?;
                    face.opaque(&format!("{key}/sheet"), left, right, plinth, sill, ZINC)?;
                    let seams = (width / 1.15).round().max(1.) as usize;
                    for j in 1..seams {
                        let x = left + width * j as f64 / seams as f64;
                        face.block(
                            &format!("{key}/fold-{j}"),
                            x - 0.018,
                            -0.038,
                            plinth,
                            0.036,
                            0.035,
                            sill - plinth,
                            ZINC,
                        )?;
                    }
                }
                face.glass(
                    &format!("{key}/clerestory"),
                    left,
                    right,
                    sill,
                    head,
                    0.062,
                    0.048,
                )?;
                face.block(
                    &format!("{key}/frame"),
                    left,
                    0.008,
                    sill,
                    width.min(0.09),
                    0.11,
                    head - sill,
                    STEEL,
                )?;
            }
            face.opaque(
                &format!("course-{tier}/fascia"),
                0.,
                edge.span,
                head,
                top,
                STEEL,
            )?;
            face.block(
                &format!("course-{tier}/sill"),
                0.,
                -0.023,
                sill - 0.055,
                edge.span,
                0.155,
                0.08,
                STEEL,
            )?;
        }
    }
    for i in 0..=bays {
        let x = (bay * i as f64).clamp(0.43, front.span - 0.43);
        let depth = Edge::strip_depth(x - 0.14, x + 0.14, &obstacles) - 0.45;
        if depth.is_finite() && depth > 2.5 {
            frame(
                building,
                front,
                i,
                x,
                depth,
                eave,
                (floors - 1) as f64 * pitch,
            )?;
        }
    }
    Ok(())
}

fn loading_bay(
    face: &mut Face<'_, '_, '_>,
    id: &str,
    left: f64,
    right: f64,
    sill: f64,
) -> Result<(), Diagnostic> {
    let w = right - left;
    let door = (w * 0.76).min(5.1);
    let a = left + (w - door) * 0.5;
    let top = (sill - 0.08).min(4.45);
    for (side, start, end) in [("left", left, a), ("right", a + door, right)] {
        face.opaque(&format!("{id}/{side}-jamb"), start, end, 0., sill, ZINC)?;
    }
    face.opaque(&format!("{id}/lintel"), a, a + door, top, sill, ZINC)?;
    face.block(
        &format!("{id}/rolling-door"),
        a,
        0.12,
        0.025,
        door,
        0.07,
        top - 0.025,
        "hall-oxide",
    )?;
    let courses = (top / 0.28).round().max(1.) as usize;
    for slat in 1..courses {
        face.block(
            &format!("{id}/door-fold-{slat}"),
            a,
            0.098,
            top * slat as f64 / courses as f64,
            door,
            0.026,
            0.03,
            "hall-oxide",
        )?;
    }
    for (side, x) in [("left", a), ("right", a + door - 0.09)] {
        face.block(
            &format!("{id}/{side}-guide"),
            x,
            -0.018,
            0.,
            0.09,
            0.19,
            top,
            STEEL,
        )?;
    }
    face.block(
        &format!("{id}/door-head"),
        a,
        -0.018,
        top - 0.075,
        door,
        0.19,
        0.09,
        STEEL,
    )
}

fn frame(
    b: &mut Building<'_, '_>,
    edge: &Edge,
    i: usize,
    x: f64,
    depth: f64,
    eave: f64,
    base: f64,
) -> Result<(), Diagnostic> {
    let id = format!("structure/frame-{i}");
    let top = eave - 0.16;
    let bottom = top - ((top - base) * 0.14).clamp(0.26, 0.78);
    let near = 0.38;
    let length = depth - near;
    for (key, y) in [("near", near), ("far", depth - 0.18)] {
        b.block(
            &format!("{id}/{key}-pier"),
            edge,
            [x - 0.10, y, 0.045],
            [0.20, 0.18, top - 0.045],
            STEEL,
        )?;
    }
    for (key, z) in [("top", top - 0.12), ("tie", bottom)] {
        b.block(
            &format!("{id}/{key}"),
            edge,
            [x - 0.085, near, z],
            [0.17, length, 0.12],
            STEEL,
        )?;
    }
    let panels = (length / 1.65).round().max(1.) as usize;
    let run = length / panels as f64;
    let rise = top - 0.12 - bottom;
    for j in 0..panels {
        let up = j % 2 == 0;
        let z = if up { bottom } else { bottom + rise };
        let slope = atan2(if up { rise } else { -rise }, run).to_degrees();
        b.solid(
            "box",
            &format!("{id}/web-{j}"),
            edge.at(x - 0.046, -(near + j as f64 * run), z),
            [slope, 0., edge.yaw()],
            [0.092, hypot(run, rise), 0.065],
            STEEL,
        )?;
    }
    Ok(())
}
