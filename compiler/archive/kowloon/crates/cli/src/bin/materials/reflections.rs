//! Authoring transport for optional prepared panoramas of a captured reflection field.
use crate::files::{Bounded, read_bounded};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;
use superspec_lightingspec::panorama;

const MAX_CAPTURE_FIELD_BYTES: usize = 8 * 256 * 256 * 12 + 64 * 1024;

pub(super) fn prepare(path: &Path, include_strong: bool) -> Result<Vec<u8>, String> {
    let input = read_bounded(path, MAX_CAPTURE_FIELD_BYTES).map_err(|error| match error {
        Bounded::Io(error) => format!("{}: {error}", path.display()),
        Bounded::Exceeded => format!("{} exceeds the capture field byte budget.", path.display()),
    })?;
    let mut record: Value = serde_json::from_slice(&input).map_err(|error| error.to_string())?;
    if record["version"].as_u64() != Some(1) || !record["encoding"].is_null() {
        return Err("Reflection preparation requires a version 1 sRGB8 capture field.".into());
    }
    let edge = |key: &str| {
        record[key]
            .as_u64()
            .filter(|edge| (1..=256).contains(edge))
            .map(|edge| edge as usize)
            .ok_or_else(|| format!("Reflection capture has invalid {key}."))
    };
    let dimensions = [edge("width")?, edge("height")?];
    let profile = if include_strong { "strong" } else { "filtered" };
    let key_prefix = format!(
        "reflection-layers-v1\0{}x{}\0{profile}\0",
        dimensions[0], dimensions[1]
    );
    let length = dimensions[0] * dimensions[1] * 4;
    let probes = record["probes"]
        .as_array_mut()
        .filter(|rows| (1..=8).contains(&rows.len()))
        .ok_or("A capture field has one to eight probes.")?;
    for (index, probe) in probes.iter_mut().enumerate() {
        let raw = probe["rgb"]
            .as_str()
            .filter(|rgb| rgb.len() == length)
            .ok_or_else(|| format!("Reflection capture {index} has incomplete RGB8 pixels."))?;
        let raw = STANDARD
            .decode(raw)
            .map_err(|error| format!("Reflection capture {index}: {error}"))?;
        let layers = panorama::captured_layers(&raw, dimensions, include_strong)?;
        let mut key = Sha256::new();
        key.update(&key_prefix);
        key.update(&raw);
        let mut output = json!({"filtered": STANDARD.encode(layers.filtered),
            "sourceKey": format!("{:x}", key.finalize())});
        if let Some(strong) = layers.strong {
            output["strong"] = json!(STANDARD.encode(strong));
        }
        probe["preparedLayers"] = output;
    }
    record["preparedLayersVersion"] = json!(1);
    serde_json::to_vec(&record).map_err(|error| error.to_string())
}
