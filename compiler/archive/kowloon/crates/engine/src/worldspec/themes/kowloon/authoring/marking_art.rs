//! Apply physical wear to the theme's authored sign and paper artwork.
use super::Files;
use crate::materialspec::{authoring::sampling::mix, noise::additive_lattice_hash};
use superspec_codec::image::{self, Image};
use superspec_geometry::math::sin;
use superspec_types::numeric::exp;

fn source(bytes: &[u8], width: usize, height: usize) -> Result<Image, String> {
    let raster = image::decode(bytes)?;
    if raster.mime != "image/png" {
        return Err("Marking artwork requires a PNG source.".into());
    }
    if (raster.width, raster.height) != (width, height) {
        return Err("The artwork must match its authored marking atlas size.".into());
    }
    Ok(raster)
}

fn hash(x: i32, y: i32, salt: [i32; 2]) -> f64 {
    additive_lattice_hash(
        x.wrapping_add(salt[0]) as u32,
        y.wrapping_add(salt[1]) as u32,
    )
}

fn field(x: i32, y: i32, size: f64, salt: [i32; 2]) -> f64 {
    let (x, y) = (f64::from(x) / size, f64::from(y) / size);
    let (i, j) = (x.floor() as i32, y.floor() as i32);
    let (u, v) = (x - f64::from(i), y - f64::from(j));
    mix(
        mix(hash(i, j, salt), hash(i + 1, j, salt), u),
        mix(hash(i, j + 1, salt), hash(i + 1, j + 1, salt), u),
        v,
    )
}

fn texels(raster: &mut Image) -> impl Iterator<Item = (i32, i32, &mut [u8; 4])> {
    let width = raster.width;
    raster
        .rgba
        .as_chunks_mut::<4>()
        .0
        .iter_mut()
        .enumerate()
        .filter_map(move |(i, texel)| {
            (texel[3] != 0).then_some(((i % width) as i32, (i / width) as i32, texel))
        })
}

/// Apply paper tooth and tag-edge foxing to the cabinet's six transfer prints.
pub fn cabinet(artwork: Option<&[u8]>) -> Result<Files, String> {
    const PRINT: &[u8] = include_bytes!("cabinet_markings/transfer-print.png");
    const WIDTH: usize = 512;
    let mut raster = source(artwork.unwrap_or(PRINT), WIDTH, 512)?;
    let mut seed = 427u32;
    for (index, texel) in raster.rgba.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (index % WIDTH, index / WIDTH);
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let grain = (f64::from(seed) / 4_294_967_296. - 0.5) * 7.;
        let wear = if y < 256 {
            0.
        } else {
            let (u, v) = (x % 256, y % 128);
            let edge = u.min(v).min(255 - u).min(127 - v);
            exp(-(edge as f64) / 4.) * (7. + 6. * sin(v as f64 * 0.21 + u as f64 * 0.11))
        };
        for (channel, value) in texel[..3].iter_mut().enumerate() {
            *value = (f64::from(*value) + grain - wear * (0.5 + channel as f64 * 0.4)) as u8;
        }
    }
    Ok(vec![(
        "cabinet-markings.png".into(),
        image::encode(&raster)?,
    )])
}

pub fn passage() -> Result<Files, String> {
    const ARTWORK: [(&str, &[u8], i32); 2] = [
        (
            "passage.png",
            include_bytes!("wayfinding/passage-source.png"),
            67,
        ),
        (
            "passage-left.png",
            include_bytes!("wayfinding/passage-left-source.png"),
            427,
        ),
    ];
    ARTWORK
        .into_iter()
        .map(|(name, image, text)| {
            let mut raster = source(image, 1024, 384)?;
            let salt = [13, 71];
            let bridges = [65, 180, 314, 396].map(|offset| text + offset);
            for (x, y, rgba) in texels(&mut raster) {
                let large = field(x, y, 33., salt);
                let grain = hash(x, y, salt);
                let wear = 0.31 * large
                    + 0.37 * field(x + 86, y - 23, 11., salt)
                    + 0.21 * field(x, y, 3., salt)
                    + 0.11 * grain;
                let bridge =
                    (79..252).contains(&y) && bridges.iter().any(|at| x.abs_diff(*at) <= 1);
                let cover = if bridge {
                    0.
                } else {
                    ((0.682 - wear) * 17.).clamp(0., 1.) * (0.88 + 0.09 * large)
                };
                rgba[3] = (f64::from(rgba[3]) * cover).round() as u8;
                let dust = 9. * (large - 0.5) + 5. * (grain - 0.5);
                for channel in &mut rgba[..3] {
                    *channel = (f64::from(*channel) + dust + 0.5).floor() as i32 as u8;
                }
            }
            Ok((name.into(), image::encode(&raster)?))
        })
        .collect()
}

pub fn maintenance() -> Result<Files, String> {
    let mut raster = source(include_bytes!("maintenance/markings-source.png"), 1024, 512)?;
    let salt = [17, 31];
    for (x, y, rgba) in texels(&mut raster) {
        let chip = 0.46 * field(x, y, 13., salt)
            + 0.34 * field(x + 131, y + 59, 4., salt)
            + 0.2 * hash(x, y, salt);
        let grain = field(x, y, 29., salt) - 0.5;
        if y < 256 {
            let bridge = [179, 245, 308, 362]
                .iter()
                .any(|at| (x % 512).abs_diff(*at) <= 1);
            let cover = if bridge || chip > 0.586 {
                0.
            } else {
                ((0.586 - chip) * 26.).min(1.) * (0.74 + 0.17 * grain)
            };
            rgba[3] = (f64::from(rgba[3]) * cover) as u8;
        } else {
            if chip > 0.77 {
                rgba[3] = 0;
            }
            let stipple = hash(x + 39, y, salt) - 0.5;
            let stain = (1. - f64::from(256 - y % 256) / 85.).max(0.);
            let gain = 1. + 0.18 * grain + 0.065 * stipple - 0.1 * stain;
            for channel in &mut rgba[..3] {
                *channel = (f64::from(*channel) * gain) as u8;
            }
        }
    }
    Ok(vec![(
        "maintenance-markings.png".into(),
        image::encode(&raster)?,
    )])
}
