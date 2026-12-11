//! The annular highlight authored on the bulkhead's local metal UV chart.
use std::f64::consts::TAU;
use superspec_codec::image::{self, Image};
use superspec_geometry::math::{atan2, cos, hypot, sin};
use superspec_lightingspec::quadrants::least_variance;
use superspec_types::{color, numeric::exp};

const SIZE: usize = 384;
pub const FILE_NAME: &str = "bulkhead-spun-metal-reflection.png";

const fn knots<const N: usize>(mut seed: u32) -> [f64; N] {
    let mut values = [0.; N];
    let mut index = 0;
    while index < N {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        values[index] = seed as f64 / 4_294_967_296.;
        index += 1;
    }
    values
}

fn wheel<const N: usize>(values: &[f64; N], turn: f64) -> f64 {
    let point = (turn - turn.floor()) * N as f64;
    let i = point.floor() as usize;
    let t = point.fract();
    // Quintic interpolation keeps slope and curvature continuous at the chart seam.
    let blend = t * t * t * (t * (t * 6. - 15.) + 10.);
    values[i] + (values[(i + 1) % N] - values[i]) * blend
}

fn radiance(u: f64, v: f64) -> [f32; 3] {
    const INNER: [f64; 13] = knots(0x63a21);
    const OUTER: [f64; 15] = knots(0x15e49);
    const GLINT: [f64; 17] = knots(0x7d065);

    let radius = hypot(u, v);
    let angle = atan2(v, u);
    let drift = 0.1 * sin(angle * 3. + radius * 38.);
    let lobe = |direction, width| exp((cos(angle - direction + drift) - 1.) / width);
    let (silver, blue, champagne) = (lobe(2.35, 0.17), lobe(-0.82, 0.25), lobe(0.45, 0.12));
    let turn = angle / TAU;
    let distance = radius - 0.321;
    // The inner lip occupies .309–.324 on the chart. Separate widths feather each side.
    let width = if distance < 0. {
        0.0045 + 0.0125 * wheel(&INNER, turn)
    } else {
        0.004 + 0.0185 * wheel(&OUTER, turn)
    };
    let ring = exp(-(distance / width).powi(2));
    let shoulder = exp(-(distance / (width * 1.65)).powi(2));
    let glow = wheel(&GLINT, turn);
    let glint = 1.30 * glow.powi(5) * (0.25 + silver + blue);
    let arc = 0.18 + 0.68 * silver + 0.56 * blue + 0.19 * champagne + glint;
    let graphite = 0.0018 + 0.004 * lobe(2.8, 0.35);
    // Keep the local highlight off the outer housing, which still reflects its environment.
    let edge = ((0.356 - radius) / 0.011).clamp(0., 1.);
    let highlight = (ring * arc + 0.035 * shoulder) * edge * edge * (3. - 2. * edge);
    [0.91 + 0.09 * champagne, 0.96, 0.91 + 0.09 * blue]
        .map(|gain| ((graphite + highlight * gain) / 2.) as f32)
}

pub fn bake() -> Result<Vec<u8>, String> {
    let mut source = Vec::with_capacity(SIZE * SIZE);
    for y in 0..SIZE {
        for x in 0..SIZE {
            let u = (x as f64 + 0.5) / SIZE as f64 - 0.5;
            let v = 0.5 - (y as f64 + 0.5) / SIZE as f64;
            let rgb = radiance(u, v);
            let [r, g, b] = rgb.map(f64::from);
            source.push((rgb, r * 0.2126 + g * 0.7152 + b * 0.0722));
        }
    }
    let mut rgba = Vec::with_capacity(SIZE * SIZE * 4);
    for y in 0..SIZE as isize {
        for x in 0..SIZE as isize {
            let mean = least_variance([x, y], 3, 1, |[col, row]| {
                let col = col.clamp(0, SIZE as isize - 1) as usize;
                let row = row.clamp(0, SIZE as isize - 1) as usize;
                let (radiance, luma) = source[row * SIZE + col];
                (radiance.map(f64::from), luma)
            });
            for channel in mean {
                rgba.push(color::byte(channel)?);
            }
            rgba.push(255);
        }
    }
    let image = Image {
        width: SIZE,
        height: SIZE,
        rgba,
        mime: "image/png",
    };
    image::encode(&image)
}
