//! Ultra roof equipment arranged on the ItemSpec roof's largest usable deck.
use super::{Arguments, binding, draw, kit, on, room_pen};
use crate::itemspec::definition::{NativeOutput, Values};
use crate::materialspec::color::shade;
use crate::worldspec::themes::kowloon::{
    balcony_props::{self, Plant},
    fixture::Fixture,
    household,
    roof_access::{self, Plot},
    rooftop::{self, Aerial},
    shop::wares,
};
use std::f64::consts::TAU;
use superspec_geometry::{
    V3,
    math::{cos, sin},
};
use superspec_types::color::srgb;
use superspec_types::rng::SeededRng;

struct Deck {
    width: f64,
    depth: f64,
    reserved: Vec<Plot>,
}

fn plot([x, y]: [f64; 2], [width, depth]: [f64; 2]) -> Plot {
    Plot {
        x0: x - width / 2.,
        x1: x + width / 2.,
        y0: y - depth / 2.,
        y1: y + depth / 2.,
    }
}

impl Deck {
    fn claim<const N: usize>(&mut self, candidates: [[f64; 2]; N], size: [f64; 2]) -> Option<Plot> {
        let available = plot([0., 0.], [self.width - 0.24, self.depth - 0.24]);
        let placed = candidates.map(|at| plot(at, size)).into_iter().find(|p| {
            p.x0 >= available.x0
                && p.x1 <= available.x1
                && p.y0 >= available.y0
                && p.y1 <= available.y1
                && self.reserved.iter().all(|q| {
                    p.x0 >= q.x1 + 0.16
                        || p.x1 <= q.x0 - 0.16
                        || p.y0 >= q.y1 + 0.16
                        || p.y1 <= q.y0 - 0.16
                })
        })?;
        self.reserved.push(placed);
        Some(placed)
    }
}

fn aerials(
    d: &mut Fixture<'_, '_>,
    deck: &mut Deck,
    count: usize,
    height: f64,
    shape: Aerial,
    key: &str,
) -> Result<(), String> {
    if count == 0 {
        return Ok(());
    }
    let stock = kit(key, 1, 0.)?;
    let mut rng = SeededRng::from_text(&format!("{key}/aerials"));
    let side = if rng.chance(0.5) { 1. } else { -1. };
    let palette = srgb("#77756c");
    let spread = shape.spread;
    for cluster in 0..count.div_ceil(2) {
        let edge = if cluster % 2 == 0 { -1. } else { 1. };
        let end = side * edge * deck.width * 0.23;
        let row = edge * (deck.depth / 2. - (spread + 0.44).max(0.9));
        let locations = [[end, row], [-end, row], [end, -row], [-end, -row], [0., 0.]];
        let wanted = (count - cluster * 2).min(2);
        let mut pair = wanted == 2;
        let single_width = spread * 2. + 0.14;
        let pair_width = single_width + 1.1;
        let group = if pair {
            deck.claim(locations, [pair_width, single_width + 0.4])
        } else {
            None
        }
        .or_else(|| {
            pair = false;
            deck.claim(locations, [single_width, single_width])
        });
        let Some(group) = group else {
            break;
        };
        let x = (group.x0 + group.x1) / 2.;
        let y = (group.y0 + group.y1) / 2.;
        for i in 0..=usize::from(pair) {
            let offset = if pair { i as f64 - 0.5 } else { 0. };
            let foot = [x + offset * 1.1, y + offset * 0.4, 0.];
            let scale = rng.float(0.76, 1.12) * if i == 0 { 1. } else { 0.81 };
            let mast = (height * scale + if i == 0 && pair { 0.65 } else { 0. }).clamp(0.9, 10.);
            let small = i != 0 || rng.chance(0.27);
            let shape = Aerial {
                size: (shape.size * if small { 0.72 } else { 1.23 }).clamp(0.5, 3.),
                stays: if i == 0 && mast > 1.7 && rng.chance(0.54) {
                    shape.stays
                } else {
                    0
                },
                bearing: rng.float(0., TAU),
                elements: if small {
                    rng.integer(3, 5)
                } else {
                    rng.integer(6, 9)
                },
                ..shape
            };
            rooftop::aerial_with(d, foot, mast, &mut rng, &stock, &shape)?;
            d.drum("metal", foot, 0.10, 0.04, palette, 8)?;
            let [x, y, _] = foot;
            // A drip loop at the deck and a cable lead from the feed along the mast.
            d.tube(
                "cable",
                &[
                    [x + 0.023, y, mast - 0.12],
                    [x + 0.029, y + 0.012, mast - 0.23],
                    [x + 0.032, y, 0.22],
                    [x + 0.085, y - 0.045, 0.08],
                    [x + 0.15, y - 0.085, 0.045],
                    [x + 0.20, y - 0.14, 0.085],
                    [x + 0.15, y - 0.18, 0.09],
                    [x + 0.1, y - 0.21, 0.045],
                    [x + 0.1, y - 0.31, 0.025],
                ],
                0.009,
                srgb("#393632"),
                6,
            )?;
        }
    }
    Ok(())
}

fn dish(d: &mut Fixture<'_, '_>, [x, y]: [f64; 2], yaw: f64) -> Result<(), String> {
    let [c, s] = [cos(yaw), sin(yaw)];
    let normal = [c * 0.90, s * 0.90, 0.436];
    let right = [-s, c, 0.];
    let up = [-c * 0.436, -s * 0.436, 0.90];
    let center = [x, y, 1.14];
    let dish_color = srgb("#c3c5bd");
    let frame = srgb("#7a7e74");
    let surface = |r: f64, phase: f64| -> V3 {
        let angle = phase * TAU / 20.;
        std::array::from_fn(|axis| {
            center[axis]
                + r * (cos(angle) * right[axis] + sin(angle) * up[axis] * 1.12)
                + normal[axis] * 0.09 * (r / 0.34).powi(2)
        })
    };
    d.drum("metal", [x, y, 0.], 0.14, 0.07, frame, 10)?;
    d.bar("metal", [x, y, 0.], center, 0.042, frame)?;
    for station in 0..20 {
        let i = station as f64;
        let inner = [surface(0.17, i), surface(0.17, i + 1.)];
        d.sheet(
            "sheet",
            &[center, inner[0], inner[1]],
            shade(dish_color, 1.03),
        )?;
        d.sheet(
            "sheet",
            &[inner[0], surface(0.34, i), surface(0.34, i + 1.), inner[1]],
            dish_color,
        )?;
    }
    let feed = [
        x + normal[0] * 0.40,
        y + normal[1] * 0.40,
        center[2] + 0.035,
    ];
    d.bar("metal", surface(0.28, 15.), feed, 0.023, frame)?;
    d.bar(
        "paint",
        feed,
        [feed[0] - 0.09 * c, feed[1] - 0.09 * s, feed[2] + 0.035],
        0.055,
        srgb("#d5d1c4"),
    )
}

fn hose(d: &mut Fixture<'_, '_>, [x, y]: [f64; 2]) -> Result<(), String> {
    let mut looped: Vec<_> = (0..=44)
        .map(|i| {
            let t = i as f64 / 44.;
            let r = 0.11 + t * 0.055;
            let a = t * TAU * 2.2;
            [x + r * cos(a), y + r * sin(a), 0.026 + t * 0.016]
        })
        .collect();
    looped.extend([[x + 0.2, y + 0.25, 0.027], [x + 0.31, y + 0.18, 0.027]]);
    d.tube("paint", &looped, 0.012, srgb("#5d7969"), 7)?;
    d.bar(
        "metal",
        looped[looped.len() - 1],
        [x + 0.35, y + 0.15, 0.033],
        0.028,
        srgb("#9c8156"),
    )
}

fn shade_roof(d: &mut Fixture<'_, '_>, p: Plot, rng: &mut SeededRng) -> Result<(), String> {
    let steel = srgb("#68665a");
    let sheet = srgb(rng.pick(&["#677c78", "#96968a", "#947065"]));
    let high = 2.1;
    let low = 1.78;
    for x in [p.x0 + 0.11, p.x1 - 0.11] {
        for (y, z) in [(p.y0 + 0.1, high - 0.045), (p.y1 - 0.1, low - 0.025)] {
            d.bar("metal", [x, y, 0.], [x, y, z], 0.047, steel)?;
        }
        d.bar(
            "metal",
            [x, p.y0, high - 0.04],
            [x, p.y1, low - 0.04],
            0.04,
            steel,
        )?;
    }
    for (y, z) in [(p.y0 + 0.10, high - 0.045), (p.y1 - 0.10, low - 0.025)] {
        d.bar("metal", [p.x0, y, z], [p.x1, y, z], 0.04, steel)?;
    }
    let ribs = 14;
    for i in 0..ribs * 4 {
        let edge = |k: usize| {
            let x = p.x0 + (p.x1 - p.x0) * k as f64 / (ribs * 4) as f64;
            let rise = [0., 0.028, 0.028, 0.][k % 4];
            [[x, p.y0, high + rise], [x, p.y1, low + rise]]
        };
        let [a, b] = edge(i);
        let [c, e] = edge(i + 1);
        let tint = shade(
            sheet,
            [0.86, 1.12, 0.81, 0.93][i % 4] * rng.float(0.96, 1.04),
        );
        d.sheet("sheet", &[a, c, e, b], tint)?;
    }
    let x = p.x0 + 0.31;
    let y = p.y0 + 0.34;
    d.cuboid(
        "clutter",
        [x, y, 0.],
        [x + 0.66, y + 0.38, 0.12],
        srgb("#6c7676"),
        "d",
    )?;
    d.cuboid(
        "paint",
        [x + 0.02, y + 0.02, 0.11],
        [x + 0.60, y + 0.28, 0.15],
        srgb("#42616b"),
        "d",
    )?;
    d.cuboid(
        "clutter",
        [x + 0.42, y + 0.06, 0.15],
        [x + 0.58, y + 0.15, 0.20],
        srgb("#a59885"),
        "d",
    )
}

pub(super) fn ultra_roof(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let width = a.bounded("width", 9., 1.8..=10_000.)?;
    let depth = a.bounded("depth", 7., 1.8..=10_000.)?;
    let roof_kit = a.boolean("roofKit", true)?;
    let tank = a.boolean("hasTank", false)?;
    let tank_radius = a.bounded("tankRadius", 0.62, 0.3..=1.5)?;
    let count = a.integer("aerials", 2, 0..=8)?;
    let height = a.bounded("aerialHeight", 2.4, 0.9..=9.)?;
    let size = a.bounded("aerialSize", 1.3, 0.5..=3.)?;
    let stays = a.integer("aerialStays", 3, 0..=4)?;
    let parapet = a.bounded("parapet", 0.65, 0. ..=3.)?;
    let clutter = a.bounded("clutter", 0.45, 0. ..=1.)?;
    let paint = a.color("paint", "#a9c4a8")?;
    let key = a.seed()?;
    a.finish()?;
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, room_pen("ultra-roof", [0.; 3])?)?;
        let mut deck = Deck {
            width,
            depth,
            reserved: vec![],
        };
        // Reserve the tank's actual location and its access ladder, owned by the adjoining ItemSpec part.
        if tank {
            let span = 2. * tank_radius + 0.96;
            deck.reserved.push(plot(
                [(width + 0.4) * 0.12, -(depth + 0.4) * 0.06],
                [span; 2],
            ));
        }
        let mut rng = SeededRng::from_text(&format!("{key}/roof-uses"));
        let side = if rng.chance(0.5) { 1. } else { -1. };
        let front = -depth / 2.;
        if roof_kit
            && rng.chance(0.82)
            && let Some(mut p) = deck.claim(
                [
                    [side * width * 0.25, depth / 2. - 1.95],
                    [-side * width * 0.25, depth / 2. - 1.95],
                    [0., 0.],
                ],
                [2.32, 3.35],
            )
        {
            // The footprint includes the landing in front of the door and the coping overhang.
            p.x0 += 0.12;
            p.x1 -= 0.12;
            p.y0 += 1.0;
            p.y1 -= 0.12;
            roof_access::stair_hut(
                d,
                p,
                2.34,
                &roof_access::Settings {
                    weathering: super::weathering(&key, 64.),
                    wall: binding("wall"),
                    concrete: binding("concrete"),
                    wall_tint: paint,
                    lot_key: key.clone(),
                    masonry: None,
                },
            )?;
            if rng.chance(0.42) {
                wares::ladder(
                    d,
                    [p.x1 + 0.01, p.y1 - 0.48, 0.],
                    [p.x1 - 0.09, p.y1 - 0.48, 2.62],
                    0.41,
                    &mut rng,
                )?;
            }
        }
        if roof_kit {
            aerials(
                d,
                &mut deck,
                count,
                height,
                Aerial {
                    size,
                    stays,
                    spread: (width.min(depth) / 6.).clamp(0.24, 0.75),
                    mast: 0.048,
                    boom: 0.032,
                    element: 0.024,
                    stay: 0.013,
                    ..Aerial::default()
                },
                &key,
            )?;
            if rng.chance(0.23)
                && let Some(p) = deck.claim(
                    [
                        [side * width * 0.31, front + 0.76],
                        [-side * width * 0.31, front + 0.76],
                        [0., front + 1.0],
                    ],
                    [1.1; 2],
                )
            {
                dish(
                    d,
                    [(p.x0 + p.x1) / 2., (p.y0 + p.y1) / 2.],
                    rng.float(-2.5, -0.5),
                )?;
            }
        }
        if clutter > 0.
            && rng.chance(0.46 + clutter / 2.)
            && let Some(p) = deck.claim(
                [
                    [side * width * 0.2, front + 0.88],
                    [-side * width * 0.2, front + 0.88],
                    [0., depth / 2. - 0.88],
                ],
                [2.1, 1.15],
            )
        {
            let at = [(p.x0 + p.x1) / 2., (p.y0 + p.y1) / 2.];
            for (i, name) in [Plant::RubberPlant, Plant::SnakePlant, Plant::TrailingPothos]
                .into_iter()
                .enumerate()
            {
                let shift = (i as f64 - 1.) * 0.40;
                balcony_props::plant(
                    d,
                    name,
                    [at[0] + shift, at[1] - 0.17, 0.],
                    rng.float(0.90, 1.36),
                    rng.float(0., TAU),
                    true,
                )?;
            }
            hose(d, [at[0] - 0.64, at[1] + 0.11])?;
            wares::bucket(
                d,
                [at[0] + 0.68, at[1] + 0.29, 0.],
                0.16,
                0.25,
                srgb(rng.pick(&["#9b7968", "#536967", "#8c8f81"])),
            )?;
        }
        if clutter > 0.
            && rng.chance(0.32 + clutter / 3.)
            && let Some(p) = deck.claim(
                [
                    [0., front + 1.58],
                    [-side * width * 0.18, 0.],
                    [0., depth / 2. - 1.58],
                ],
                [2.9, 1.0],
            )
        {
            household::drying_lines_with(
                d,
                [p.x0 + 0.08, p.x1 - 0.08],
                (p.y0 + p.y1) / 2.,
                &mut rng,
                None,
                true,
                1.6,
            )?;
        }
        if clutter > 0.
            && rng.chance(0.32)
            && let Some(p) = deck.claim(
                [
                    [-side * width * 0.23, depth / 2. - 1.0],
                    [-side * width * 0.23, 0.],
                    [side * width * 0.23, depth / 2. - 1.0],
                ],
                [2.2, 1.6],
            )
        {
            shade_roof(d, p, &mut rng)?;
        }
        for i in 0..(clutter * 4.).round() as usize {
            let edge = if i % 2 == 0 { side } else { -side };
            let x = edge * (width / 2. - 0.4);
            let y = -depth / 2. + depth * (i as f64 + 0.8) / 4.8;
            if let Some(p) = deck.claim([[x, y], [-x, -y]], [0.34; 2]) {
                let [x, y] = [(p.x0 + p.x1) / 2., (p.y0 + p.y1) / 2.];
                let z = parapet + rng.float(0.15, 0.5);
                let zinc = shade(srgb("#7d7b74"), rng.float(0.65, 1.1));
                d.drum("metal", [x, y, 0.], 0.098, 0.04, zinc, 10)?;
                d.drum("metal", [x, y, 0.04], 0.054, z - 0.04, zinc, 10)?;
                d.drum("metal", [x, y, z], 0.092, 0.04, shade(zinc, 0.82), 10)?;
            }
        }
        Ok(())
    })
}
