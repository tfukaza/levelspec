//! Kowloon construction and lettering atlas recipes.
use superspec_codec::image::{self, Image};
pub mod lettering;
pub mod surfaces;

pub(crate) const TEXTURES: [&str; 6] =
    ["lettering", "metal", "sheet", "timber", "signboard", "rust"];
