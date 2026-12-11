//! MaterialSpec compilation with LevelSpec's city library as the source resolver.
pub use superspec_asset_kernels::materialspec::*;

pub mod program {
    pub use superspec_asset_kernels::materialspec::program::*;

    pub fn apply_edit(sources: &Sources, module: &str, op: &EditOp) -> Result<Edited, EditFailure> {
        apply_with_library(sources, module, op, &library)
    }

    fn library(key: &str) -> Option<String> {
        superspec_catalog::material_module(key).map(str::to_owned)
    }

    pub fn compile(sources: &Sources) -> Result<Program, Vec<ProgramDiagnostic>> {
        compile_with_library(sources, &library)
    }
}
