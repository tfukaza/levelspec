//! Native sheet-metal geometry prepared in the mounting frame supplied by the packer.

use super::{panels, parse};
use serde::Deserialize;
use std::io::Read;
use superspec_engine::worldspec::shipped::duct::{self, Frame};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Request {
    Register(Register),
    Branch(duct::BranchRequest),
    Panels(panels::Request),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Register {
    width: f64,
    height: f64,
    frame: Frame,
}

pub(super) fn mesh(
    input: &mut impl Read,
    scratch: &mut Vec<u8>,
    cancelled: &dyn Fn() -> bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    match parse(scratch)? {
        Request::Register(request) => register(request, cancelled),
        Request::Branch(request) => branch(request, cancelled),
        Request::Panels(request) => panels::mesh(input, scratch, request, cancelled),
    }
}

fn register(request: Register, cancelled: &dyn Fn() -> bool) -> Result<(Vec<u8>, Vec<u8>), String> {
    let geometry = duct::register(request.width, request.height, request.frame, cancelled)?;
    let mut payload = Vec::new();
    let slots: Vec<_> = geometry
        .meshes
        .into_iter()
        .map(|part| {
            let count = part.positions.len();
            for coordinate in part.positions.into_iter().chain(part.normals).flatten() {
                payload.extend_from_slice(&(coordinate as f32).to_le_bytes());
            }
            serde_json::json!({ "slot": part.material_slot, "count": count })
        })
        .collect();
    let response = crate::delivery_frames::reply(
        "Geometry",
        &serde_json::json!({
            "openingHalf": geometry.opening_half,
            "slots": slots,
            "bytes": payload.len(),
        }),
    )?;
    Ok((response, payload))
}

fn branch(
    request: duct::BranchRequest,
    cancelled: &dyn Fn() -> bool,
) -> Result<(Vec<u8>, Vec<u8>), String> {
    let duct::Branch { outlet, mesh } = duct::branch(request, cancelled)?;
    let count = mesh.positions.len();
    let mut payload = Vec::with_capacity(count * 8 * size_of::<f32>());
    for coordinate in mesh
        .positions
        .into_iter()
        .chain(mesh.normals)
        .flatten()
        .chain(mesh.uvs.into_iter().flatten())
    {
        payload.extend_from_slice(&(coordinate as f32).to_le_bytes());
    }
    let response = crate::delivery_frames::reply(
        "Geometry",
        &serde_json::json!({
            "outlet": outlet,
            "terminalSize": duct::TERMINAL_SIZE,
            "count": count,
            "bytes": payload.len(),
        }),
    )?;
    Ok((response, payload))
}
