//! Native source and deterministic generation contracts for the Rust compiler.
//! Source inspection is intentionally distinct from semantic or geometry validation.

pub mod architecture;
mod building;
pub mod diagnostic;
pub mod extensions;
mod floor;
pub mod format;
pub mod material;
pub mod material_catalog;
pub mod migration;
pub mod source;
pub mod studio_project;
