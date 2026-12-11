//! Construction policies for Standard authored layouts and catalog items.
use super::{modern_industrial, procedural};
use crate::{
    architecture::build::PhysicalBuild, construction::build::ThemeAdapter,
    materialspec::program::MaterialRequest,
};
use std::collections::BTreeMap;
use superspec_profiles::StandardPalette;
use superspec_types::{
    architecture::{Node, Value},
    diagnostic::Diagnostic,
    material::Material,
};

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Finish {
    recipe: Option<MaterialRequest>,
    color: Option<String>,
    roughness: Option<f64>,
    metalness: Option<f64>,
    emissive: Option<String>,
    emissive_strength: Option<f64>,
    preview_resolution: Option<f64>,
    texel_density: Option<f64>,
}

impl Finish {
    fn apply_defaults(&self, node: &mut Node) {
        for (name, value) in [
            ("color", self.color.clone().map(Value::Text)),
            ("roughness", self.roughness.map(Value::Number)),
            ("metalness", self.metalness.map(Value::Number)),
            ("emissive", self.emissive.clone().map(Value::Text)),
            (
                "emissive-strength",
                self.emissive_strength.map(Value::Number),
            ),
            (
                "recipe-preview-resolution",
                self.preview_resolution.map(Value::Number),
            ),
            (
                "recipe-texel-density",
                self.texel_density.map(Value::Number),
            ),
        ] {
            if let Some(value) = value {
                node.attributes.entry(name.into()).or_insert(value);
            }
        }
        // A flat finish is fully resolved by the ordinary AML material reader.
        if self.recipe.is_none()
            && ![
                "recipe-parameters",
                "recipe-mapping",
                "recipe-preview-resolution",
                "recipe-texel-density",
            ]
            .iter()
            .any(|key| node.attributes.contains_key(*key))
        {
            node.attributes.remove("role");
        }
    }
}

#[derive(Default, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Standard {
    #[serde(skip)]
    industrial_buildings: Option<modern_industrial::Industrial>,
    lighting: Option<String>,
    finishes: BTreeMap<String, Finish>,
    plants: BTreeMap<String, String>,
    item_parameters: BTreeMap<String, crate::geometry_recipes::definition::Values>,
}

impl Standard {
    fn style(source: &str) -> Self {
        let mut theme: Self = serde_json::from_str(source).expect("Standard theme");
        let common: BTreeMap<String, Finish> =
            serde_json::from_str(include_str!("shared-finishes.json"))
                .expect("Standard shared finishes");
        for (role, finish) in common {
            theme.finishes.entry(role).or_insert(finish);
        }
        theme
    }

    pub(crate) fn photographic() -> Self {
        Self::style(include_str!("photographic.theme.json"))
    }

    pub(crate) fn painterly() -> Self {
        Self::style(include_str!("painterly.theme.json"))
    }

    pub(crate) fn with_industrial_buildings(mut self, palette: Option<StandardPalette>) -> Self {
        self.industrial_buildings = palette.map(modern_industrial::Industrial::new);
        self
    }
}

/// An explicitly selected office brings its finishes even in a scene without an industrial theme.
pub(crate) fn office_asset(root: &Node) -> &'static dyn procedural::Theme {
    use std::sync::OnceLock;
    static PAINTERLY: OnceLock<modern_industrial::Industrial> = OnceLock::new();
    static PHOTO: OnceLock<modern_industrial::Industrial> = OnceLock::new();
    let palette = root
        .text("theme")
        .and_then(superspec_profiles::standard_theme)
        .map_or(StandardPalette::Painterly, |theme| theme.palette);
    let slot = match palette {
        StandardPalette::Painterly => &PAINTERLY,
        StandardPalette::Photographic => &PHOTO,
    };
    slot.get_or_init(|| modern_industrial::Industrial::new(palette))
}

pub(super) fn office_palette(palette: StandardPalette) -> &'static Standard {
    use std::sync::OnceLock;
    static PAINTERLY: OnceLock<Standard> = OnceLock::new();
    static PHOTO: OnceLock<Standard> = OnceLock::new();
    match palette {
        StandardPalette::Painterly => PAINTERLY.get_or_init(Standard::painterly),
        StandardPalette::Photographic => PHOTO.get_or_init(Standard::photographic),
    }
}

impl Standard {
    pub(super) fn bind_office_finish(&self, node: &mut Node, role: &str) -> Result<(), Diagnostic> {
        let finish = self.finishes.get(role).ok_or_else(|| {
            node.fail(
                "AML_CONSTRUCTION",
                format!("No industrial office finish {role}."),
            )
        })?;
        finish.apply_defaults(node);
        if let Some(recipe) = &finish.recipe {
            node.attributes.remove("role");
            node.attributes
                .insert("recipe".into(), Value::Text(recipe.entry.clone()));
            node.attributes.insert(
                "recipe-parameters".into(),
                Value::Text(serde_json::to_string(&recipe.parameters).unwrap()),
            );
            if let Some(mapping) = recipe.mapping {
                let value = serde_json::to_value(mapping).unwrap();
                node.attributes.insert(
                    "recipe-mapping".into(),
                    Value::Text(value.as_str().unwrap().into()),
                );
            }
        }
        Ok(())
    }
}

impl ThemeAdapter for Standard {
    fn building_theme(&self) -> Option<&dyn procedural::Theme> {
        self.industrial_buildings
            .as_ref()
            .map(|theme| theme as &dyn procedural::Theme)
    }

    fn expand_source(
        &self,
        document: &mut superspec_aml::architecture::Document,
    ) -> Result<(), Diagnostic> {
        if self.industrial_buildings.is_some() {
            modern_industrial::expand_legacy(document)?;
        }
        for node in document.declarations.values_mut() {
            if node.kind == "material"
                && node.text("recipe").is_none()
                && let Some(finish) = node.text("role").and_then(|role| self.finishes.get(role))
            {
                finish.apply_defaults(node);
            }
        }
        Ok(())
    }

    fn lighting_profile(&self) -> Option<&str> {
        self.lighting.as_deref()
    }

    fn finish(&self, role: &str) -> Option<&MaterialRequest> {
        self.finishes.get(role)?.recipe.as_ref()
    }

    fn plant(&self, role: &str) -> Option<&str> {
        self.plants.get(role).map(String::as_str)
    }

    fn item_parameters(&self, entry: &str) -> Option<&crate::geometry_recipes::definition::Values> {
        self.item_parameters.get(entry)
    }

    fn prepare(
        &mut self,
        physical: &PhysicalBuild<'_>,
        _materials: &[Material],
    ) -> Result<(), Diagnostic> {
        if let Some(city) = physical
            .root()
            .children
            .iter()
            .find(|node| node.kind == "city")
        {
            return Err(city.fail(
                "AML_THEME",
                "The Standard theme uses authored item placements.",
            ));
        }
        Ok(())
    }
}
