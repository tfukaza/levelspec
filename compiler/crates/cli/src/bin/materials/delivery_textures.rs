//! Native encoder for prepared delivery pixels. Placement and atlas shaping stay with the publisher.
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    num::NonZeroU8,
};
use superspec_codec::{
    image::{self, Image},
    ktx2::{self, Compression, Profile},
};
use superspec_export::delivery::atlas::pixels::{MAX_PIXELS, MAX_SAMPLES, receiver};
use superspec_model::lod::texture::{self, Role};

// A new identity covers changes to source filtering, Basis version, codec settings or DFD output.
const RECIPE: &str = "superspec-delivery-ktx2-area-basis-v1";
const MAX_ENCODER_TEXELS: usize = 12 * 1024 * 1024;
const MAX_FILTER_TEXELS: usize = 4096 * 4096;

const HIGH_COLOR: Compression = Compression::Etc1s {
    quality: NonZeroU8::MAX,
};
const LOW_COLOR: Compression = Compression::Etc1s {
    quality: NonZeroU8::MIN.saturating_add(127),
};
const fn uastc(rdo: f32) -> Compression {
    Compression::Uastc { level: 2, rdo }
}
const PROFILES: [(&str, Role, Compression); 7] = [
    ("color", Role::Pigment, uastc(1.)),
    ("emissive", Role::Pigment, HIGH_COLOR),
    ("normal", Role::Normal, uastc(1.)),
    ("data", Role::Data, uastc(0.5)),
    ("color-etc1s", Role::Pigment, HIGH_COLOR),
    ("color-etc1s-small", Role::Pigment, LOW_COLOR),
    ("data-small", Role::Data, uastc(2.)),
];

fn description(role: Role, compression: Compression) -> Value {
    let role = match role {
        Role::Pigment => "pigment",
        Role::Normal => "normal",
        Role::Data => "data",
    };
    match compression {
        Compression::Etc1s { quality } => {
            json!({"role":role,"codec":"etc1s","quality":quality,"effort":2})
        }
        Compression::Uastc { level, rdo } => {
            json!({"role":role,"codec":"uastc","level":level,"rdo":rdo})
        }
    }
}

pub(super) fn show(output: &mut dyn Write) -> Result<(), String> {
    let profiles: serde_json::Map<_, _> = PROFILES
        .into_iter()
        .map(|(name, role, compression)| (name.to_owned(), description(role, compression)))
        .collect();
    serde_json::to_writer(
        output,
        &json!({"recipe":RECIPE,"profiles":profiles,"maxFilterTexels":MAX_FILTER_TEXELS,
            "maxFilterEdge":ktx2::MAX_EDGE,"filterStream":true,"coverageLanczos":true,"encodedPngFilter":true,
            "maxEncodedPngBytes":image::MAX_IMAGE_BYTES,
            "atlasCharts":{"pixels":MAX_PIXELS,"samples":MAX_SAMPLES},
            "receiverCharts":{"pixels":MAX_PIXELS,"samples":MAX_SAMPLES,"edge":ktx2::MAX_EDGE,
                "padding":receiver::MAX_PADDING,"count":receiver::MAX_CHARTS}}),
    )
    .map_err(|error| error.to_string())
}

fn profile(name: &str) -> Result<(Role, Compression), String> {
    PROFILES
        .into_iter()
        .find(|(key, _, _)| *key == name)
        .map(|(_, role, compression)| (role, compression))
        .ok_or_else(|| format!("Unknown delivery texture profile {name}."))
}

fn read_pixels(
    [width, height]: [usize; 2],
    limit: usize,
    pixels: &mut dyn Read,
    single: bool,
) -> Result<Image, String> {
    let texels = width
        .checked_mul(height)
        .filter(|count| (1..=limit).contains(count))
        .ok_or("Delivery texture exceeds the texel budget.")?;
    let expected = texels * 4;
    let mut rgba = Vec::with_capacity(expected);
    pixels
        .take((expected + usize::from(single)) as u64)
        .read_to_end(&mut rgba)
        .map_err(|error| error.to_string())?;
    if rgba.len() != expected {
        return Err("Delivery texture requires complete RGBA8 rows.".into());
    }
    Ok(Image {
        width,
        height,
        rgba,
        mime: "application/octet-stream",
    })
}

pub(super) fn encode(
    name: &str,
    width: usize,
    height: usize,
    pixels: &mut dyn Read,
    output: &mut dyn Write,
) -> Result<(), String> {
    let (role, compression) = profile(name)?;
    if [width, height]
        .into_iter()
        .any(|edge| !(4..=ktx2::MAX_EDGE).contains(&edge) || !edge.is_multiple_of(4))
    {
        return Err(
            "Delivery texture edges must be positive multiples of four within the codec limit."
                .into(),
        );
    }
    let base = read_pixels([width, height], MAX_ENCODER_TEXELS, pixels, true)?;
    let mips = texture::mip_chain(&base, role, &|| false)?;
    let ktx2 = ktx2::encode_profile(
        &base,
        &mips,
        Profile {
            compression,
            srgb: role == Role::Pigment,
        },
    )?;
    output.write_all(&ktx2).map_err(|error| error.to_string())
}

pub(super) fn filter(
    name: &str,
    source: [usize; 2],
    target: [usize; 2],
    pixels: &mut dyn Read,
    output: &mut dyn Write,
) -> Result<(), String> {
    let filtered = filter_pixels(name, source, target, pixels, true, false)?;
    output
        .write_all(&filtered)
        .map_err(|error| error.to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct FilterRequest {
    profile: String,
    source: [usize; 2],
    target: [usize; 2],
    #[serde(default)]
    coverage_lanczos: bool,
    encoded_png_bytes: Option<usize>,
}

pub(super) fn filter_stream() -> Result<(), String> {
    crate::delivery_frames::run("Texture", |input, header| {
        let request: FilterRequest =
            serde_json::from_slice(header).map_err(|error| error.to_string())?;
        let role = filter_role(
            &request.profile,
            request.source,
            request.target,
            request.coverage_lanczos,
        )?;
        let base = if let Some(size) = request.encoded_png_bytes {
            if request.coverage_lanczos {
                return Err("The encoded PNG path requires opaque source pixels.".into());
            }
            let encoded = read_encoded_png(request.source, size, input)?;
            match decode_opaque_png(request.source, &encoded) {
                Ok(image) => image,
                // The pipe remains synchronized after a complete encoded body. Sharp can
                // handle containers such as APNG that our static decoder declines.
                Err(_) => {
                    return Ok((
                        crate::delivery_frames::reply(
                            "Texture",
                            &json!({"bytes":0,"retryRaw":true}),
                        )?,
                        Vec::new(),
                    ));
                }
            }
        } else {
            read_pixels(request.source, MAX_FILTER_TEXELS, input, false)?
        };
        let pixels = filtered(&base, request.target, role, request.coverage_lanczos)?;
        Ok((
            crate::delivery_frames::reply("Texture", &json!({"bytes":pixels.len()}))?,
            pixels,
        ))
    })
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Ktx2Request {
    Header { bytes: usize },
    Decode { bytes: usize, level: u32 },
}

pub(super) fn read_stream() -> Result<(), String> {
    crate::delivery_frames::run("KTX2", |input, header| {
        let request: Ktx2Request = serde_json::from_slice(header).map_err(|e| e.to_string())?;
        let (size, limit, level) = match request {
            Ktx2Request::Header { bytes } => (bytes, ktx2::HEADER_BYTES, None),
            Ktx2Request::Decode { bytes, level } => {
                (bytes, superspec_codec::image::MAX_IMAGE_BYTES, Some(level))
            }
        };
        if size > limit {
            return Err("KTX2 request exceeds its encoded byte budget.".into());
        }
        let mut encoded = vec![0; size];
        input.read_exact(&mut encoded).map_err(|e| e.to_string())?;
        // A parse or transcode error after consuming a complete request is recoverable.
        let (description, payload) = read_ktx2(&encoded, level)
            .unwrap_or_else(|error| (json!({"bytes":0,"error":error}), Vec::new()));
        Ok((
            crate::delivery_frames::reply("KTX2", &description)?,
            payload,
        ))
    })
}

fn read_ktx2(encoded: &[u8], level: Option<u32>) -> Result<(Value, Vec<u8>), String> {
    let header = ktx2::header(encoded)?;
    let Some(level) = level else {
        return Ok((
            json!({"bytes":0,"width":header.width,"height":header.height,
            "levels":header.levels,"vkFormat":header.vk_format,"supercompression":header.supercompression}),
            Vec::new(),
        ));
    };
    let (width, height) = header.mip_dimensions(level)?;
    let info = superspec_codec::image::Info {
        width,
        height,
        mime: ktx2::MIME,
    };
    info.pixels()?;
    let image = ktx2::decode_level(encoded, level)?;
    Ok((
        json!({"bytes":image.rgba.len(),"width":image.width,"height":image.height}),
        image.rgba,
    ))
}

fn read_encoded_png(
    source: [usize; 2],
    size: usize,
    input: &mut dyn Read,
) -> Result<Vec<u8>, String> {
    if !(26..=image::MAX_IMAGE_BYTES).contains(&size)
        || source[0]
            .checked_mul(source[1])
            .is_none_or(|pixels| pixels > MAX_FILTER_TEXELS)
    {
        return Err("Encoded delivery PNG exceeds its byte or texel budget.".into());
    }
    let mut encoded = Vec::new();
    input
        .take(size as u64)
        .read_to_end(&mut encoded)
        .map_err(|error| error.to_string())?;
    if encoded.len() != size {
        return Err("Encoded delivery PNG is incomplete.".into());
    }
    Ok(encoded)
}

fn decode_opaque_png(source: [usize; 2], encoded: &[u8]) -> Result<Image, String> {
    let info = image::info(encoded)?;
    if encoded.len() < 26
        || info.mime != "image/png"
        || [info.width, info.height] != source
        || encoded[24] != 8
        || !matches!(encoded[25], 2 | 6)
    {
        return Err(
            "Encoded delivery filter needs an 8-bit RGB or RGBA PNG at the declared dimensions."
                .into(),
        );
    }
    let base = image::decode(encoded)?;
    if base.rgba.chunks_exact(4).any(|pixel| pixel[3] != 255) {
        return Err("Encoded delivery filter needs opaque PNG pixels.".into());
    }
    Ok(base)
}

fn filter_role(
    name: &str,
    source: [usize; 2],
    target: [usize; 2],
    coverage_lanczos: bool,
) -> Result<Role, String> {
    let (role, _) = profile(name)?;
    if source
        .into_iter()
        .any(|edge| !(1..=ktx2::MAX_EDGE).contains(&edge))
        || (0..2).any(|axis| !(1..=source[axis]).contains(&target[axis]))
    {
        return Err("Delivery filter dimensions must fit the source texture.".into());
    }
    if coverage_lanczos
        && (role != Role::Pigment || (0..2).any(|axis| target[axis] < source[axis].div_ceil(4)))
    {
        return Err("Lanczos coverage filtering requires pigment and a reduction of at most four on each axis.".into());
    }
    Ok(role)
}

fn filter_pixels(
    name: &str,
    source: [usize; 2],
    target: [usize; 2],
    pixels: &mut dyn Read,
    single: bool,
    coverage_lanczos: bool,
) -> Result<Vec<u8>, String> {
    let role = filter_role(name, source, target, coverage_lanczos)?;
    filtered(
        &read_pixels(source, MAX_FILTER_TEXELS, pixels, single)?,
        target,
        role,
        coverage_lanczos,
    )
}

fn filtered(
    base: &Image,
    target: [usize; 2],
    role: Role,
    coverage_lanczos: bool,
) -> Result<Vec<u8>, String> {
    let image = if coverage_lanczos {
        texture::lanczos::resample(base, target, &|| false)?
    } else {
        texture::resample(base, target, role, &|| false)?
    };
    Ok(image.rgba)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encoded_filter_reads_only_opaque_png_at_the_declared_size() {
        let make = |alpha| {
            image::encode(&Image {
                width: 2,
                height: 1,
                rgba: vec![1, 33, 255, 255, 200, 42, 0, alpha],
                mime: "image/png",
            })
            .unwrap()
        };
        let data = make(255);
        let encoded = read_encoded_png([2, 1], data.len(), &mut data.as_slice()).unwrap();
        let image = decode_opaque_png([2, 1], &encoded).unwrap();
        let expected = filter_pixels(
            "color",
            [2, 1],
            [1, 1],
            &mut image.rgba.as_slice(),
            true,
            false,
        )
        .unwrap();
        assert_eq!(
            filtered(&image, [1, 1], Role::Pigment, false).unwrap(),
            expected
        );
        assert!(
            decode_opaque_png([1, 2], &encoded)
                .err()
                .unwrap()
                .contains("dimensions")
        );
        assert!(
            read_encoded_png([2, 1], data.len() + 1, &mut data.as_slice())
                .err()
                .unwrap()
                .contains("incomplete")
        );
        let data = make(128);
        assert!(
            decode_opaque_png([2, 1], &data)
                .err()
                .unwrap()
                .contains("opaque")
        );
    }

    #[test]
    fn complete_prepared_pixels_use_the_named_delivery_recipe() {
        let mut manifest = Vec::new();
        show(&mut manifest).unwrap();
        let manifest: Value = serde_json::from_slice(&manifest).unwrap();
        assert_eq!(manifest["maxFilterTexels"], 4096 * 4096);
        assert_eq!(
            manifest["profiles"]["color-etc1s"],
            manifest["profiles"]["emissive"]
        );
        assert_ne!(
            manifest["profiles"]["color"],
            manifest["profiles"]["normal"]
        );
        assert_eq!(manifest["profiles"]["data-small"]["rdo"], 2.);
        let original = [128, 128, 255, 255].repeat(32);
        let mut bytes = Vec::new();
        encode("normal", 8, 4, &mut original.as_slice(), &mut bytes).unwrap();
        let mip = ktx2::decode_level(&bytes, 3).unwrap();
        assert_eq!((mip.width, mip.height), (1, 1));
        assert!(
            mip.rgba[..3]
                .iter()
                .zip([128, 128, 255])
                .all(|(actual, expected)| actual.abs_diff(expected) <= 3)
        );
        for invalid in [&original[..original.len() - 1], &[0; 129]] {
            assert!(encode("data", 8, 4, &mut &*invalid, &mut Vec::new()).is_err());
        }
        assert!(encode("missing", 8, 4, &mut original.as_slice(), &mut Vec::new()).is_err());
    }

    #[test]
    fn distant_texels_use_the_named_profiles_sampling_role() {
        let pixels = [255, 128, 128, 255, 128, 255, 128, 255];
        let by_role = |name| {
            let mut result = Vec::new();
            filter(name, [2, 1], [1, 1], &mut pixels.as_slice(), &mut result).unwrap();
            result
        };
        assert_eq!(by_role("data"), [192, 192, 128, 255]);
        assert_eq!(by_role("normal"), [218, 218, 128, 255]);
        assert_eq!(by_role("color"), [205, 205, 128, 255]);
        assert!(
            filter(
                "data",
                [2, 1],
                [3, 1],
                &mut pixels.as_slice(),
                &mut Vec::new()
            )
            .is_err()
        );
    }

    #[test]
    fn atlas_pages_can_be_filtered_without_entering_basis() {
        let mut empty: &[u8] = &[];
        let mut result = Vec::new();
        assert!(
            filter("data", [4096, 4096], [1024, 1024], &mut empty, &mut result)
                .unwrap_err()
                .contains("complete RGBA8")
        );
        assert!(
            encode("data", 4096, 4096, &mut empty, &mut result)
                .unwrap_err()
                .contains("texel budget")
        );
    }
}
