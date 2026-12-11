//! Filesystem-free CLI adapter for delivery atlas layout and pixels.
use serde::Deserialize;
use serde_json::json;
use std::io::{Read, Write};
use superspec_export::delivery::atlas;
use superspec_export::delivery::atlas::pixels::{Chart, MAX_PIXELS, Sampling, receiver};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    limit: usize,
    cells: Vec<atlas::Cell>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReceiverRequest {
    limit: usize,
    padding: usize,
    groups: Vec<ReceiverGroup>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RectangleRequest {
    limit: usize,
    alignment: usize,
    cells: Vec<atlas::RectangleCell>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReceiverGroup {
    receivers: Vec<Vec<[usize; 2]>>,
    grouped: bool,
}

pub(super) fn run(input: &mut dyn Read, output: &mut dyn Write) -> Result<(), String> {
    let request: Request = serde_json::from_reader(input.take(16 * 1024 * 1024))
        .map_err(|error| format!("Invalid atlas layout input: {error}"))?;
    let layout = atlas::pack(&request.cells, request.limit)?;
    serde_json::to_writer(output, &layout).map_err(|error| error.to_string())
}

pub(super) fn receivers(input: &mut dyn Read, output: &mut dyn Write) -> Result<(), String> {
    let request: ReceiverRequest = serde_json::from_reader(input.take(16 * 1024 * 1024))
        .map_err(|error| format!("Invalid receiver atlas layout input: {error}"))?;
    let pages = request
        .groups
        .into_iter()
        .map(|group| {
            atlas::pack_receiver_charts(
                &group.receivers,
                request.limit,
                request.padding,
                group.grouped,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;
    serde_json::to_writer(output, &pages).map_err(|error| error.to_string())
}

pub(super) fn rectangles(input: &mut dyn Read, output: &mut dyn Write) -> Result<(), String> {
    let request: RectangleRequest = serde_json::from_reader(input.take(16 * 1024 * 1024))
        .map_err(|error| format!("Invalid rectangular atlas layout input: {error}"))?;
    let pages = atlas::pack_rectangles(&request.cells, request.limit, request.alignment)?;
    serde_json::to_writer(output, &pages).map_err(|error| error.to_string())
}

pub(super) fn fill(
    size: [usize; 2],
    input: &mut dyn Read,
    output: &mut dyn Write,
) -> Result<(), String> {
    const MAX_TEXELS: usize = 16 * 1024 * 1024;
    let count = size[0]
        .checked_mul(size[1])
        .filter(|count| (1..=MAX_TEXELS).contains(count))
        .ok_or("Atlas fill exceeds the prepared pixel budget.")?;
    let mut rgba = vec![0; count * 4];
    let mut coverage = vec![0; count];
    input
        .read_exact(&mut rgba)
        .map_err(|error| error.to_string())?;
    input
        .read_exact(&mut coverage)
        .map_err(|error| error.to_string())?;
    if input.read(&mut [0]).map_err(|error| error.to_string())? != 0 {
        return Err("Atlas fill received trailing bytes.".into());
    }
    atlas::fill_uncharted(&mut rgba, size, &coverage)?;
    output.write_all(&rgba).map_err(|error| error.to_string())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChartRequest {
    size: [usize; 2],
    mode: Sampling,
}

pub(super) fn charts() -> Result<(), String> {
    crate::delivery_frames::run("Atlas", |input, scratch| {
        let request: ChartRequest =
            serde_json::from_slice(scratch).map_err(|error| error.to_string())?;
        let pixels = resample(request, input, scratch)?;
        Ok((
            crate::delivery_frames::reply("Atlas", &json!({"bytes":pixels.len()}))?,
            pixels,
        ))
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PaintRequest {
    size: [usize; 2],
    padding: usize,
    role: receiver::Role,
}

pub(super) fn paint_receivers() -> Result<(), String> {
    crate::delivery_frames::run("Receiver atlas", |input, scratch| {
        let PaintRequest {
            size,
            padding,
            role,
        }: PaintRequest = serde_json::from_slice(scratch).map_err(|error| error.to_string())?;
        let source_count = size[0]
            .checked_mul(size[1])
            .filter(|count| (1..=MAX_PIXELS).contains(count))
            .ok_or("Receiver chart batch exceeds the source pixel budget.")?;
        if padding > receiver::MAX_PADDING
            || size
                .into_iter()
                .any(|n| n > superspec_codec::ktx2::MAX_EDGE)
        {
            return Err("Receiver chart source edge or padding exceeds its bounds.".into());
        }
        let mut count = [0; 4];
        input
            .read_exact(&mut count)
            .map_err(|error| error.to_string())?;
        let count = u32::from_le_bytes(count) as usize;
        if count == 0 || count > receiver::MAX_CHARTS {
            return Err("Expected from 1 to 100,000 receiver charts.".into());
        }
        let mut charts = Vec::with_capacity(count);
        let mut record = [0; 28];
        for _ in 0..count {
            input
                .read_exact(&mut record)
                .map_err(|error| error.to_string())?;
            let [x, y, w, h, gutter, tw, th] = std::array::from_fn(|i| {
                u32::from_le_bytes(record[i * 4..i * 4 + 4].try_into().unwrap()) as usize
            });
            charts.push(receiver::Chart {
                rect: [x, y, w, h],
                gutter,
                size: [tw, th],
            });
        }
        scratch.resize(source_count * 4, 0);
        input
            .read_exact(scratch)
            .map_err(|error| error.to_string())?;
        let bytes = receiver::paint(scratch, size, &charts, padding, role)?;
        Ok((
            crate::delivery_frames::reply("Receiver atlas", &json!({"bytes":bytes.len()}))?,
            bytes,
        ))
    })
}

fn resample(
    ChartRequest { size, mode }: ChartRequest,
    input: &mut dyn Read,
    rgba: &mut Vec<u8>,
) -> Result<Vec<u8>, String> {
    let source_count = size[0]
        .checked_mul(size[1])
        .filter(|count| (1..=MAX_PIXELS).contains(count))
        .ok_or("Atlas chart batch exceeds the source pixel budget.")?;
    let read = |input: &mut dyn Read, bytes: &mut [u8]| {
        input
            .read_exact(bytes)
            .map_err(|error| format!("Incomplete atlas chart input: {error}"))
    };
    let mut header = [0; 4];
    read(input, &mut header)?;
    let count = u32::from_le_bytes(header) as usize;
    if count == 0 || count > 100_000 {
        return Err("Expected from 1 to 100,000 atlas chart rectangles.".into());
    }
    let mut charts = Vec::with_capacity(count);
    let mut entry = [0; 40];
    for _ in 0..count {
        read(input, &mut entry)?;
        charts.push(Chart {
            source: std::array::from_fn(|i| {
                f64::from_le_bytes(entry[i * 8..(i + 1) * 8].try_into().unwrap())
            }),
            size: std::array::from_fn(|i| {
                u32::from_le_bytes(entry[32 + i * 4..36 + i * 4].try_into().unwrap()) as usize
            }),
        });
    }
    rgba.resize(source_count * 4, 0);
    read(input, rgba)?;
    atlas::pixels::resample_charts(rgba, size, &charts, mode)
}
