//! Native duct geometry selected by the shipped product. Hosts supply measured frames
//! and charts, and publish the returned geometry through their own transport.

pub use crate::worldspec::themes::kowloon::items::duct_register::{
    Frame, Geometry as Register, build as register,
};

#[cfg(feature = "authoring")]
pub use crate::worldspec::themes::kowloon::authoring::{
    duct_branch::{Branch, Request as BranchRequest, TERMINAL_SIZE, build as branch},
    duct_panels::{
        Face as PanelFace, MAX_CONTACT_POINTS, MAX_FACES, MAX_OPENINGS, Opening as PanelOpening,
        Request as PanelRequest, Trim as PanelTrim, geometry as panels,
    },
};
