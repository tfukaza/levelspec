//! Fit inspection stations to straight pipe runs and unobstructed supporting walls.
use super::super::items::maintenance_surface::hardware_fits;
use serde::{Deserialize, Serialize};
use std::{cmp::Ordering, f64::consts::FRAC_PI_2};
use superspec_geometry::{
    V3,
    math::{add, dot, length, scale, sub},
};

#[derive(Deserialize)]
pub struct Layout {
    walls: Vec<Wall>,
    pipes: Vec<Pipe>,
    cabinets: Vec<Cabinet>,
}

#[derive(Deserialize)]
struct Wall {
    id: String,
    low: V3,
    high: V3,
}

#[derive(Deserialize)]
struct Pipe {
    id: String,
    points: Vec<V3>,
    supports: Vec<V3>,
    radius: f64,
}

#[derive(Deserialize)]
struct Cabinet {
    position: V3,
    normal: V3,
}

#[derive(Serialize)]
pub struct Station<'a> {
    host: &'a str,
    pipe: &'a str,
    center: V3,
    ink: V3,
    normal: V3,
    right: V3,
    reach: f64,
    radius: f64,
}

/// Distance to the nearest fixture in a regular run, including its two endpoints.
fn clearance(spot: f64, start: f64, end: f64, spacing: f64, origin: f64) -> f64 {
    let first = ((start - origin) / spacing).ceil();
    let last = ((end - origin) / spacing).floor();
    if last < first {
        return f64::INFINITY;
    }
    let nearest = ((spot - origin) / spacing).round().clamp(first, last);
    (spot - (origin + nearest * spacing)).abs()
}

pub fn stations(layout: &Layout) -> Result<Vec<Station<'_>>, String> {
    let mut candidates = Vec::new();
    for pipe in &layout.pipes {
        if pipe.supports.len() >= pipe.points.len() || !pipe.radius.is_finite() || pipe.radius <= 0.
        {
            return Err(format!(
                "{}: invalid maintenance pipe route or supports.",
                pipe.id
            ));
        }
        let bend = pipe.radius * 2.5;
        let mut developed = 0.;
        for (i, (&offset, points)) in pipe.supports.iter().zip(pipe.points.windows(2)).enumerate() {
            let a = points[0];
            let b = points[1];
            let delta = sub(b, a);
            let distance = length(delta);
            let lead = if i > 0 { bend } else { 0. };
            let trailing = i + 2 < pipe.points.len();
            let straight = distance - lead - if trailing { bend } else { 0. };
            let start = developed + lead;
            developed += distance
                - if trailing {
                    (2. - FRAC_PI_2) * bend
                } else {
                    0.
                };
            let reach = length(offset);
            if delta[2].abs() < 1.25
                || delta[0].hypot(delta[1]) > 0.001
                || !hardware_fits(pipe.radius, reach)
                || offset[2].abs() > 0.001
                || straight <= 0.36
            {
                continue;
            }
            let normal = offset.map(|value| -value / reach);
            let right = [-normal[1], normal[0], 0.];
            let axis = usize::from(normal[0].abs() <= 0.999);
            let along = 1 - axis;
            let wall_point = add(a, offset);
            let Some(wall) = layout.walls.iter().find(|wall| {
                let face = if normal[axis] > 0. {
                    wall.high
                } else {
                    wall.low
                };
                (face[axis] - wall_point[axis]).abs() < 0.002
                    && wall_point[along] > wall.low[along]
                    && wall_point[along] < wall.high[along]
                    && a[2].min(b[2]) >= wall.low[2] - 0.002
                    && a[2].max(b[2]) <= wall.high[2] + 0.002
            }) else {
                continue;
            };
            // Native pipe sleeves follow the developed run. Its support feet are centered on each straight.
            let mount_spacing = straight / (straight / 1.8).ceil();
            let Some(seat) = [0.33, 0.65, 0.24, 0.74, 0.43]
                .into_iter()
                .map(|fraction| fraction * straight)
                .find(|&seat| {
                    seat > 0.18
                        && seat < straight - 0.18
                        && clearance(seat, 0., straight, mount_spacing, mount_spacing / 2.) > 0.16
                        && clearance(start + seat, start, start + straight, 1.35, 0.) > 0.16
                })
            else {
                continue;
            };
            let center = [a[0], a[1], a[2] + delta[2].signum() * (seat + lead)];
            let surface = add(center, offset);
            for side in [1., -1.] {
                let ink = add(add(surface, scale(right, side * 0.43)), [0., 0., 0.1]);
                if ink[along] - 0.32 < wall.low[along] + 0.035
                    || ink[along] + 0.32 > wall.high[along] - 0.035
                    || ink[2] - 0.28 < wall.low[2]
                    || ink[2] + 0.18 > wall.high[2]
                {
                    continue;
                }
                let blocked = layout.cabinets.iter().any(|cabinet| {
                    dot(normal, cabinet.normal) > 0.99
                        && dot(sub(cabinet.position, surface), normal).abs() < 0.04
                        && (cabinet.position[along] - ink[along]).abs() < 0.87
                        && ink[2] - 0.28 < cabinet.position[2] + 1.09
                        && ink[2] + 0.18 > cabinet.position[2] - 0.48
                });
                if !blocked {
                    candidates.push(Station {
                        host: &wall.id,
                        pipe: &pipe.id,
                        center,
                        ink,
                        normal,
                        right,
                        reach,
                        radius: pipe.radius,
                    });
                    break;
                }
            }
        }
    }
    candidates.sort_by(|a, b| {
        b.normal[0]
            .partial_cmp(&a.normal[0])
            .unwrap_or(Ordering::Equal)
            .then_with(|| {
                b.center[1]
                    .partial_cmp(&a.center[1])
                    .unwrap_or(Ordering::Equal)
            })
            .then_with(|| a.pipe.cmp(b.pipe))
    });
    let mut selected: Vec<Station> = Vec::with_capacity(2);
    for candidate in candidates {
        if selected.iter().any(|prior| {
            prior.pipe == candidate.pipe
                || dot(prior.normal, candidate.normal).abs() > 0.95
                || length(sub(prior.center, candidate.center)) < 3.
        }) {
            continue;
        }
        selected.push(candidate);
        if selected.len() == 2 {
            break;
        }
    }
    Ok(selected)
}
