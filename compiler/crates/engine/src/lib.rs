//! Portable architectural compilation. No filesystem, renderer or JavaScript dependencies.
pub mod architecture;
pub(crate) use superspec_asset_kernels::assets;
pub mod authoring;
#[doc(hidden)]
pub mod budgets;
pub(crate) mod construction;
pub use superspec_asset_kernels::geometry_recipes;
pub mod lighting;
pub mod materialspec;
pub mod reconstruction;
mod resolve;
pub mod review;
pub mod runtime;
mod session;
pub mod source;
pub mod studiospec;
pub mod style;
pub use session::{CacheStats, ItemStats, Session, SessionCacheStats};
pub mod tracing;
pub mod treespec;
pub mod validation;
pub mod visibility;
pub mod worldspec;
use superspec_aml::diagnostic::Diagnostic;

pub use superspec_model::{Asset, ExportFace, ExportSolid, LightmapAtlas, Manifest, Mesh, Scene};
use superspec_model::{MAX_SCENE_IMAGE_BYTES, MAX_SCENE_IMAGE_PIXELS};

pub use worldspec::shipped::{
    compile, compile_collision_with_assets, compile_with_assets, compile_with_registry,
    library_assets, library_assets_with,
};

/// Both targets return the same framed result, including source diagnostics on failure.
pub fn compile_packet(source: &str, revision: u32) -> Vec<u8> {
    result_packet(compile(source, revision), revision)
}

/// Frames both successful output and source failures without publishing partial geometry.
pub fn result_packet(result: Result<Scene, Diagnostic>, revision: u32) -> Vec<u8> {
    match result {
        Ok(scene) => scene.packet(),
        Err(diagnostic) => {
            let mut scene = Scene::empty(revision, "superspec-rust-architecture-v1");
            scene.manifest.diagnostics.push(diagnostic);
            scene.packet()
        }
    }
}
