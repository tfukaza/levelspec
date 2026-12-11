//! Circular centerline fillets shared by vehicular and pedestrian routes.
use super::*;
use superspec_geometry::math::{acos, cos, sin};

pub(super) const CURB_CHORD_ERROR: f64 = 0.002;

fn arc_steps(turn: f64, outer_radius: f64) -> usize {
    let angle_step = (std::f64::consts::PI / 90.)
        .min(2. * acos((1. - CURB_CHORD_ERROR / outer_radius).clamp(-1., 1.)));
    (turn.abs() / angle_step).ceil() as usize
}

pub(super) struct Bend {
    before: Front,
    after: Front,
    pub(super) turn: f64,
    tangent: f64,
}

impl Bend {
    pub(super) fn at(a: V3, b: V3, c: V3) -> Self {
        let before = Front::between(a, b);
        let after = Front::between(b, c);
        let turn = atan2(
            dot(normal(before.axis), after.axis),
            dot(before.axis, after.axis),
        );
        let half_turn = turn.abs() / 2.;
        let tangent = sin(half_turn) / cos(half_turn);
        Self {
            before,
            after,
            turn,
            tangent,
        }
    }

    pub(super) fn run(&self) -> f64 {
        self.before.span.min(self.after.span)
    }

    pub(super) fn radius_limit(&self, share: f64) -> f64 {
        self.run() * share / self.tangent
    }

    pub(super) fn sample(&self, radius: f64, half_width: f64, remaining: usize) -> Option<Vec<V3>> {
        let steps = arc_steps(self.turn, radius + half_width);
        if steps > remaining {
            return None;
        }
        let trim = radius * self.tangent;
        let enter = self.before.at(self.before.span - trim, 0.);
        let leave = self.after.at(trim, 0.);
        let center = add(
            enter,
            scale(normal(self.before.axis), radius * self.turn.signum()),
        );
        let spoke = sub(enter, center);
        let mut arc = Vec::with_capacity(steps + 1);
        arc.push(enter);
        arc.extend((1..steps).map(|i| {
            let angle = self.turn * i as f64 / steps as f64;
            add(
                center,
                add(scale(spoke, cos(angle)), scale(normal(spoke), sin(angle))),
            )
        }));
        arc.push(leave);
        Some(arc)
    }
}
