//! Offline authoring of Kowloon recipes and item catalogs.
pub mod bulkhead_reflection;
mod cabinet_finishes;
pub mod casement_finishes;
pub(crate) mod duct_branch;
pub(crate) mod duct_panels;
pub mod fixture_finishes;
pub mod grille_frame;
pub mod intrinsic;
pub mod kit;
pub(crate) mod maintenance;
pub mod marking_art;
pub(crate) mod masonry;
#[path = "wayfinding/ochre.rs"]
pub mod ochre;
pub mod prop_textures;
pub mod vine_leaves;
pub(crate) mod vines;
use superspec_codec::image::{self, Image};
pub mod bags;
pub mod liquor_meshes;

pub mod appearances;
pub mod clean_stock;
pub mod refine;
pub mod stock;

use crate::materialspec::{
    authoring::{Files, Inputs, sampling::mix},
    noise::{lattice_hash, smooth_step, value_noise},
};
pub mod atlas;
pub mod stock_meshes;
pub(crate) mod street_tree;
