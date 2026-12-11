//! Transform the baker's patchable texels into immutable delivery planes, one spatial page at a time.

use super::pages::{PageHeader, Pages, Span};
use superspec_types::baked_resources::COMPACT_TRANSPORT_BYTES;
use superspec_types::color::REC709_LUMINANCE;

pub(super) struct Page {
    pub head: PageHeader,
    pub span: Span,
    /// Stored bytes of luminance, chroma, sky and sun visibility.
    pub plane_lengths: [usize; 4],
    /// The same planes before compression, which is what the reader allocates.
    pub raw_lengths: [usize; 4],
}

/// The raw 8-bit planes compress about tenfold, so every bake stores them compressed.
/// Block-compressed HDR luminance already has its GPU encoding and stays as it is.
fn compress(plane: &[u8]) -> Result<Vec<u8>, String> {
    use std::io::Write;
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
    encoder.write_all(plane).map_err(|e| e.to_string())?;
    encoder.finish().map_err(|e| e.to_string())
}

pub(super) fn pack(source: &mut Pages, output: &mut Pages, hdr: bool) -> Result<Vec<Page>, String> {
    let mut packed = Vec::with_capacity(source.entries.len());
    for index in 0..source.entries.len() {
        if super::cancelled() {
            return Err("Lighting bake cancelled.".into());
        }
        let page = source.entries[index];
        let [width, height] = [
            page.head.layout.width as usize,
            page.head.layout.height as usize,
        ];
        let [transport, shadow] = page.planes();
        let read_error = |e| format!("Cannot read lightmap page {index}: {e}");
        let raw = source.read(transport).map_err(read_error)?;
        let shadow = source.read(shadow).map_err(read_error)?;
        let (luma, chroma, sky) = split(&raw, width, height, hdr)
            .map_err(|e| format!("Cannot encode lightmap page {index}: {e}"))?;
        let raw_lengths = [luma.len(), chroma.len(), sky.len(), shadow.len()];
        let encode_error = |e| format!("Cannot compress lightmap page {index}: {e}");
        let luma = if hdr { luma } else { compress(&luma).map_err(encode_error)? };
        let chroma = compress(&chroma).map_err(encode_error)?;
        let sky = compress(&sky).map_err(encode_error)?;
        let shadow = compress(&shadow).map_err(encode_error)?;
        let planes = [&luma[..], &chroma, &sky, &shadow];
        let span = output
            .append(&planes)
            .map_err(|e| format!("Cannot store lightmap page {index}: {e}"))?;
        packed.push(Page {
            head: page.head,
            span,
            plane_lengths: planes.map(|plane| plane.len()),
            raw_lengths,
        });
    }
    Ok(packed)
}

fn half(bits: u16) -> f32 {
    let exponent = u32::from(bits >> 10);
    let mantissa = u32::from(bits & 1023);
    if exponent == 0 {
        return mantissa as f32 / 16_777_216.0;
    }
    f32::from_bits(((exponent + 112) << 23) | (mantissa << 13))
}

fn split(
    raw: &[u8],
    width: usize,
    height: usize,
    hdr: bool,
) -> Result<(Vec<u8>, Vec<u8>, Vec<u8>), String> {
    let texel = |x, y| -> &[u8] {
        let byte = (y * width + x) * COMPACT_TRANSPORT_BYTES;
        &raw[byte..byte + COMPACT_TRANSPORT_BYTES]
    };
    let luma = |pixel: &[u8]| half(u16::from_le_bytes([pixel[0], pixel[1]]));
    let (cw, ch) = (width.div_ceil(2), height.div_ceil(2));
    let mut chroma = Vec::with_capacity(cw * ch * 2);
    for y in 0..ch {
        for x in 0..cw {
            let mut weighted = [0.0; 2];
            let mut total = 0.0;
            for sy in 2 * y..(2 * y + 2).min(height) {
                for sx in 2 * x..(2 * x + 2).min(width) {
                    let p = texel(sx, sy);
                    let (r, b) = (f32::from(p[2]), f32::from(p[3]));
                    let shares = [r, 255.0 - r - b, b];
                    let brightness = shares
                        .iter()
                        .zip(REC709_LUMINANCE)
                        .map(|(&share, coefficient)| share * coefficient as f32)
                        .sum::<f32>();
                    // Chromaticity divides by RGB's sum. Recover that sum before aggregating
                    // color, so a saturated bright blue contributes all of its energy.
                    let weight = luma(p) * 255.0 / brightness;
                    for channel in 0..2 {
                        weighted[channel] += weight * f32::from(p[2 + channel]);
                    }
                    total += weight;
                }
            }
            let [r, b] = if total > 0.0 {
                weighted.map(|value| (value / total).round() as u8)
            } else {
                [85; 2]
            };
            chroma.extend([r, b.min(255 - r)]);
        }
    }
    let pixels = || raw.chunks_exact(COMPACT_TRANSPORT_BYTES);
    let sky = pixels().map(|pixel| pixel[4]).collect();
    let luma = if hdr {
        let (w, h) = (width.next_multiple_of(4), height.next_multiple_of(4));
        let pixels = (0..h)
            .flat_map(|y| (0..w).map(move |x| luma(texel(x.min(width - 1), y.min(height - 1)))))
            .collect::<Vec<_>>();
        superspec_codec::ktx2::encode_hdr_luminance(w, h, &pixels)?
    } else {
        pixels().flat_map(|pixel| [pixel[0], pixel[1]]).collect()
    };
    Ok((luma, chroma, sky))
}
