//! Convert the duct panel pipe record to native geometry and return its streams.

use serde::Deserialize;
use std::io::Read;
use superspec_engine::worldspec::shipped::duct::{
    self, MAX_CONTACT_POINTS, MAX_FACES, MAX_OPENINGS, PanelFace, PanelOpening, PanelRequest,
    PanelTrim,
};

use super::{frame, read_values};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    faces: usize,
    openings: usize,
    contact_points: usize,
    trim: TrimRecord,
    columns: f64,
    repeat: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TrimRecord {
    start: f64,
    count: f64,
}

pub(super) fn mesh(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    request: Request,
    cancelled: &dyn Fn() -> bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    if request.faces > MAX_FACES
        || request.openings > MAX_OPENINGS
        || request.contact_points > MAX_CONTACT_POINTS
    {
        return Err("Duct panel pipe request exceeds its input allowance.".into());
    }
    let read = |input: &mut _, scratch: &mut _, count| {
        read_values(input, scratch, count, f64::from_le_bytes)
    };
    let face_values = read(input, scratch, request.faces * 21)?;
    let opening_values = read(input, scratch, request.openings * 9)?;
    let points = read(input, scratch, request.contact_points * 3)?;
    let faces = face_values
        .as_chunks::<21>()
        .0
        .iter()
        .map(
            |&[
                ax,
                ay,
                az,
                bx,
                by,
                bz,
                cx,
                cy,
                cz,
                dx,
                dy,
                dz,
                nx,
                ny,
                nz,
                width,
                length,
                start,
                end,
                straight,
                lock,
            ]| {
                if !matches!(straight, 0. | 1.) || !matches!(lock, 0. | 1.) {
                    return Err("Invalid duct panel flags.".into());
                }
                Ok(PanelFace {
                    corners: [[ax, ay, az], [bx, by, bz], [cx, cy, cz], [dx, dy, dz]],
                    normal: [nx, ny, nz],
                    width,
                    length,
                    end_uv: [start, end],
                    straight: straight == 1.,
                    lock: lock == 1.,
                })
            },
        )
        .collect::<Result<Vec<_>, String>>()?;
    let openings = opening_values
        .as_chunks::<9>()
        .0
        .iter()
        .map(
            |&[nx, ny, nz, left, near, bottom, right, far, top]| PanelOpening {
                normal: [nx, ny, nz],
                min: [left, near, bottom],
                max: [right, far, top],
            },
        )
        .collect::<Vec<_>>();
    let geometry = duct::panels(
        PanelRequest {
            faces: &faces,
            openings: &openings,
            metal_points: points.as_chunks::<3>().0,
            trim: PanelTrim {
                start: request.trim.start,
                count: request.trim.count,
            },
            columns: request.columns,
            repeat: request.repeat,
        },
        cancelled,
    )?;
    let vertices = geometry.positions.len();
    let indices = geometry.indices.len();
    let mut payload = Vec::with_capacity((vertices * 8 + indices) * 4);
    for coordinate in geometry
        .positions
        .into_iter()
        .chain(geometry.normals)
        .flatten()
        .chain(geometry.uvs.into_iter().flatten())
    {
        let coordinate = coordinate as f32;
        if !coordinate.is_finite() {
            return Err("Duct panel geometry exceeds the Float32 output range.".into());
        }
        payload.extend_from_slice(&coordinate.to_le_bytes());
    }
    payload.extend(geometry.indices.into_iter().flat_map(u32::to_le_bytes));
    let reply = frame(
        &serde_json::json!({"vertices": vertices, "indices": indices, "bytes": payload.len()}),
    )?;
    Ok((reply, payload))
}
