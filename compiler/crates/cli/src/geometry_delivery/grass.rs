//! Offline draping of painted grass marks over the delivered lawn receiver.

use serde::{Deserialize, Serialize};
use std::io::Read;
use superspec_engine::treespec::grass::TuftSurface;
use superspec_engine::treespec::looks::grass::{
    Parameters, ReceiverGrid, atlas, fallback, paint_lawn,
};
use superspec_types::limits::MAX_WORLD_VERTICES;

use super::{frame, read_values};

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum Request {
    Receiver(Receiver),
    Atlas(Atlas),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Receiver {
    size: [f64; 2],
    cells: [usize; 2],
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Atlas {
    seed: u32,
    blur: f64,
}

#[derive(Serialize)]
struct Reply {
    layers: [usize; 3],
    bytes: usize,
}

pub(super) fn paint(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    request: Request,
    cancelled: &dyn Fn() -> bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    match request {
        Request::Receiver(receiver) => drape(input, scratch, receiver, cancelled),
        Request::Atlas(stamp) => {
            let image = atlas::raster(stamp.seed, stamp.blur, cancelled)?;
            let payload = superspec_codec::image::encode_small_cancellable(&image, cancelled)?;
            let record = serde_json::json!({"bytes":payload.len(),"width":image.width,"height":image.height});
            Ok((frame(&record)?, payload))
        }
    }
}

pub(super) fn stock_asset(
    size: [f64; 2],
    name: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<u8>, String> {
    use serde_json::json;
    if name.trim().is_empty() || name.len() > 256 {
        return Err("A static lawn requires a name of 1 to 256 bytes.".into());
    }
    let stock_lawn = fallback::stock_lawn(size, cancelled)?;
    let image = superspec_codec::image::encode_small_cancellable(&stock_lawn.pigment, cancelled)?;
    let cutoff = TuftSurface::default().highlight_alpha_cutoff;
    let materials = [
        json!({"name":"Rolling olive turf", "pbrMetallicRoughness":{"metallicFactor":0,"roughnessFactor":0.96}}),
        json!({"name":"Soft olive grass", "pbrMetallicRoughness":{"metallicFactor":0,"roughnessFactor":0.96,"baseColorTexture":{"index":0}},
            "alphaMode":"BLEND", "extras":{"materialSpec":{"version":2,"castsShadow":false}}}),
        json!({"name":"Tall grass tips", "pbrMetallicRoughness":{"metallicFactor":0,"roughnessFactor":0.96,"baseColorTexture":{"index":0}},
            "alphaMode":"MASK", "alphaCutoff":cutoff}),
    ];
    let primitives = std::array::from_fn::<_, 3, _>(|index| (&stock_lawn.geometry[index], index));
    let [width, depth] = size;
    let cells = stock_lawn.cells;
    superspec_export::mesh_asset(
        &superspec_export::MeshAsset {
            name,
            primitives: &primitives,
            materials: &materials,
            images: &[(&image, "image/png")],
            scene_extras: json!({"treeSpecPaintedLawn":{"version":1,"width":width,"depth":depth,"cells":cells}}),
        },
        &superspec_export::Options {
            cancelled,
            ..superspec_export::Options::default()
        },
    )
}

fn drape(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    request: Receiver,
    cancelled: &dyn Fn() -> bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let [columns, rows] = request.cells;
    let count = columns
        .checked_add(1)
        .and_then(|width| {
            rows.checked_add(1)
                .and_then(|height| width.checked_mul(height))
        })
        .filter(|&count| count <= MAX_WORLD_VERTICES)
        .ok_or("Painted lawn relief exceeds its vertex budget.")?;
    let positions = read_values(input, scratch, count * 3, f32::from_le_bytes)?;
    let normals = read_values(input, scratch, count * 3, f32::from_le_bytes)?;
    let colors = read_values(input, scratch, count * 3, f32::from_le_bytes)?;
    let layers = paint_lawn(
        &ReceiverGrid {
            size: request.size,
            cells: request.cells,
            positions: positions.as_chunks::<3>().0,
            normals: normals.as_chunks::<3>().0,
            colors: colors.as_chunks::<3>().0,
        },
        Parameters::default(),
        cancelled,
    )?;
    let counts = layers.each_ref().map(Vec::len);
    let mut payload = Vec::with_capacity(counts.iter().sum::<usize>() * 13 * 4);
    for painted in layers.into_iter().flatten() {
        let tuft = painted.tuft;
        let [x, y, z] = tuft.root;
        let [nx, ny, nz] = tuft.receiving_normal;
        let [r, g, b] = painted.pigment;
        // Existing published receiver streams are in glTF Y-up coordinates.
        let record = [
            x,
            z,
            -y,
            nx,
            nz,
            -ny,
            r,
            g,
            b,
            tuft.height,
            tuft.width,
            f32::from(tuft.stamp),
            tuft.rank,
        ];
        for value in record {
            payload.extend_from_slice(&value.to_le_bytes());
        }
    }
    Ok((
        frame(&Reply {
            layers: counts,
            bytes: payload.len(),
        })?,
        payload,
    ))
}
