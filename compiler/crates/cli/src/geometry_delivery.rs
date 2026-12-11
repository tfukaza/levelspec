//! Bounded pipe transport for the offline delivery geometry kernel.

use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    io::{self, Read},
};
use superspec_export::delivery::{
    compact,
    lod::{self, Stream},
    partition,
};
use superspec_model::lod::{
    partition::Policy,
    simplify::{self as reduction, Geometry, OptionFlag, Plan},
};
use superspec_types::limits::{
    MAX_FILE_BYTES, MAX_GEOMETRY_LOD_LEVELS, MAX_WORLD_INDICES, MAX_WORLD_VERTICES,
};

mod grass;

#[derive(Clone, Copy)]
pub(crate) enum Operation {
    Simplify,
    Compact,
    Partition,
    PaintLawn,
}

impl Operation {
    pub(crate) fn parse(name: &OsString) -> Option<Self> {
        match name.to_str()? {
            "simplify-delivery" => Some(Self::Simplify),
            "compact-delivery" => Some(Self::Compact),
            "partition-delivery" => Some(Self::Partition),
            "paint-lawn" => Some(Self::PaintLawn),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Simplify {
    vertices: usize,
    index_count: usize,
    weights: Vec<f32>,
    protected: bool,
    protect_through_meters: Option<f64>,
    #[serde(default)]
    plans: Vec<Plan>,
    direct: Option<Direct>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Direct {
    target: usize,
    error_meters: f64,
    flags: Vec<OptionFlag>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirectReply {
    count: usize,
    error_meters: f64,
    bytes: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Compact {
    geometry_bytes: usize,
    stride: usize,
    streams: Vec<InputStream>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InputStream {
    count: usize,
    compress: bool,
    component_bytes: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Partition {
    vertices: usize,
    streams: Vec<usize>,
    target_triangles: usize,
    maximum_cells: u8,
}

#[derive(Serialize)]
struct Reply {
    chains: Vec<Vec<Stream>>,
    bytes: usize,
}

pub(crate) fn run(operation: Operation, arguments: &[OsString]) -> Result<(), String> {
    if let (Operation::PaintLawn, [mode, width, depth, name]) = (operation, arguments)
        && mode == "--static"
    {
        use std::io::Write;

        let number = |text: &OsString| {
            text.to_str()
                .and_then(|text| text.parse::<f64>().ok())
                .ok_or("A static lawn requires dimensions in meters.")
        };
        let size = [number(width)?, number(depth)?];
        let name = name
            .to_str()
            .ok_or("A static lawn requires a UTF-8 name.")?;
        let bytes = grass::stock_asset(size, name, &crate::files::cancelled)?;
        return io::stdout().lock().write_all(&bytes).map_err(io_error);
    }
    if !arguments.is_empty() {
        return Err("Expected framed input on stdin with no command options.".into());
    }
    crate::delivery_frames::run("Geometry", |input, scratch| match operation {
        Operation::Simplify => {
            let request = parse(scratch)?;
            simplify(input, scratch, request, &crate::files::cancelled)
        }
        Operation::Compact => {
            let request = parse(scratch)?;
            compact(input, scratch, request, &crate::files::cancelled)
        }
        Operation::Partition => {
            let request = parse(scratch)?;
            partition(input, scratch, request)
        }
        Operation::PaintLawn => {
            let request = parse(scratch)?;
            grass::paint(input, scratch, request, &crate::files::cancelled)
        }
    })
}

fn parse<T: serde::de::DeserializeOwned>(data: &[u8]) -> Result<T, String> {
    serde_json::from_slice(data).map_err(|error| error.to_string())
}

fn simplify(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    request: Simplify,
    cancelled: &dyn Fn() -> bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    if request.vertices > MAX_WORLD_VERTICES
        || request.index_count > MAX_WORLD_INDICES
        || request.weights.len() > 32
        || request.plans.len() > MAX_GEOMETRY_LOD_LEVELS
        || request
            .plans
            .iter()
            .map(|plan| plan.levels.len())
            .sum::<usize>()
            > MAX_GEOMETRY_LOD_LEVELS
        || (request.index_count + request.vertices * (3 + request.weights.len())) * 4
            + if request.protected {
                request.vertices
            } else {
                0
            }
            > MAX_FILE_BYTES
    {
        return Err("Geometry request exceeds supported input limits.".into());
    }
    if request.direct.is_some() && !request.plans.is_empty() {
        return Err("Choose a direct geometry target or a set of delivery levels.".into());
    }
    if cancelled() {
        return Err("Geometry delivery cancelled.".into());
    }
    let indices = read_values(input, scratch, request.index_count, u32::from_le_bytes)?;
    let positions = read_values(input, scratch, request.vertices * 3, f32::from_le_bytes)?;
    let attributes = read_values(
        input,
        scratch,
        request.vertices * request.weights.len(),
        f32::from_le_bytes,
    )?;
    scratch.resize(
        if request.protected {
            request.vertices
        } else {
            0
        },
        0,
    );
    input.read_exact(scratch).map_err(io_error)?;
    let geometry = Geometry {
        indices: &indices,
        positions: &positions,
        attributes: &attributes,
        weights: &request.weights,
        protected: request.protected.then_some(scratch.as_slice()),
        protect_through_meters: request.protect_through_meters,
    };
    if let Some(direct) = request.direct {
        let level =
            reduction::decimate(geometry, direct.target, direct.error_meters, &direct.flags)?;
        if cancelled() {
            return Err("Geometry delivery cancelled.".into());
        }
        let count = level.indices.len();
        let bytes = count * 4;
        return Ok((
            frame(&DirectReply {
                count,
                error_meters: level.error_meters.into(),
                bytes,
            })?,
            level
                .indices
                .into_iter()
                .flat_map(u32::to_le_bytes)
                .collect(),
        ));
    }
    let (chains, payload) = lod::encode(geometry, &request.plans, cancelled)?;
    Ok((
        frame(&Reply {
            chains,
            bytes: payload.len(),
        })?,
        payload,
    ))
}

fn compact(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    request: Compact,
    cancelled: &dyn Fn() -> bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    if request.stride == 0
        || !request.geometry_bytes.is_multiple_of(request.stride)
        || request.geometry_bytes / request.stride > MAX_WORLD_VERTICES
        || request.geometry_bytes > MAX_FILE_BYTES
    {
        return Err("Invalid geometry compaction vertex layout.".into());
    }
    let mut total = request.geometry_bytes;
    for stream in &request.streams {
        if stream.count > MAX_WORLD_INDICES
            || !stream.count.is_multiple_of(3)
            || !matches!(stream.component_bytes, 2 | 4)
        {
            return Err("Invalid geometry compaction triangle count.".into());
        }
        total += stream.count * stream.component_bytes;
        if total > MAX_FILE_BYTES {
            return Err("Geometry compaction request exceeds its byte budget.".into());
        }
    }
    let mut source = vec![0; request.geometry_bytes];
    input.read_exact(&mut source).map_err(io_error)?;
    let streams = request
        .streams
        .into_iter()
        .map(|stream| {
            let indices = if stream.component_bytes == 2 {
                read_values(input, scratch, stream.count, |bytes| {
                    u32::from(u16::from_le_bytes(bytes))
                })?
            } else {
                read_values(input, scratch, stream.count, u32::from_le_bytes)?
            };
            Ok(compact::Indices {
                indices,
                compress: stream.compress,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let (reply, payload) = compact::pack(&source, request.stride, streams, cancelled)?;
    Ok((frame(&reply)?, payload))
}

fn partition(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    request: Partition,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    if request.vertices > MAX_WORLD_VERTICES
        || request.streams.len() > 1 + MAX_GEOMETRY_LOD_LEVELS
        || request
            .streams
            .iter()
            .any(|&n| n > MAX_WORLD_INDICES || !n.is_multiple_of(3))
        || request.vertices * 24 + request.streams.iter().sum::<usize>() * 4 > MAX_FILE_BYTES
    {
        return Err("Spatial partition request exceeds its byte budget.".into());
    }
    if crate::files::cancelled() {
        return Err("Geometry delivery cancelled.".into());
    }
    let positions = read_values(input, scratch, request.vertices * 3, f64::from_le_bytes)?;
    let streams = request
        .streams
        .into_iter()
        .map(|count| read_values(input, scratch, count, u32::from_le_bytes))
        .collect::<Result<Vec<_>, String>>()?;
    let streams: Vec<_> = streams.iter().map(Vec::as_slice).collect();
    let (record, payload) = partition::pack(
        positions.as_chunks::<3>().0,
        &streams,
        Policy {
            target_triangles: request.target_triangles,
            maximum_cells: request.maximum_cells,
        },
    )?;
    if crate::files::cancelled() {
        return Err("Geometry delivery cancelled.".into());
    }
    Ok((frame(&record)?, payload))
}

fn frame(reply: &impl Serialize) -> Result<Vec<u8>, String> {
    crate::delivery_frames::reply("Geometry", reply)
}

fn read_values<const N: usize, T>(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    count: usize,
    decode: fn([u8; N]) -> T,
) -> Result<Vec<T>, String> {
    const WORDS_PER_READ: usize = 16 * 1024;
    let mut result = Vec::with_capacity(count);
    scratch.resize(WORDS_PER_READ.min(count) * N, 0);
    while result.len() < count {
        let words = WORDS_PER_READ.min(count - result.len());
        let bytes = &mut scratch[..words * N];
        input.read_exact(bytes).map_err(io_error)?;
        result.extend(bytes.as_chunks::<N>().0.iter().copied().map(decode));
    }
    Ok(result)
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}
