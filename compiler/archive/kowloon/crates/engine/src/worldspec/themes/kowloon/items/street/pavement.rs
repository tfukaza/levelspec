//! Paving, kerbs and the planted pedestrian avenue.
use super::super::{Arguments, draw, on, room_pen};
use super::{foot, square_foot, swept, swept_tinted};
use crate::itemspec::definition::{Feature, NativeOutput, Reach, Values};
use crate::materialspec::color::shade;
use crate::worldspec::themes::kowloon::{fixture::Fixture, molding::profiled_strip, pen::Tint};
use superspec_geometry::{V3, mesh::molding::Strip};
use superspec_types::{color::srgb, rng::SeededRng};

/// The stone tint pavements and avenues are shaded from: a near-neutral mid grey, so the
/// paving material bound over them decides their colour and the tints only vary it.
const PAVING: &str = "#8f8e8a";
/// The joint between paving and kerb stones, and how far a paving stone's top edge is
/// chamfered into it: together a fine band a step darker than the stone, a light drawn line
/// rather than a dark one.
const JOINT: f64 = 0.007;
const BEVEL: f64 = 0.0035;
/// How dark a stone's chamfer and sides, and the bed in the joints, are of its own tint.
const JOINT_SHADE: f64 = 0.78;

/// A paving stone over `[x0, y0, x1, y1]` (the joint already taken off), its top at `top`
/// and its foot in the bed at z = -0.04: the top face in `tint`, and a chamfer round it over
/// upright sides, both dark.
fn paving_stone(
    d: &mut Fixture<'_, '_>,
    [x0, y0, x1, y1]: [f64; 4],
    top: f64,
    tint: V3,
) -> Result<(), String> {
    let b = BEVEL.min((x1 - x0) / 4.).min((y1 - y0) / 4.);
    let dark = shade(tint, JOINT_SHADE);
    let outer = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    let inner = [
        [x0 + b, y0 + b],
        [x1 - b, y0 + b],
        [x1 - b, y1 - b],
        [x0 + b, y1 - b],
    ];
    d.face(
        "paving",
        &inner.map(|[x, y]| [x, y, top]),
        [0., 0., 1.],
        tint,
    )?;
    let outward = [[0., -1.], [1., 0.], [0., 1.], [-1., 0.]];
    for k in 0..4 {
        let (n, [ox, oy]) = ((k + 1) % 4, outward[k]);
        d.face(
            "paving",
            &[
                [outer[k][0], outer[k][1], top - b],
                [outer[n][0], outer[n][1], top - b],
                [inner[n][0], inner[n][1], top],
                [inner[k][0], inner[k][1], top],
            ],
            [ox, oy, 1.],
            dark,
        )?;
        d.face(
            "paving",
            &[
                [outer[k][0], outer[k][1], -0.04],
                [outer[n][0], outer[n][1], -0.04],
                [outer[n][0], outer[n][1], top - b],
                [outer[k][0], outer[k][1], top - b],
            ],
            [ox, oy, 0.],
            dark,
        )?;
    }
    Ok(())
}

/// `kowloon/pavement`: a raised pavement along a wall: seeded paving stones on a bed, a kerb
/// of longer stones along the road and an optional iron drain cover. Anchor: the wall's foot
/// at its start; the pavement runs along +X from `-before` to `length + after`, reaches
/// `depth` in front of the wall (-Y), its top at z = 0 and the road `height` below. Slots:
/// `paving`, `kerb`, `metal`. Parameters: `length` (m, 0.3–100, 6), `depth` (m, 0.4–10, 1.45),
/// `height` (m of kerb above the road, 0.02–0.5, 0.15), `stone` (m, paving stone size,
/// 0.2–2, 0.55), `before`, `after` (m the pavement continues past the wall's ends, 0–10, 0),
/// `drain` (true), `color` (#8f8e8a), `seed` (stone shades).
pub(in super::super) fn pavement(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let length = a.bounded("length", 6., 0.3..=100.)?;
    let depth = a.bounded("depth", 1.45, 0.4..=10.)?;
    let height = a.bounded("height", 0.15, 0.02..=0.5)?;
    let stone = a.bounded("stone", 0.55, 0.2..=2.)?;
    let before = a.bounded("before", 0., 0. ..=10.)?;
    let after = a.bounded("after", 0., 0. ..=10.)?;
    let drain = a.boolean("drain", true)?;
    // `manhole`: a cast iron cover in the paving (false).
    let manhole = a.boolean("manhole", false)?;
    let color = a.color("color", PAVING)?;
    let mut rng = a.rng()?;
    a.finish()?;
    let kerb = 0.14;
    let (x0, x1) = (-before, length + after);
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, room_pen("pavement", [0.; 3])?)?;
        // The bed shows in the joints between the stones.
        d.cuboid(
            "paving",
            [x0, -depth + kerb, -height],
            [x1, 0., -0.035],
            shade(color, JOINT_SHADE),
            "d",
        )?;
        let columns = ((x1 - x0) / stone).round().max(1.) as usize;
        let pitch = (x1 - x0) / columns as f64;
        let rows = ((depth - kerb) / stone).round().max(1.) as usize;
        let row = (depth - kerb) / rows as f64;
        let joint = JOINT;
        for r in 0..rows {
            // Alternate rows break joint by half a stone.
            let offset = if r % 2 == 1 { pitch / 2. } else { 0. };
            let mut left = x0;
            let mut c = 0;
            while left < x1 - 1e-6 {
                let right = if c == 0 && offset > 0. {
                    left + offset
                } else {
                    (left + pitch).min(x1)
                };
                let sink = rng.float(0., 0.006);
                let tint = shade(color, rng.float(0.7, 1.08));
                if right - left >= 3. * joint {
                    paving_stone(
                        d,
                        [
                            left + joint / 2.,
                            -((r + 1) as f64) * row + joint / 2.,
                            right - joint / 2.,
                            -(r as f64) * row - joint / 2.,
                        ],
                        -sink,
                        tint,
                    )?;
                }
                left = right;
                c += 1;
            }
        }
        let stones = ((x1 - x0) / (stone * 1.6)).round().max(1.) as usize;
        let long = (x1 - x0) / stones as f64;
        for i in 0..stones {
            let left = x0 + i as f64 * long;
            // A kerb stone with its road-side arris chamfered; its bed (edge 0) is not drawn.
            let (inner, top) = (-depth + kerb - joint / 2., -0.012);
            let arris = 0.02_f64.min((height + top) * 0.4);
            let repeat = d.repeat("kerb");
            profiled_strip(
                &d.pen,
                d.mesh,
                "kerb",
                &Strip {
                    span: [left + joint / 2., left + long - joint / 2.],
                    section: &[
                        [-depth, -height],
                        [inner, -height],
                        [inner, top],
                        [-depth + arris, top],
                        [-depth, top - arris],
                    ],
                    omitted_edges: &[0],
                    miters: [None; 2],
                    setback: 0.,
                },
                &Tint::Color(shade(color, rng.float(0.62, 0.92))),
                repeat,
            )?;
        }
        if manhole && length >= 2.4 && depth >= 1. {
            // A cast iron cover in its frame, ribbed, a third of the way along.
            let iron = srgb("#4a3b30");
            let (at, y) = (length * 0.3, -(depth - kerb) / 2.);
            d.cuboid(
                "metal",
                [at - 0.36, y - 0.3, 0.001],
                [at + 0.36, y + 0.3, 0.006],
                shade(iron, 0.7),
                "d",
            )?;
            for bar in 0..4 {
                let x = at - 0.295 + bar as f64 * 0.173;
                d.cuboid(
                    "metal",
                    [x, y - 0.25, 0.006],
                    [x + 0.07, y + 0.25, 0.018],
                    shade(iron, 1.2),
                    "d",
                )?;
            }
        }
        if drain && length >= 1.2 && depth >= 0.9 {
            let iron = srgb("#343632");
            let at = length - 0.75;
            let (y0, y1) = (-depth + kerb + 0.08, -depth + kerb + 0.6);
            // A cover of four heavy bars in its frame.
            d.cuboid("metal", [at, y0, 0.001], [at + 0.4, y1, 0.008], iron, "d")?;
            for bar in 0..4 {
                let y = y0 + 0.0535 + bar as f64 * 0.123;
                d.cuboid(
                    "metal",
                    [at + 0.03, y, 0.008],
                    [at + 0.37, y + 0.045, 0.02],
                    shade(iron, 1.3),
                    "d",
                )?;
            }
        }
        Ok(())
    })
}

/// `kowloon/pavement-corner`: the pavement round a rounded street corner, between the
/// pavements of its two streets: rings of paving stones that carry their rows on and an arc of
/// kerb stones, concentric with the corner. Anchor: the wall's foot where its round starts;
/// the wall leaves along +X and turns left by `turn` about an upright axis `radius` behind it
/// (+Y), and the pavement reaches `depth` outside it, its top at z = 0 and the road `height`
/// below. Slots: `paving`, `kerb`. Parameters: `radius` (m of the wall's round, 0.05–20,
/// 0.55), `turn` (degrees, 5–175, 90), `depth` (m, 0.4–10, 1.45), `height` (m of kerb above
/// the road, 0.02–0.5, 0.15), `stone` (m, paving stone size, 0.2–2, 0.55), `segments` (chords
/// of the whole turn, 4–48, 12), `color` (#8f8e8a), `seed` (stone shades).
pub(in super::super) fn pavement_corner(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let mut a = Arguments::new(name, values);
    let radius = a.bounded("radius", 0.55, 0.05..=20.)?;
    let turn = a.bounded("turn", 90., 5. ..=175.)?.to_radians();
    let depth = a.bounded("depth", 1.45, 0.4..=10.)?;
    let height = a.bounded("height", 0.15, 0.02..=0.5)?;
    let stone = a.bounded("stone", 0.55, 0.2..=2.)?;
    let segments = a.integer("segments", 12, 4..=48)?;
    let color = a.color("color", PAVING)?;
    let mut rng = a.rng()?;
    a.finish()?;
    let (kerb, joint) = (0.14, JOINT);
    // How many chords a span of the turn takes, so every arc is as round as the whole.
    let chords = |span: f64| ((span / turn * segments as f64).ceil() as usize).max(1);
    draw(cancelled, |mesh| {
        let d = &mut on(mesh, room_pen("pavement-corner", [0.; 3])?)?;
        // The bed shows in the joints between the stones.
        swept(
            d,
            "paving",
            radius,
            &[[radius + depth - kerb, -0.035], [radius * 0.9, -0.035]],
            [0., turn],
            segments,
            false,
            shade(color, JOINT_SHADE),
        )?;
        // The rows of the straight pavements run on as rings, each of its own count of stones.
        let rows = ((depth - kerb) / stone).round().max(1.) as usize;
        let row = (depth - kerb) / rows as f64;
        for r in 0..rows {
            let (inner, outer) = (radius + r as f64 * row, radius + (r + 1) as f64 * row);
            let middle = (inner + outer) / 2.;
            let count = (turn * middle / stone).round().max(1.) as usize;
            let (span, gap) = (turn / count as f64, joint / 2. / middle);
            for c in 0..count {
                let sink = rng.float(0., 0.006);
                let tint = shade(color, rng.float(0.7, 1.08));
                let (low, high) = (inner + joint / 2., outer - joint / 2.);
                // Chamfered into the joints along its rings, as the straight stones are.
                let (b, dark) = (BEVEL.min((high - low) / 4.), shade(tint, JOINT_SHADE));
                swept_tinted(
                    d,
                    "paving",
                    radius,
                    &[
                        [high, -0.04],
                        [high, -sink - b],
                        [high - b, -sink],
                        [low + b, -sink],
                        [low, -sink - b],
                        [low, -0.04],
                    ],
                    [c as f64 * span + gap, (c + 1) as f64 * span - gap],
                    chords(span),
                    true,
                    &[dark, dark, tint, dark, dark],
                )?;
            }
        }
        // Kerb stones with their road-side arris chamfered, as the straight kerb's.
        let edge = radius + depth;
        let stones = (turn * edge / (stone * 1.6)).round().max(1.) as usize;
        let (span, gap) = (turn / stones as f64, joint / 2. / edge);
        let (inner, top) = (edge - kerb + joint / 2., -0.012);
        let arris = 0.02_f64.min((height + top) * 0.4);
        for i in 0..stones {
            let tint = shade(color, rng.float(0.62, 0.92));
            swept(
                d,
                "kerb",
                radius,
                &[
                    [edge, -height],
                    [edge, top - arris],
                    [edge - arris, top],
                    [inner, top],
                    [inner, -height],
                ],
                [i as f64 * span + gap, (i + 1) as f64 * span - gap],
                chords(span),
                true,
                tint,
            )?;
        }
        Ok(())
    })
}

/// Kerb stones of `stone` length at most along `span` of a frame's X, their road face on
/// y = 0 (toward -Y), `kerb` deep and their top at -0.012 with the road-side arris
/// chamfered, as the pavement's kerb; the road is `height` below the paving's top.
#[allow(clippy::too_many_arguments)]
fn kerb_run(
    d: &mut Fixture<'_, '_>,
    span: [f64; 2],
    kerb: f64,
    height: f64,
    stone: f64,
    color: V3,
    rng: &mut SeededRng,
) -> Result<(), String> {
    let joint = JOINT;
    let stones = ((span[1] - span[0]) / stone).round().max(1.) as usize;
    let long = (span[1] - span[0]) / stones as f64;
    let (inner, top) = (kerb - joint / 2., -0.012);
    let arris = 0.02_f64.min((height + top) * 0.4);
    for i in 0..stones {
        let left = span[0] + i as f64 * long;
        let repeat = d.repeat("kerb");
        profiled_strip(
            &d.pen,
            d.mesh,
            "kerb",
            &Strip {
                span: [left + joint / 2., left + long - joint / 2.],
                section: &[
                    [0., -height],
                    [inner, -height],
                    [inner, top],
                    [arris, top],
                    [0., top - arris],
                ],
                omitted_edges: &[0],
                miters: [None; 2],
                setback: 0.,
            },
            &Tint::Color(shade(color, rng.float(0.62, 0.92))),
            repeat,
        )?;
    }
    Ok(())
}

/// `kowloon/pedestrian-avenue`: a paved street for people on foot, with a planted median down
/// its middle: courses of large slabs breaking joint (every `bands`th course a darker band) on
/// a bed, kerb stones where it meets the road, a raised planter of kerb stones round a bed of
/// soil (its top `soilDepth` below the planter's, for grass or a lawn laid over it), a linear
/// drain beside the planter on either side, backless benches against it and rows of bollards
/// across its open ends. Anchor: the start of its near side (a building's wall line, say);
/// it runs along +X for `length` and reaches `width` toward -Y, its top at z = 0 and the road
/// `height` below its open ends and far side. Slots: `paving`, `kerb`, `soil`, `metal`,
/// `timber`. Parameters: `length` (m, 2–80, 30), `width` (m, 2–40, 14), `height` (m, 0.05–0.5,
/// 0.12), `slab` (m along, 0.2–3, 0.9) and `course` (m across, 0.2–3, 0.6), `bands` (0–40, 5;
/// 0 none), `mouth`, `end` and `side` (kerbs at its start, end and far side, true),
/// `medianWidth` (m, 0 for none, 0.8–10, 2.4), `medianOffset` (m from the near side to the
/// median's middle, half the width), `medianStart` (m, 3) and `medianEnd` (m along, 3 m short
/// of the end), `planterKerb` (m, 0.08–0.6, 0.2), `planterRise` (m above the paving,
/// 0.05–1, 0.3), `soilDepth` (m below the planter's top, 0.02–1, 0.14), `drains` (true),
/// `bollardSpacing` (m, 0 for none, 0.6–10, 1.6) and `bollardColor` (#3d403b), `benches`
/// (pairs, 0–40, 3), `benchFirst` (m along, where the median's first third starts, or a
/// quarter of the length without a median) and `benchSpacing` (m, 0.5–80, 7), `bins` (a
/// litter bin past the ends of each bench station, false) and `binColor` (#8c7f6c), `stagger`
/// (courses breaking joint, true; false a grid), `color` (#8f8e8a), `seed` (stone shades).
/// The timber and the bins are tinted near neutral, so the materials bound to them decide.
///
/// Features ([`pedestrian_avenue_features`]): `foot`, on the paving plane (z = 0, facing up),
/// round the base of every bollard, litter bin and bench support and round the planter's outer
/// foot, each a closed ring whose `width` is the piece's breadth, for wear and grime that
/// gather where things stand.
pub(in super::super) fn pedestrian_avenue(
    name: &str,
    values: &Values,
    cancelled: &dyn Fn() -> bool,
) -> Result<NativeOutput, String> {
    let (plan, mut rng) = Avenue::read(name, values)?;
    let Avenue {
        length,
        width,
        height,
        slab,
        course,
        bands,
        stagger,
        mouth,
        end,
        side,
        median,
        median_start,
        median_end,
        planter_kerb,
        rise,
        soil_depth,
        drains,
        bollard_color,
        bins,
        bin_color,
        color,
        ..
    } = plan;
    let (kerb, joint) = (AVENUE_KERB, JOINT);
    // The paved field inside the kerbs, and the planter's outline (near side y_near, toward 0).
    let [x0, x1] = plan.field();
    let y0 = -width + if side { kerb } else { 0. };
    let [y_near, y_far] = plan.median_sides();
    let under_median = |l: f64, r: f64, low: f64, high: f64| {
        median && l >= median_start && r <= median_end && low >= y_far && high <= y_near
    };
    draw(cancelled, |mesh| {
        {
            let d = &mut on(mesh, room_pen("pedestrian-avenue", [0.; 3])?)?;
            // The bed shows in the joints between the slabs, and as the avenue's near edge.
            d.cuboid(
                "paving",
                [x0, y0, -height],
                [x1, 0., -0.035],
                shade(color, JOINT_SHADE),
                "d",
            )?;
            let rows = ((-y0) / course).round().max(1.) as usize;
            let row = -y0 / rows as f64;
            let columns = ((x1 - x0) / slab).round().max(1.) as usize;
            let pitch = (x1 - x0) / columns as f64;
            for r in 0..rows {
                let (high, low) = (-(r as f64) * row, -((r + 1) as f64) * row);
                let band = bands > 0 && r % bands == bands / 2;
                let offset = if stagger && r % 2 == 1 {
                    pitch / 2.
                } else {
                    0.
                };
                let (mut left, mut c) = (x0, 0);
                while left < x1 - 1e-6 {
                    let right = if c == 0 && offset > 0. {
                        left + offset
                    } else {
                        (left + pitch).min(x1)
                    };
                    let (l, rr) = (left, right);
                    left = right;
                    c += 1;
                    if rr - l < 3. * joint || under_median(l, rr, low, high) {
                        continue;
                    }
                    let sink = rng.float(0., 0.005);
                    let tint = if band {
                        shade(color, rng.float(0.5, 0.6))
                    } else {
                        shade(color, rng.float(0.74, 1.06))
                    };
                    paving_stone(
                        d,
                        [
                            l + joint / 2.,
                            low + joint / 2.,
                            rr - joint / 2.,
                            high - joint / 2.,
                        ],
                        -sink,
                        tint,
                    )?;
                }
            }
            if median {
                // The planter: kerb stones along both sides and across both ends, over soil.
                let k = planter_kerb;
                let pieces = ((median_end - median_start) / 1.).round().max(1.) as usize;
                let piece = (median_end - median_start) / pieces as f64;
                for (low, high) in [(y_near - k, y_near), (y_far, y_far + k)] {
                    for i in 0..pieces {
                        let l = median_start + i as f64 * piece;
                        d.cuboid(
                            "kerb",
                            [l + joint / 2., low, -0.03],
                            [l + piece - joint / 2., high, rise],
                            shade(color, rng.float(0.78, 0.98)),
                            "d",
                        )?;
                    }
                }
                for (l, r) in [
                    (median_start, median_start + k),
                    (median_end - k, median_end),
                ] {
                    d.cuboid(
                        "kerb",
                        [l, y_far + k + joint / 2., -0.03],
                        [r, y_near - k - joint / 2., rise],
                        shade(color, rng.float(0.78, 0.98)),
                        "d",
                    )?;
                }
                d.cuboid(
                    "soil",
                    [median_start + k, y_far + k, 0.],
                    [median_end - k, y_near - k, rise - soil_depth],
                    srgb("#4a3b2c"),
                    "lrbfd",
                )?;
                if drains {
                    // A slot drain 0.2 m wide, 0.8 m out from either kerb, under heavy iron
                    // bars 6 cm wide, one every 0.25 m at most.
                    let iron = srgb("#343632");
                    let run = median_end - median_start;
                    let bars = (run / 0.25).ceil().max(1.) as usize;
                    let pitch = run / bars as f64;
                    for centre in [y_near + 0.8, y_far - 0.8] {
                        d.cuboid(
                            "metal",
                            [median_start, centre - 0.1, -0.004],
                            [median_end, centre + 0.1, 0.003],
                            shade(iron, 0.5),
                            "d",
                        )?;
                        for bar in 0..bars {
                            let x = median_start + (bar as f64 + 0.5) * pitch;
                            d.cuboid(
                                "metal",
                                [x - 0.03, centre - 0.085, 0.003],
                                [x + 0.03, centre + 0.085, 0.013],
                                shade(iron, 1.7),
                                "d",
                            )?;
                        }
                    }
                }
            }
            // Backless benches: stone plinths and two heavy timber slats, their backs to the
            // planter (or along the avenue's middle without one), a pair at each station.
            // The timber is weathered to a silver grey, near neutral, so its material decides.
            let timber = srgb("#a39c90");
            for seat in plan.bench_seats() {
                let [at, y_from, y_to] = seat;
                for [l, low, r, high] in Avenue::bench_legs(seat) {
                    d.cuboid(
                        "kerb",
                        [l, low, -0.01],
                        [r, high, 0.4],
                        shade(color, rng.float(0.8, 0.95)),
                        "d",
                    )?;
                }
                let slat = (y_to - y_from - 0.04) / 2.;
                for s in 0..2 {
                    let y = y_from + s as f64 * (slat + 0.04);
                    d.cuboid(
                        "timber",
                        [at - 0.9, y, 0.4],
                        [at + 0.9, y + slat, 0.46],
                        shade(timber, rng.float(0.88, 1.04)),
                        "",
                    )?;
                }
            }
            // Bollards across the open ends, keeping vehicles out.
            let steel = bollard_color;
            for [x, y] in plan.bollards() {
                // A stout shaft under a broad pale band and a heavy cap.
                d.drum("metal", [x, y, -0.01], BOLLARD, 0.8, steel, 12)?;
                d.drum(
                    "metal",
                    [x, y, 0.56],
                    BOLLARD + 0.006,
                    0.11,
                    srgb("#c9c2a8"),
                    12,
                )?;
                d.drum(
                    "metal",
                    [x, y, 0.77],
                    BOLLARD + 0.012,
                    0.055,
                    shade(steel, 0.8),
                    12,
                )?;
            }
        }
        // Kerb stones where the avenue meets the road: across its start and end, along its far side.
        let stone = slab * 1.6;
        let base = room_pen("pedestrian-avenue", [0.; 3])?;
        if mouth {
            let d = &mut on(mesh, base.facing([0.; 3], [0., -1., 0.], [1., 0., 0.])?)?;
            kerb_run(d, [0., width], kerb, height, stone, color, &mut rng)?;
        }
        if end {
            let d = &mut on(
                mesh,
                base.facing([length, -width, 0.], [0., 1., 0.], [-1., 0., 0.])?,
            )?;
            kerb_run(d, [0., width], kerb, height, stone, color, &mut rng)?;
        }
        if side {
            let d = &mut on(
                mesh,
                base.facing([0., -width, 0.], [1., 0., 0.], [0., 1., 0.])?,
            )?;
            kerb_run(d, [x0, x1], kerb, height, stone, color, &mut rng)?;
        }
        if bins {
            for [x, y] in plan.bin_spots() {
                let d = &mut on(mesh, base.moved([x, y, 0.])?)?;
                litter_bin(d, bin_color)?;
            }
        }
        Ok(())
    })
}

/// The radius of an avenue bollard's shaft, and of a litter bin's foot.
const BOLLARD: f64 = 0.082;
const BIN_FOOT: f64 = 0.2;
/// How deep the kerb stones on an avenue's road sides are.
const AVENUE_KERB: f64 = 0.14;

/// What `kowloon/pedestrian-avenue` lays out, read once for its meshes and for its features.
struct Avenue {
    length: f64,
    width: f64,
    height: f64,
    slab: f64,
    course: f64,
    bands: usize,
    stagger: bool,
    mouth: bool,
    end: bool,
    side: bool,
    median: bool,
    median_width: f64,
    offset: f64,
    median_start: f64,
    median_end: f64,
    planter_kerb: f64,
    rise: f64,
    soil_depth: f64,
    drains: bool,
    bollard_spacing: f64,
    bollard_color: V3,
    benches: usize,
    bench_spacing: f64,
    bench_first: f64,
    bins: bool,
    bin_color: V3,
    color: V3,
}

impl Avenue {
    /// The avenue and the stream its stones are shaded from.
    fn read(name: &str, values: &Values) -> Result<(Self, SeededRng), String> {
        let mut a = Arguments::new(name, values);
        let length = a.bounded("length", 30., 2. ..=80.)?;
        let width = a.bounded("width", 14., 2. ..=40.)?;
        let height = a.bounded("height", 0.12, 0.05..=0.5)?;
        let slab = a.bounded("slab", 0.9, 0.2..=3.)?;
        let course = a.bounded("course", 0.6, 0.2..=3.)?;
        let bands = a.integer("bands", 5, 0..=40)?;
        // `stagger`: alternate courses break joint by half a slab (true); false lays the slabs
        // in a grid, their joints running straight both ways.
        let stagger = a.boolean("stagger", true)?;
        let mouth = a.boolean("mouth", true)?;
        let end = a.boolean("end", true)?;
        let side = a.boolean("side", true)?;
        let median_width = a.bounded("medianWidth", 2.4, 0. ..=10.)?;
        let offset = a.number("medianOffset", width / 2.)?;
        let median_start = a.number("medianStart", 3_f64.min(length / 4.))?;
        let median_end = a.number("medianEnd", length - 3_f64.min(length / 4.))?;
        let planter_kerb = a.bounded("planterKerb", 0.2, 0.08..=0.6)?;
        let rise = a.bounded("planterRise", 0.3, 0.05..=1.)?;
        let soil_depth = a.bounded("soilDepth", 0.14, 0.02..=1.)?;
        let drains = a.boolean("drains", true)?;
        let bollard_spacing = a.bounded("bollardSpacing", 1.6, 0. ..=10.)?;
        // `bollardColor`: the bollards' paint (#3d403b) under a pale reflective band.
        let bollard_color = a.color("bollardColor", "#3d403b")?;
        let benches = a.integer("benches", 3, 0..=40)?;
        let bench_spacing = a.bounded("benchSpacing", 7., 0.5..=80.)?;
        let bench_first = a.number(
            "benchFirst",
            if median_width > 0. {
                median_start + (median_end - median_start) / 3.
            } else {
                length / 4.
            },
        )?;
        // `bins`: a litter bin past either end of each bench station, one on each side (false),
        // painted `binColor` (a muted grey-brown, #8c7f6c) under a steel lid.
        let bins = a.boolean("bins", false)?;
        let bin_color = a.color("binColor", "#8c7f6c")?;
        let color = a.color("color", PAVING)?;
        let rng = a.rng()?;
        a.finish()?;
        let median = median_width > 0.;
        if median {
            if median_width < 0.8 || median_width < 2. * planter_kerb + 0.2 {
                return Err(format!(
                    "{name}: medianWidth must be 0 or at least 0.8 and leave room inside its planter kerbs."
                ));
            }
            if offset - median_width / 2. < 0.3 || offset + median_width / 2. > width - 0.3 {
                return Err(format!(
                    "{name}: the median ({median_width} m about {offset} m) must stand 0.3 m inside the avenue's {width} m."
                ));
            }
            if median_start < 0.
                || median_end > length
                || median_end - median_start < 2. * planter_kerb + 0.4
            {
                return Err(format!(
                    "{name}: medianStart and medianEnd must lie in 0..length, at least {} m apart.",
                    2. * planter_kerb + 0.4
                ));
            }
        }
        if soil_depth >= rise {
            return Err(format!("{name}: soilDepth must be less than planterRise."));
        }
        if bollard_spacing > 0. && bollard_spacing < 0.6 {
            return Err(format!("{name}: bollardSpacing must be 0 or 0.6..10."));
        }
        Ok((
            Self {
                length,
                width,
                height,
                slab,
                course,
                bands,
                stagger,
                mouth,
                end,
                side,
                median,
                median_width,
                offset,
                median_start,
                median_end,
                planter_kerb,
                rise,
                soil_depth,
                drains,
                bollard_spacing,
                bollard_color,
                benches,
                bench_spacing,
                bench_first,
                bins,
                bin_color,
                color,
            },
            rng,
        ))
    }

    /// Where the paved field starts and ends along x, inside the kerbs of its open ends.
    fn field(&self) -> [f64; 2] {
        [
            if self.mouth { AVENUE_KERB } else { 0. },
            self.length - if self.end { AVENUE_KERB } else { 0. },
        ]
    }

    /// The planter's near and far sides (y; both the median's middle without one).
    fn median_sides(&self) -> [f64; 2] {
        [
            -(self.offset - self.median_width / 2.),
            -(self.offset + self.median_width / 2.),
        ]
    }

    /// The planter's outline in plan, `[x0, y0, x1, y1]`, when there is a median.
    fn planter(&self) -> Option<[f64; 4]> {
        let [near, far] = self.median_sides();
        self.median
            .then_some([self.median_start, far, self.median_end, near])
    }

    /// The bench stations that keep clear of the planter's (or the field's) ends.
    fn stations(&self) -> Vec<f64> {
        let [x0, x1] = self.field();
        let (lo, hi) = if self.median {
            (self.median_start + 1., self.median_end - 1.)
        } else {
            (x0 + 1., x1 - 1.)
        };
        (0..self.benches)
            .map(|i| self.bench_first + i as f64 * self.bench_spacing)
            .filter(|at| *at >= lo && *at <= hi)
            .collect()
    }

    /// Every bench, a pair a station with their backs to the planter (or along the avenue's
    /// middle without one): `[station, y_from, y_to]`, the seat reaching 0.9 m either way.
    fn bench_seats(&self) -> Vec<[f64; 3]> {
        let [y_near, y_far] = self.median_sides();
        let (near, far) = if self.median {
            (y_near + 0.15, y_far - 0.15)
        } else {
            (-self.offset + 0.5, -self.offset - 0.5)
        };
        self.stations()
            .into_iter()
            .flat_map(|at| [[at, near, near + 0.42], [at, far - 0.42, far]])
            .collect()
    }

    /// The footprints of a bench's two stone supports, `[x0, y0, x1, y1]`.
    fn bench_legs([at, y_from, y_to]: [f64; 3]) -> [[f64; 4]; 2] {
        [at - 0.75, at + 0.6].map(|leg| [leg, y_from + 0.04, leg + 0.15, y_to - 0.04])
    }

    /// Where the bollards stand: a row across each open end, leaving out any in the planter.
    fn bollards(&self) -> Vec<[f64; 2]> {
        if self.bollard_spacing <= 0. || self.width <= 1.2 {
            return vec![];
        }
        let [y_near, y_far] = self.median_sides();
        let count = ((self.width - 1.2) / self.bollard_spacing).floor() as usize + 1;
        let first = -(self.width - (count - 1) as f64 * self.bollard_spacing) / 2.;
        let mut spots = vec![];
        for (open, x) in [(self.mouth, 0.45), (self.end, self.length - 0.45)] {
            if !open {
                continue;
            }
            for b in 0..count {
                let y = first - b as f64 * self.bollard_spacing;
                let planted = self.median
                    && x >= self.median_start
                    && x <= self.median_end
                    && y >= y_far
                    && y <= y_near;
                if !planted {
                    spots.push([x, y]);
                }
            }
        }
        spots
    }

    /// Where the litter bins stand: one past either end of each bench station, on either side.
    fn bin_spots(&self) -> Vec<[f64; 2]> {
        if !self.bins {
            return vec![];
        }
        let [x0, x1] = self.field();
        let [y_near, y_far] = self.median_sides();
        let (near, far) = if self.median {
            (y_near + 0.4, y_far - 0.4)
        } else {
            (-self.offset + 0.75, -self.offset - 0.75)
        };
        self.stations()
            .into_iter()
            .flat_map(|at| [[at - 1.35, near], [at + 1.35, far]])
            .filter(|[x, _]| *x >= x0 + 0.4 && *x <= x1 - 0.4)
            .collect()
    }
}

/// A round foot of `radius` about (`x`, `y`) in `sides` chords, counterclockwise from above.
fn round_foot([x, y]: [f64; 2], radius: f64, sides: usize) -> Feature {
    let points = (0..sides)
        .map(|k| {
            let angle = k as f64 / sides as f64 * std::f64::consts::TAU;
            [
                x + radius * superspec_geometry::math::cos(angle),
                y + radius * superspec_geometry::math::sin(angle),
                0.,
            ]
        })
        .collect();
    foot(points, 2. * radius, Reach::Part, 0.)
}

/// What stands on `kowloon/pedestrian-avenue`'s paving (see [`pedestrian_avenue`]), from the
/// positions it is drawn at. Parameters it refuses give none; drawing reports why.
pub(in super::super) fn pedestrian_avenue_features(name: &str, values: &Values) -> Vec<Feature> {
    let Ok((plan, _)) = Avenue::read(name, values) else {
        return vec![];
    };
    let mut features = vec![];
    if let Some(outline) = plan.planter() {
        let mut kerb = square_foot(outline, Reach::Part, 0.);
        kerb.width = plan.planter_kerb;
        features.push(kerb);
    }
    for seat in plan.bench_seats() {
        for leg in Avenue::bench_legs(seat) {
            features.push(square_foot(leg, Reach::Part, 0.));
        }
    }
    features.extend(
        plan.bollards()
            .into_iter()
            .map(|at| round_foot(at, BOLLARD, 12)),
    );
    features.extend(
        plan.bin_spots()
            .into_iter()
            .map(|at| round_foot(at, BIN_FOOT, 16)),
    );
    features
}

/// A round litter bin standing on z = 0 at the frame's origin: a slightly flared body in
/// `tint` with a dark band round its mouths, under a domed steel lid (slot `metal`).
fn litter_bin(d: &mut Fixture<'_, '_>, tint: V3) -> Result<(), String> {
    use std::f64::consts::TAU;
    let steel = srgb("#8d918b");
    swept(
        d,
        "metal",
        0.,
        &[[BIN_FOOT, -0.01], [0.22, 0.8]],
        [0., TAU],
        16,
        false,
        tint,
    )?;
    swept(
        d,
        "metal",
        0.,
        &[[0.226, 0.6], [0.226, 0.7]],
        [0., TAU],
        16,
        false,
        srgb("#2b2b28"),
    )?;
    swept(
        d,
        "metal",
        0.,
        &[[0.22, 0.8], [0.24, 0.8], [0.24, 0.86], [0.07, 0.95]],
        [0., TAU],
        16,
        false,
        steel,
    )?;
    d.drum("metal", [0., 0., 0.94], 0.075, 0.03, shade(steel, 0.8), 12)
}
