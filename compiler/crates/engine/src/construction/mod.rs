//! AML architecture lowering and the interface to building generation policies.
pub(crate) const STAIR_ITEM: &str = "@standard/tokyo-office/stair.geometry.json";
mod assets;
pub(crate) mod build;
#[cfg(test)]
mod composition_tests;
mod floorplan;
mod framed_shell;
mod graphic_pop;
mod interior;
mod modern_industrial;
mod plaza;
mod procedural;
pub(crate) mod standard;
mod visual_lod;
