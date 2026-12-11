//! Creeping fig pigment and packed roughness for four full-leaf UV quadrants.

use super::Files;
use crate::materialspec::noise::{offset_value_noise, smooth_step};
use superspec_codec::image::{self, Image};

const SIDE: usize = 512;
const SIZE: usize = SIDE * 2;
// Antialiased vein strokes, from the petiole at (.5, .16) to the tip at (.5, .96).
const VEINS: [&[u8]; 4] = [
    include_bytes!("vines/veins-0.png"),
    include_bytes!("vines/veins-1.png"),
    include_bytes!("vines/veins-2.png"),
    include_bytes!("vines/veins-3.png"),
];
// Mature jade, shaded moss, younger sage and new olive growth.
const PALETTES: [[[f64; 3]; 3]; 4] = [
    [[55., 78., 66.], [121., 144., 101.], [162., 165., 103.]],
    [[65., 78., 62.], [134., 146., 104.], [169., 159., 102.]],
    [[75., 89., 58.], [154., 165., 104.], [191., 180., 105.]],
    [[104., 102., 55.], [179., 177., 93.], [204., 184., 100.]],
];

pub fn bake() -> Result<Files, String> {
    let mut pigment = vec![255; SIZE * SIZE * 4];
    let mut properties = vec![255; pigment.len()];
    let smooth = |value| smooth_step(0., 1., value);
    let mix = |a, b, t| a + (b - a) * t;
    for (variant, ([shadow, middle, warm], veins)) in PALETTES.into_iter().zip(VEINS).enumerate() {
        let veins = image::decode(veins)?;
        if (veins.width, veins.height) != (SIDE, SIDE) {
            return Err("Creeping fig venation must match a leaf UV quadrant.".into());
        }
        let seed = 163 + variant as u32 * 19;
        for y in 0..SIDE {
            for x in 0..SIDE {
                let u = (x as f64 + 0.5) / SIDE as f64;
                let v = (y as f64 + 0.5) / SIDE as f64;
                let offset = u - 0.5;
                let broad = offset_value_noise(u * 5.6, v * 4.7, seed);
                let wash = offset_value_noise(u * 10. + v * 2., v * 8. - u * 5., seed + 6);
                let tooth = offset_value_noise(u * 117., v * 107., seed + 1);
                let fleck = offset_value_noise(u * 46., v * 59., seed + 18);
                let blade = (0.52
                    + 0.32 * (broad - 0.5)
                    + 0.22 * (wash - 0.5)
                    + 0.14 * smooth(offset * 20. + 0.55)
                    - 0.10 * smooth((v - 0.78) * 5.)
                    + 0.045 * (tooth - 0.5))
                    .clamp(0., 1.);
                let edges = smooth((offset.abs() - 0.21) * 4.) + 0.5 * smooth((v - 0.79) * 5.);
                let bronze = (0.07
                    + 0.17 * edges
                    + 0.11 * (broad - 0.5)
                    + 0.24 * smooth((fleck - 0.78) * 7.) * edges)
                    .clamp(0., 1.);
                let vein = f64::from(veins.rgba[(y * SIDE + x) * 4]) / 255.;
                let i = (((variant / 2) * SIDE + y) * SIZE + (variant % 2) * SIDE + x) * 4;
                for channel in 0..3 {
                    let tone = mix(
                        mix(shadow[channel], middle[channel], blade),
                        warm[channel],
                        bronze,
                    );
                    let bright = warm[channel] + [19., 19., 9.][channel];
                    pigment[i + channel] = mix(tone, bright, vein * 0.67).round() as u8;
                }
                properties[i + 1] =
                    (181. + wash * 29. + tooth * 6. - vein * 15. - variant as f64 * 3.).round()
                        as u8;
                properties[i + 2] = 0;
            }
        }
    }
    [
        ("creeping-fig-leaf.png", pigment),
        ("creeping-fig-leaf-properties.png", properties),
    ]
    .into_iter()
    .map(|(name, rgba)| {
        let image = Image {
            width: SIZE,
            height: SIZE,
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
