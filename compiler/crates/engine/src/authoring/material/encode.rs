//! Encoding, quantization and content identities for baked receiver maps.

use super::{BakedReceiver, Diagnostic, Group, artifacts::BakeRun, hash};
use crate::materialspec::program::Program;
use superspec_codec::image;
use superspec_model::instances::ImageResource;
use superspec_types::material::LiveOperation as LiveDescriptor;

/// An encoded map and its content identity.
#[derive(Clone)]
pub(crate) struct BakedImage {
    pub(super) id: String,
    pub(super) resource: ImageResource,
    pub(super) gpu_produced: bool,
}

impl BakedImage {
    pub(super) fn from_png(bytes: std::sync::Arc<[u8]>, pixels: usize) -> Self {
        Self {
            id: format!("studio/image/{}", hash(&bytes)),
            gpu_produced: false,
            resource: ImageResource {
                mime: "image/png",
                bytes,
                pixels,
            },
        }
    }
}

pub(super) fn byte(value: f64) -> u8 {
    (value.clamp(0., 1.) * 255.).round() as u8
}

/// glTF multiplies tangent X and Y by this scale before renormalizing. Apply the
/// inverse before quantizing so small slopes use more of the available byte range.
pub(super) fn texture_normal([x, y, z]: [f64; 3], scale: f64) -> [f64; 3] {
    if scale == 1. {
        return [x, y, z];
    }
    let stretched = [x / scale, y / scale, z];
    let magnitude = superspec_geometry::math::length(stretched);
    stretched.map(|component| component / magnitude)
}
/// Quantizes a unit-range value with an offset of up to `amount` half steps either way that
/// varies per texel and channel as integer-hashed white noise. Gentle relief otherwise lands in
/// wide 8-bit plateaus whose edges a glossy highlight shows as contour stripes; white noise has no
/// lattice structure to beat against screen pixels. Callers pass a smaller amount where the value
/// already changes by a step or more per texel, so busy relief stays as compressible as plain
/// rounding. It depends only on the atlas texel, so threading and the target (native or Wasm)
/// never change bytes.
fn dithered(value: f64, texel: [usize; 2], channel: usize, amount: f64) -> u8 {
    let mut h = (texel[0] as u32)
        .wrapping_mul(0x9E37_79B1)
        .wrapping_add((texel[1] as u32).wrapping_mul(0x85EB_CA77))
        .wrapping_add((channel as u32).wrapping_mul(0xC2B2_AE3D));
    h ^= h >> 15;
    h = h.wrapping_mul(0x2C1B_3C6D);
    h ^= h >> 12;
    h = h.wrapping_mul(0x297A_2D39);
    h ^= h >> 15;
    let noise = f64::from(h) / 4_294_967_296.;
    (value.clamp(0., 1.) * 255. + (noise - 0.5) * amount)
        .round()
        .clamp(0., 255.) as u8
}
pub(super) fn normal_bytes(
    normal: [f64; 3],
    previous: Option<[f64; 3]>,
    texel: [usize; 2],
) -> [u8; 4] {
    let [x, y, z] = std::array::from_fn(|channel| {
        let value = normal[channel];
        // Full dither on plateaus, none where relief already varies by a step per texel.
        let step = previous.map_or(0.0, |before| (value - before[channel]).abs() * 127.5);
        dithered(
            value * 0.5 + 0.5,
            texel,
            channel,
            (1.0 - step).clamp(0.0, 1.0),
        )
    });
    [x, y, z, 255]
}
pub(super) fn srgb(value: f64) -> u8 {
    superspec_types::color::byte(value).expect("finite checked material output")
}
pub(super) use superspec_asset_kernels::materialspec::program::live_varies;
pub(super) fn live_operations(
    program: &Program,
    fields: &[&str],
    values: &[Vec<f64>],
    pixels: usize,
    encode: &mut dyn FnMut(Vec<u8>) -> Result<String, Diagnostic>,
) -> Result<Vec<LiveDescriptor>, Diagnostic> {
    superspec_asset_kernels::materialspec::program::live_operations(
        program,
        fields,
        values,
        pixels,
        encode,
        |message| Diagnostic::message(&program.metadata().entry, message),
    )
}

/// Encodes one map of the atlas as PNG, identified by its content.
pub(super) fn encode_map(
    [width, height]: [usize; 2],
    rgba: Vec<u8>,
    compact: bool,
    cancelled: &dyn Fn() -> bool,
    bake_run: &BakeRun,
) -> Result<BakedImage, String> {
    if cancelled() {
        return Err("PNG encoding cancelled.".into());
    }
    // Distinct receiver jobs can produce the same atlas pixels and share the encoding.
    let key = bake_run.encoding_key([width, height], &rgba, compact);
    if let Some(image) = key.as_ref().and_then(|key| bake_run.encoded_png(key)) {
        if cancelled() {
            return Err("PNG encoding cancelled.".into());
        }
        return Ok(image.as_ref().clone());
    }
    let encode = if compact {
        image::encode_small_cancellable
    } else {
        image::encode_cancellable
    };
    let bytes = encode(
        &image::Image {
            width: width,
            height: height,
            rgba,
            mime: "image/png",
        },
        cancelled,
    )?;
    let image = BakedImage::from_png(bytes.into(), width * height);
    if let Some(key) = key {
        bake_run.retain_png(key, image.clone());
    }
    Ok(image)
}

/// One map's encoding, run after its pixels exist. It polls the stop test it is given.
pub(super) type Encoding<'a> =
    Box<dyn FnOnce(&dyn Fn() -> bool) -> Result<BakedReceiver, Diagnostic> + Send + 'a>;

/// Runs the encodings, one after another on the calling thread, or at once on native threads when
/// the profile has them: maps are independent, so the bytes are the same either way. A cancelled
/// build stops the running encoders.
pub(super) fn encode_maps(
    encodings: Vec<(Group, Encoding<'_>)>,
    threads: usize,
    entry: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<(Group, BakedReceiver)>, Diagnostic> {
    if threads <= 1 || encodings.len() <= 1 {
        let mut made = Vec::with_capacity(encodings.len());
        for (group, encoding) in encodings {
            made.push((group, encoding(cancelled)?));
        }
        return Ok(made);
    }
    crate::runtime::dispatch::authoring_tasks(
        encodings.into_iter(),
        |(group, encode), stopped| Ok((group, encode(stopped)?)),
        cancelled,
    )
    .ok_or_else(|| Diagnostic::message(entry, "PNG encoding cancelled."))?
    .into_iter()
    .collect()
}

#[cfg(all(test, not(target_arch = "wasm32")))]
#[test]
fn exact_atlas_pixels_share_only_the_same_encoding() {
    use std::sync::Arc;

    let mut run = BakeRun::default();
    run.measure(None);
    let pixels = vec![127; 64];
    let bake = |size, compact, pixels: &[u8]| {
        encode_map(size, pixels.to_vec(), compact, &|| false, &run)
            .unwrap()
            .resource
            .bytes
    };
    let first = bake([4, 4], true, &pixels);
    assert!(Arc::ptr_eq(&first, &bake([4, 4], true, &pixels)));
    assert!(!Arc::ptr_eq(&first, &bake([2, 8], true, &pixels)));
    assert!(!Arc::ptr_eq(&first, &bake([4, 4], false, &pixels)));
    let mut edited = pixels.clone();
    edited[0] = 128;
    assert!(!Arc::ptr_eq(&first, &bake([4, 4], true, &edited)));
    assert!(encode_map([4, 4], pixels, true, &|| true, &run).is_err());
    run.clear_pngs();
    assert_eq!(first, bake([4, 4], true, &[127; 64]));
    assert!(!Arc::ptr_eq(&first, &bake([4, 4], true, &[127; 64])));
}
