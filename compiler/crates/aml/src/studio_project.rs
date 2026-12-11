//! Portable, editable World Studio project entry. Build resources live in a separate index.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const WORLD_PROJECT_ENTRY: &str = "project.studio.json";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorldProject {
    pub schema_version: u32,
    pub kind: WorldProjectKind,
    pub entry: String,
    pub assets: BTreeMap<String, String>,
    /// StudioSpec project options and modules other than the separately stored AML.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub composition: Option<String>,
    pub lighting: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorldProjectKind {
    World,
}
