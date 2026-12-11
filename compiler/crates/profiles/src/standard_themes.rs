use std::{collections::BTreeMap, sync::OnceLock};

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum StandardPalette {
    Painterly,
    Photographic,
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StandardTheme {
    pub palette: StandardPalette,
    #[serde(default)]
    pub industrial_buildings: bool,
}

pub fn standard_theme(name: &str) -> Option<StandardTheme> {
    static THEMES: OnceLock<BTreeMap<String, StandardTheme>> = OnceLock::new();
    THEMES
        .get_or_init(|| {
            serde_json::from_str(include_str!("standard_themes.json")).expect("Standard selectors")
        })
        .get(name)
        .copied()
}
