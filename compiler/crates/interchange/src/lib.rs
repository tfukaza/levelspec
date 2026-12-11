//! Portable editor handoff used by the LevelSpec CLI and both browser compiler hosts.
use superspec_engine::studiospec::audit::Audited;
use superspec_export::{Instancing, Options, Purpose};

/// Encode the visual geometry, canonical collision and sampled navigation of one accepted revision.
pub fn encode(scene: &Audited, cancelled: &(dyn Fn() -> bool + Sync)) -> Result<Vec<u8>, String> {
    let visual = superspec_export::glb(
        scene,
        &Options {
            instancing: Instancing::Nodes,
            cancelled,
            ..Default::default()
        },
    )?;
    let collision = superspec_export::glb(
        scene,
        &Options {
            purpose: Purpose::Collision,
            cancelled,
            ..Default::default()
        },
    )?;
    let navigation = serde_json::to_vec(&scene.manifest.validation.as_ref().map(|v| &v.navigation))
        .map_err(|e| e.to_string())?;
    let mut frame = b"LSA1".to_vec();
    for bytes in [&visual, &collision, &navigation] {
        frame.extend_from_slice(
            &u32::try_from(bytes.len())
                .map_err(|_| "Asset export exceeds 4 GiB.")?
                .to_le_bytes(),
        );
    }
    frame.extend(visual);
    frame.extend(collision);
    frame.extend(navigation);
    Ok(frame)
}
