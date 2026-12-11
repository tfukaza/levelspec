//! Native delivery for TreeSpec definitions. Grass receives explicit authored ground.
use serde_json::json;
use std::path::Path;
use superspec_engine::Scene;

/// The flat, two-by-one-and-a-half-meter patch shown by the native foliage picker.
pub const GRASS_PREVIEW_SITE: &[u8] = br#"{
    "ground": {
        "positions": [[-1,-0.75,0], [1,-0.75,0], [1,0.75,0], [-1,0.75,0]],
        "indices": [0,1,2,0,2,3]
    }
}"#;

pub fn read(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    crate::files::read_bounded(path, limit).map_err(|failure| match failure {
        crate::files::Bounded::Io(error) => format!("Cannot read {}: {error}", path.display()),
        crate::files::Bounded::Exceeded => {
            format!("{} exceeds its size allowance.", path.display())
        }
    })
}

pub fn deliver(
    scene: Scene,
    action: &str,
    textures: superspec_export::Textures,
    cancelled: &dyn Fn() -> bool,
) -> Result<Vec<u8>, String> {
    match action {
        "collision" => superspec_export::glb(&scene, &superspec_export::Options {
            purpose: superspec_export::Purpose::Collision, cancelled, ..Default::default()
        }),
        "glb" | "glb-png" => superspec_export::glb(&scene, &superspec_export::Options{textures, cancelled, ..Default::default()}),
        "fbx" => superspec_export::fbx(&scene, &superspec_export::Options { cancelled, ..Default::default() }),
        "scene" => Ok(scene.packet()),
        "check" => Ok(json!({"schemaVersion":1,"success":scene.manifest.success,"id":scene.manifest.id,"batches":scene.manifest.batches.len(),"diagnostics":scene.manifest.diagnostics}).to_string().into_bytes()),
        _ => Err("Unsupported foliage operation.".into()),
    }
}
