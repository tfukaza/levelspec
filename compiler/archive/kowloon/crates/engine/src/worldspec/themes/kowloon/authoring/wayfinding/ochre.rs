//! The passage wall's ochre plaster, worn paint, and shallow shrinkage cracks.

use super::Files;
use crate::materialspec::{
    authoring::sampling::mix,
    noise::{smooth_step, value_noise},
};
use superspec_codec::image::{self, Image};

const WIDTH: usize = 2048;
const HEIGHT: usize = 1024;
const MINERAL: usize = 640;
const WALL_WIDTH_MM: f64 = 6500.;

fn field(bytes: &[u8], [width, height]: [usize; 2]) -> Result<Vec<u8>, String> {
    let source = image::decode(bytes)?;
    if source.width != width || source.height != height {
        return Err("Ochre plaster source raster does not match its authored extent.".into());
    }
    Ok(source.rgba.chunks_exact(4).map(|pixel| pixel[0]).collect())
}

fn wash(x: f64, y: f64, scale: f64, seed: f64) -> f64 {
    value_noise(x / scale + 53., y / scale + 79., seed)
}

pub fn bake() -> Result<Files, String> {
    let mineral = field(include_bytes!("ochre-mineral.png"), [MINERAL, MINERAL])?;
    let cracks = field(include_bytes!("ochre-cracks.png"), [WIDTH, HEIGHT])?;
    let mut pigment = Vec::with_capacity(WIDTH * HEIGHT * 4);
    let mut properties = Vec::with_capacity(pigment.capacity());
    let mut relief = Vec::with_capacity(WIDTH * HEIGHT);
    let smooth = |value| smooth_step(0., 1., value);
    let palette = [
        [190., 157., 98.],
        [207., 178., 125.],
        [168., 155., 132.],
        [146., 140., 123.],
    ];
    let damp_reach: Vec<_> = (0..WIDTH)
        .map(|x| 65. + 61. * wash(x as f64, 41., 87., 31.))
        .collect();
    for y in 0..HEIGHT {
        for (x, &damp_reach) in damp_reach.iter().enumerate() {
            let i = y * WIDTH + x;
            let grain = f64::from(mineral[(y % MINERAL) * MINERAL + x % MINERAL]) / 255. - 0.56;
            let edge = x.min(WIDTH - 1 - x) as f64;
            let damp = 1. - smooth((HEIGHT - 1 - y) as f64 / damp_reach);
            let (x, y) = (x as f64, y as f64);
            let broad = wash(x, y, 238., 13.);
            let plaster = wash(x, y, 68., 41.);
            let coarse = wash(x, y, 21., 97.);
            let flake = wash(x, y, 7., 239.);
            let grit = wash(x, y, 2.6, 117.);
            let loss = 0.38 * coarse
                + 0.34 * flake
                + 0.18 * grit
                + 0.1 * plaster
                + 0.32 * damp
                + 0.16 * (1. - smooth(edge / 37.))
                + 0.18 * (1. - smooth(y / 32.));
            let undercoat = smooth((loss - 0.705) * 12.);
            let bare = smooth((loss - 0.775) * 16.);
            let dust = (0.09 + 0.60 * broad + 0.36 * (plaster - 0.5) + 0.15 * (coarse - 0.5))
                .clamp(0., 1.);
            let crack =
                f64::from(cracks[i]) / 255. * smooth(0.3 + 3. * flake) * (0.45 + 0.55 * grit);
            let brush = wash(x * 0.37 + y * 0.12, y - x * 0.18, 11., 613.);
            let texture =
                2.1 * (brush - 0.5) + 3.0 * (grit - 0.5) + 22. * grain - 17. * damp - 37. * crack;
            for channel in 0..3 {
                let intact = mix(palette[0][channel], palette[1][channel], dust);
                let color = mix(
                    mix(intact, palette[2][channel], undercoat),
                    palette[3][channel],
                    bare,
                );
                pigment.push((color + texture).round() as u8);
            }
            pigment.push(255);
            let rough = (216. + 11. * coarse + 12. * undercoat - 5. * damp).round() as u8;
            properties.extend([255, rough, 0, 255]);
            relief.push(
                (1.25 * (coarse - 0.5) + 0.43 * (brush - 0.5) + 2.1 * grain
                    - 0.62 * undercoat
                    - 0.57 * bare
                    - 0.83 * crack) as f32,
            );
        }
    }
    let sample = |x: isize, y: isize| {
        let x = x.clamp(0, WIDTH as isize - 1) as usize;
        let y = y.clamp(0, HEIGHT as isize - 1) as usize;
        f64::from(relief[y * WIDTH + x])
    };
    let mut normal = Vec::with_capacity(pigment.capacity());
    let pixel_mm = WALL_WIDTH_MM / WIDTH as f64;
    for y in 0..HEIGHT as isize {
        for x in 0..WIDTH as isize {
            let dx = (sample(x + 1, y) - sample(x - 1, y)) / (2. * pixel_mm);
            let dy = (sample(x, y + 1) - sample(x, y - 1)) / (2. * pixel_mm);
            let length = (dx * dx + dy * dy + 1.).sqrt();
            normal.extend([
                (127.5 * (1. - dx / length)).round() as u8,
                (127.5 * (1. - dy / length)).round() as u8,
                (127.5 * (1. + 1. / length)).round() as u8,
                255,
            ]);
        }
    }
    [
        ("ochre-base.png", pigment),
        ("ochre-normal.png", normal),
        ("ochre-properties.png", properties),
    ]
    .into_iter()
    .map(|(name, rgba)| {
        let image = Image {
            width: WIDTH,
            height: HEIGHT,
            rgba,
            mime: "image/png",
        };
        Ok((
            name.into(),
            image::encode_small_cancellable(&image, &|| false)?,
        ))
    })
    .collect()
}
