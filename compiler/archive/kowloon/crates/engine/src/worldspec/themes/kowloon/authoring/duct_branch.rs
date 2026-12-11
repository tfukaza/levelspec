//! The fitted ventilation branch between the main sheet and its angled terminal.

use super::super::items::duct_register::Frame;
use serde::Deserialize;
use std::f64::consts::PI;
use superspec_geometry::{
    V3,
    math::{add, cos, cross, dot, scale, sin, sub},
};
use superspec_model::instances::LocalMesh;

const WIDTH: f64 = 0.184;
const HEIGHT: f64 = 0.126;
const ANGLE: f64 = 72. * PI / 180.;
const RADIUS: f64 = 0.185;
pub const TERMINAL_SIZE: [f64; 2] = [0.3, 0.19];

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
struct Strip {
    start: f64,
    count: f64,
    span: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Atlas {
    strips: [Strip; 5],
    columns: f64,
    repeat: f64,
}

impl Atlas {
    fn validate(&self) -> Result<(), String> {
        if [self.columns, self.repeat]
            .into_iter()
            .any(|value| !value.is_finite() || value <= 0.)
            || self.strips.iter().any(|strip| {
                !strip.start.is_finite()
                    || strip.start < 0.
                    || !strip.count.is_finite()
                    || strip.count <= 0.
                    || !strip.span.is_finite()
                    || strip.span <= 0.
                    || strip.start + strip.count > self.columns
            })
        {
            return Err("Ventilation branch requires five complete metric atlas strips.".into());
        }
        Ok(())
    }

    fn uv(&self, strip: Strip, across: f64, station: f64) -> [f64; 2] {
        [
            (strip.start + across * strip.count) / self.columns,
            station / self.repeat,
        ]
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    frame: Frame,
    inlet: [f64; 2],
    ceiling: Option<f64>,
    atlas: Atlas,
}

pub struct Branch {
    pub outlet: Frame,
    pub mesh: LocalMesh,
}

/// Fit the fixed branch profiles to the owning sheet's opening. The packer
/// keeps the parent route, aperture cut, and finish assignments.
pub fn build(request: Request, cancelled: &dyn Fn() -> bool) -> Result<Branch, String> {
    if request
        .inlet
        .iter()
        .any(|value| !(0.05..=1.2).contains(value))
        || request.ceiling.is_some_and(|z| !z.is_finite())
    {
        return Err(
            "Ventilation branch requires bounded inlet dimensions and support height.".into(),
        );
    }
    request.frame.validate()?;
    request.atlas.validate()?;
    if cancelled() {
        return Err("Ventilation branch generation cancelled.".into());
    }
    let Frame {
        origin,
        across,
        up,
        outward,
    } = request.frame;
    let forward = unit(add(outward, scale(across, -0.32)))?;
    let lateral = unit(add(across, scale(outward, 0.32)))?;
    let neck = add(add(origin, scale(outward, 0.245)), scale(across, -0.038));
    let mut fixed = Assembly {
        mesh: LocalMesh {
            positions: Vec::new(),
            normals: Vec::new(),
            uvs: Vec::new(),
            colors: Vec::new(),
            indices: Vec::new(),
            tangents: Vec::new(),
            vertex_attributes: Default::default(),
        },
        atlas: &request.atlas,
    };
    let mut previous = Ring::new(neck, [WIDTH, HEIGHT], lateral, up);
    let mut station = fixed.span(
        Ring::new(origin, request.inlet, across, up),
        previous,
        0.,
        false,
    )?;
    fixed.collar(
        add(origin, scale(outward, 0.012)),
        [outward, across, up],
        request.inlet,
        0.024,
    )?;
    fixed.collar(neck, [forward, lateral, up], [WIDTH, HEIGHT], 0.02)?;
    let bend = add(neck, scale(forward, 0.83));
    let straight = Ring::new(bend, [WIDTH, HEIGHT], lateral, up);
    station = fixed.span(previous, straight, station, false)?;
    previous = straight;

    let mut end = bend;
    let mut terminal_up = up;
    for step in 1..=6 {
        let angle = ANGLE * f64::from(step) / 6.;
        end = add(
            add(bend, scale(forward, RADIUS * sin(angle))),
            scale(up, RADIUS * (cos(angle) - 1.)),
        );
        terminal_up = add(scale(up, cos(angle)), scale(forward, sin(angle)));
        let next = Ring::new(end, [WIDTH, HEIGHT], lateral, terminal_up);
        station = fixed.span(previous, next, station, false)?;
        previous = next;
    }
    let terminal_out = add(scale(forward, cos(ANGLE)), scale(up, -sin(ANGLE)));
    let mouth = add(end, scale(terminal_out, 0.12));
    fixed.span(
        previous,
        Ring::new(mouth, TERMINAL_SIZE, lateral, terminal_up),
        station,
        false,
    )?;

    let hang = add(neck, scale(forward, 0.57));
    fixed.collar(hang, [forward, lateral, up], [WIDTH, HEIGHT], 0.025)?;
    if let Some(top) = request.ceiling
        && top > hang[2] + HEIGHT / 2.
        && top - hang[2] < 1.25
    {
        for sign in [-1., 1.] {
            let base = add(
                add(hang, scale(lateral, sign * (WIDTH / 2. + 0.003))),
                scale(up, HEIGHT / 2.),
            );
            let ceiling = [base[0], base[1], top];
            fixed.span(
                Ring::new(base, [0.012, 0.017], lateral, forward),
                Ring::new(ceiling, [0.012, 0.017], lateral, forward),
                0.,
                false,
            )?;
            fixed.span(
                Ring::new(
                    add(ceiling, scale(up, -0.008)),
                    [0.036, 0.048],
                    lateral,
                    forward,
                ),
                Ring::new(ceiling, [0.036, 0.048], lateral, forward),
                0.,
                true,
            )?;
        }
    }
    if fixed
        .mesh
        .uvs
        .iter()
        .flatten()
        .any(|&value| !(value as f32).is_finite())
    {
        return Err("Ventilation branch atlas coordinates exceed the portable range.".into());
    }
    Ok(Branch {
        outlet: Frame {
            origin: mouth,
            across: lateral,
            up: terminal_up,
            outward: terminal_out,
        },
        mesh: fixed.mesh,
    })
}

#[derive(Clone, Copy)]
struct Ring {
    center: V3,
    corners: [V3; 4],
}

impl Ring {
    fn new(center: V3, [width, height]: [f64; 2], right: V3, vertical: V3) -> Self {
        let corners = [[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]].map(|[x, y]| {
            add(
                add(center, scale(right, x * width / 2.)),
                scale(vertical, y * height / 2.),
            )
        });
        Self { center, corners }
    }
}

struct Assembly<'a> {
    mesh: LocalMesh,
    atlas: &'a Atlas,
}

// The original atlas measures lengths in this operation order.
fn length(value: V3) -> f64 {
    dot(value, value).sqrt()
}

fn unit(value: V3) -> Result<V3, String> {
    let len = length(value);
    if !len.is_finite() || len == 0. {
        return Err("The ventilation branch frame produces a degenerate direction.".into());
    }
    Ok(scale(value, 1. / len))
}

impl Assembly<'_> {
    fn span(&mut self, a: Ring, b: Ring, station: f64, trim: bool) -> Result<f64, String> {
        let end = station + length(sub(a.center, b.center));
        for side in 0..4 {
            let next = (side + 1) % 4;
            let strip = self.atlas.strips[if trim { 4 } else { side }];
            let p = [
                a.corners[side],
                a.corners[next],
                b.corners[next],
                b.corners[side],
            ];
            let outward = sub(add(p[0], scale(sub(p[1], p[0]), 0.5)), a.center);
            let front = length(sub(p[0], p[1]));
            let uv = if trim {
                [
                    [0., 0.],
                    [0., front],
                    [1., length(sub(p[2], p[3]))],
                    [1., 0.],
                ]
            } else {
                let end_across = 0.06 + (front / strip.span).min(0.9);
                [
                    [0.06, station],
                    [end_across, station],
                    [end_across, end],
                    [0.06, end],
                ]
            }
            .map(|[across, station]| self.atlas.uv(strip, across, station));
            self.quad(p, uv, outward)?;
        }
        Ok(end)
    }

    fn collar(
        &mut self,
        center: V3,
        [axis, right, vertical]: [V3; 3],
        size: [f64; 2],
        thick: f64,
    ) -> Result<(), String> {
        let a = add(center, scale(axis, -thick / 2.));
        let b = add(center, scale(axis, thick / 2.));
        let raised = size.map(|value| value + 0.017);
        let profiles = [
            (a, size),
            (add(a, scale(axis, 0.002)), raised),
            (add(b, scale(axis, -0.002)), raised),
            (b, size),
        ]
        .map(|(center, size)| Ring::new(center, size, right, vertical));
        for pair in profiles.windows(2) {
            self.span(pair[0], pair[1], 0., true)?;
        }
        Ok(())
    }

    fn quad(&mut self, points: [V3; 4], uv: [[f64; 2]; 4], outward: V3) -> Result<(), String> {
        let normal = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])))?;
        let facing = dot(normal, outward);
        let order = if facing > 0. {
            [0, 1, 2, 0, 2, 3]
        } else {
            [0, 2, 1, 0, 3, 2]
        };
        let normal = if facing < 0. {
            scale(normal, -1.)
        } else {
            normal
        };
        let first = self.mesh.positions.len() as u32;
        self.mesh.positions.extend(order.map(|i| points[i]));
        self.mesh.normals.extend([normal; 6]);
        self.mesh.uvs.extend(order.map(|i| uv[i]));
        self.mesh.indices.extend(first..first + 6);
        Ok(())
    }
}
