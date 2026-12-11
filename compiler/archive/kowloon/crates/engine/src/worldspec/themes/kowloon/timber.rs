//! Board-local atlas charts and contact wear. Geometry stays on the original member surfaces.
#![allow(clippy::too_many_arguments)]
use super::{
    mesh::{Mesh, rounded},
    pen::{Pen, Tint},
};
use crate::materialspec::finishes::{
    timber::{Board, Settings, brightness, chart, intervals, seed_key, split_at, wear, worn_color},
    wall::finish_seed,
};
use superspec_geometry::{
    Matrix, V3,
    math::{cross, dot, scale, sub},
};
use superspec_graphics::GraphicsDetail;

#[derive(Clone)]
pub(super) struct Timber {
    settings: Settings,
    board: Option<Board>,
}
fn seed(pen: &Pen, dimensions: &[f64]) -> Result<u32, String> {
    Ok(finish_seed(&seed_key(&pen.part, &pen.matrix, dimensions)?))
}
fn norm(vector: V3) -> V3 {
    let length = dot(vector, vector).sqrt();
    scale(vector, 1. / if length == 0. { 1. } else { length })
}

fn clip(mut points: Vec<[f64; 2]>, bounds: [f64; 4]) -> Vec<[f64; 2]> {
    for (axis, edge, sign) in [
        (0, bounds[0], 1.),
        (0, bounds[2], -1.),
        (1, bounds[1], 1.),
        (1, bounds[3], -1.),
    ] {
        let input = points;
        points = vec![];
        for i in 0..input.len() {
            let a = input[i];
            let b = input[(i + 1) % input.len()];
            let da = (a[axis] - edge) * sign;
            let db = (b[axis] - edge) * sign;
            if da >= 0. {
                points.push(a);
            }
            if (da >= 0.) != (db >= 0.) {
                points.push(std::array::from_fn(|i| {
                    a[i] + da / (da - db) * (b[i] - a[i])
                }));
            }
        }
    }
    points
}
impl Timber {
    pub(super) fn new(settings: Settings) -> Result<Self, String> {
        settings.validate()?;
        Ok(Self {
            settings,
            board: None,
        })
    }
    pub(super) fn derived(&self) -> Self {
        Self {
            settings: self.settings.clone(),
            board: None,
        }
    }
    pub(super) fn for_box(&self, pen: &Pen, low: V3, high: V3) -> Result<Self, String> {
        let mut along = 0;
        for i in 1..3 {
            if high[i] - low[i] > high[along] - low[along] {
                along = i;
            }
        }
        let mut value = self.clone();
        value.board = Some(Board {
            low,
            high,
            along,
            seed: seed(pen, &[low, high].concat())?,
        });
        Ok(value)
    }
    pub(super) fn face(
        &self,
        pen: &Pen,
        mesh: &mut Mesh<'_>,
        slot: &str,
        points: &[V3],
        hint: V3,
        tint: &Tint<'_>,
        repeat: f64,
        uv: Option<&[[f64; 2]]>,
        normals: Option<&[V3]>,
    ) -> Result<(), String> {
        if points.len() < 3
            || points.len() > 4096
            || !repeat.is_finite()
            || matches!(tint,Tint::Color(color) if color.iter().any(|v|!v.is_finite()))
            || points.iter().flatten().chain(&hint).any(|v| !v.is_finite())
        {
            return Err("Invalid timber face.".into());
        }
        mesh.check_work(0)?;
        let wood = self.settings.slots.iter().any(|s| s == slot);
        if wood && !self.settings.textured {
            return pen.face_raw(
                mesh,
                "shop-timber",
                points,
                hint,
                tint,
                self.settings.atlas_repeat,
                uv,
                normals,
            );
        }
        let minimum: V3 =
            std::array::from_fn(|i| points.iter().map(|p| p[i]).fold(f64::INFINITY, f64::min));
        let extent: V3 = std::array::from_fn(|i| {
            points
                .iter()
                .map(|p| p[i])
                .fold(f64::NEG_INFINITY, f64::max)
                - minimum[i]
        });
        let axes: Vec<_> = (0..3).filter(|i| extent[*i] > 1e-8).collect();
        if !wood
            || matches!(tint, Tint::Field(_))
            || axes.len() != 2
            || uv.is_some()
            || normals.is_some()
        {
            return pen.face_raw(
                mesh,
                if wood { "timber" } else { slot },
                points,
                hint,
                tint,
                if wood {
                    self.settings.timber_repeat
                } else {
                    repeat
                },
                uv,
                normals,
            );
        }
        let chart = chart(
            &self.settings,
            self.board.as_ref(),
            minimum,
            extent,
            &axes,
            norm(hint),
            || seed(pen, &[minimum, extent].concat()),
        )?;
        // Worn edge strips are a few millimetres wide and split along the board. Very Low
        // draws the board whole. Low keeps one strip per worn edge so its lighter tint still
        // reads: widened to a readable width (the strips of a narrow board meet in its
        // middle) and left whole along the board.
        let detail = mesh.graphics_detail();
        let wear = match detail {
            GraphicsDetail::Full | GraphicsDetail::Ultra => {
                wear(&self.settings, self.board.as_ref(), norm(hint))
            }
            GraphicsDetail::Low => {
                wear(&self.settings, self.board.as_ref(), norm(hint)).map(|mut wear| {
                    let board = self.board.as_ref().expect("a worn face has a board");
                    let room = (board.high[wear.across] - board.low[wear.across])
                        / wear.edges.len() as f64;
                    wear.width = detail.readable(wear.width).min(room).max(wear.width);
                    wear
                })
            }
            GraphicsDetail::VeryLow => None,
        };
        let cuts: Vec<_> = wear
            .as_ref()
            .map(|w| {
                w.edges
                    .iter()
                    .flat_map(|edge| [edge - w.width, edge + w.width])
                    .map(|p| p * chart.sign + chart.offset)
                    .collect()
            })
            .unwrap_or_default();
        let field_width = (256. - 8. - 1.) / 494.;
        let u_ends = [minimum[chart.u], minimum[chart.u] + extent[chart.u]]
            .map(|v| v * chart.sign + chart.offset);
        let v0 = minimum[chart.v] - chart.origin;
        let Tint::Color(tint) = tint else {
            unreachable!()
        };
        let brightness = brightness(*tint);
        for [u0, u1, u_origin] in intervals(
            u_ends[0].min(u_ends[1]),
            u_ends[0].max(u_ends[1]),
            field_width,
        )? {
            mesh.spend_work(1)?;
            let band = rounded(u_origin / field_width, 1.);
            let variant = if chart.vary_across {
                (chart.variant as i64 + band as i64).rem_euclid(4) as usize
            } else {
                chart.variant
            };
            let region_height = if variant < 4 { 1536. } else { 256. };
            let region_x = (variant % 4) as f64 * 256.;
            let region_y = if variant < 4 { 0. } else { 1536. };
            let field_length = (region_height - 8. - 1.) / 494.;
            let crop_seed = if chart.vary_across {
                finish_seed(&format!(
                    "{}/{}",
                    chart.seed,
                    ryu_js::Buffer::new().format(band)
                ))
            } else {
                chart.seed
            };
            let phase = (crop_seed % 10001) as f64 / 10001. * (field_length - chart.span).max(0.);
            for [v_low, v_high, v_origin] in
                intervals(v0 + phase, v0 + phase + extent[chart.v], field_length)?
            {
                for [u_low, u_high] in split_at(u0, u1, &cuts) {
                    let across = ((u_low + u_high) / 2. - chart.offset) / chart.sign;
                    let worn = wear
                        .as_ref()
                        .is_some_and(|w| w.edges.iter().any(|e| (across - e).abs() < w.width));
                    let along = if worn && !detail.reduced() {
                        intervals(v_low - phase, v_high - phase, 0.22)?
                            .into_iter()
                            .map(|[a, b, _]| [a + phase, b + phase])
                            .collect()
                    } else {
                        vec![[v_low, v_high]]
                    };
                    for [low, high] in along {
                        // Four clip boundaries scan the polygon even when the cell emits nothing.
                        // Charge before collecting, so empty cells cannot evade the work limit.
                        mesh.spend_work(points.len() * 4 + 16)?;
                        let corners = clip(
                            points
                                .iter()
                                .map(|p| {
                                    [
                                        p[chart.u] * chart.sign + chart.offset,
                                        p[chart.v] - chart.origin + phase,
                                    ]
                                })
                                .collect(),
                            [u_low, low, u_high, high],
                        );
                        if corners.len() < 3 {
                            continue;
                        }
                        let positions: Vec<_> = corners
                            .iter()
                            .map(|[u, v]| {
                                let mut p = minimum;
                                p[chart.u] = (u - chart.offset) / chart.sign;
                                p[chart.v] = v - phase + chart.origin;
                                p
                            })
                            .collect();
                        let coordinates: Vec<_> = corners
                            .iter()
                            .map(|[u, v]| {
                                [
                                    (region_x + 4. + 0.5 + (u - u_origin) * 494.) / 1024.,
                                    1. - (region_y + region_height
                                        - 4.
                                        - 0.5
                                        - (v - v_origin) * 494.)
                                        / 1792.,
                                ]
                            })
                            .collect();
                        let worn_tint = |p: V3| -> Result<V3, String> {
                            let w = wear.as_ref().unwrap();
                            let board = self.board.as_ref().unwrap();
                            Ok(worn_color(w, board, p, brightness, detail.reduced()))
                        };
                        let color = if worn && self.board.is_some() {
                            Tint::Field(&worn_tint)
                        } else {
                            Tint::Color([brightness / 2.; 3])
                        };
                        pen.face_raw(
                            mesh,
                            "shop-timber",
                            &positions,
                            hint,
                            &color,
                            repeat,
                            Some(&coordinates),
                            None,
                        )?;
                    }
                }
            }
        }
        Ok(())
    }
    pub(super) fn beveled_bar(
        &self,
        pen: &Pen,
        mesh: &mut Mesh<'_>,
        slot: &str,
        a: V3,
        b: V3,
        side: V3,
        width: f64,
        depth: f64,
        bevel: f64,
        tint: &Tint<'_>,
        repeat: f64,
    ) -> Result<(), String> {
        let delta = sub(b, a);
        let length = dot(delta, delta).sqrt();
        if a.iter()
            .chain(&b)
            .chain(&side)
            .chain([&width, &depth, &bevel])
            .any(|v| !v.is_finite())
            || length < 1e-6
            || width <= 0.
            || depth <= 0.
            || bevel < 0.
            || (dot(side, side).sqrt() - 1.).abs() > 1e-5
            || (dot(side, delta) / length).abs() > 1e-5
        {
            return pen.beveled_bar_raw(mesh, slot, a, b, side, width, depth, bevel, tint, repeat);
        }
        let axis = scale(delta, 1. / length);
        let other = norm(cross(axis, side));
        let frame = Matrix([side, other, axis, a]);
        let mut style = self.derived();
        style.settings.face_grain_axis = Some(2);
        if let Some(w) = &mut style.settings.front_wear {
            w.direction = Some(norm(
                frame
                    .inverse()?
                    .direction(w.direction.unwrap_or([0., -1., 0.])),
            ));
        }
        style.board = Some(Board {
            low: [-width / 2., -depth / 2., 0.],
            high: [width / 2., depth / 2., length],
            along: 2,
            seed: seed(pen, &[a.as_slice(), b.as_slice(), &[width, depth]].concat())?,
        });
        let mut local = pen.clone();
        local.matrix = pen.matrix.then(frame);
        local.timber = Some(style);
        let mapped = |p| tint.at(frame.point(p));
        let local_tint = match tint {
            Tint::Color(color) => Tint::Color(*color),
            Tint::Field(_) => Tint::Field(&mapped),
        };
        local.beveled_bar_raw(
            mesh,
            slot,
            [0.; 3],
            [0., 0., length],
            [1., 0., 0.],
            width,
            depth,
            bevel,
            &local_tint,
            repeat,
        )
    }
}
