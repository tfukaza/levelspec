//! Shipped material definitions and image identities. Hosts supply the image bytes.
use std::{collections::BTreeMap, sync::OnceLock};
use superspec_types::asset::{
    FoliageAsset, FoliageHeader, FoliageKind, ImportBase, Metadata, resolve,
};
use superspec_types::material::Material;

/// Where `builtin:<role>` finishes live: `@standard/builtin/<role>.material.ts`.
const BUILTIN: &str = "@standard/builtin/";
pub use superspec_types::material::image_identity;

/// The record an image material declares: `export default defineImageMaterial({...});`, whose
/// argument is a JSON object of `Material` fields with images named by library key.
pub fn image_material(source: &str) -> Result<Material, String> {
    let start = source
        .find("export default defineImageMaterial(")
        .ok_or("An image material's default export is defineImageMaterial({ ... }).")?;
    let body = &source[start + "export default defineImageMaterial(".len()..];
    let end = body
        .rfind(");")
        .ok_or("defineImageMaterial takes one object.")?;
    let mut record: serde_json::Value =
        serde_json::from_str(&body[..end]).map_err(|error| error.to_string())?;
    fn images(value: &mut serde_json::Value) -> Result<(), String> {
        match value {
            serde_json::Value::String(text) if text.starts_with('@') => {
                *text = image_identity(text)
                    .ok_or_else(|| format!("{text} is not a standard library image."))?;
            }
            serde_json::Value::Array(items) => items.iter_mut().try_for_each(images)?,
            serde_json::Value::Object(fields) => fields.values_mut().try_for_each(images)?,
            _ => {}
        }
        Ok(())
    }
    images(&mut record)?;
    let material: Material =
        serde_json::from_value(record.clone()).map_err(|error| error.to_string())?;
    // A field the record type does not have would otherwise be dropped without a word.
    let read = serde_json::to_value(&material).map_err(|error| error.to_string())?;
    if let Some(field) = record
        .as_object()
        .into_iter()
        .flat_map(|fields| fields.keys())
        .find(|field| read.get(field.as_str()).is_none())
    {
        return Err(format!("Image materials have no field '{field}'."));
    }
    Ok(material)
}

fn catalog() -> &'static BTreeMap<String, Material> {
    static CATALOG: OnceLock<BTreeMap<String, Material>> = OnceLock::new();
    CATALOG.get_or_init(|| {
        ASSETS
            .iter()
            .filter_map(|asset| {
                let role = builtin_role(asset.key)?;
                let mut material = image_material(asset.text?)
                    .unwrap_or_else(|error| panic!("{}: {error}", asset.key));
                material.id = format!("builtin:{role}");
                Some((role.to_owned(), material))
            })
            .collect()
    })
}

fn builtin_role(key: &str) -> Option<&str> {
    key.strip_prefix(BUILTIN)?.strip_suffix(".material.ts")
}

/// Resolves a reserved material identity to an independent definition.
pub fn material(id: &str) -> Option<Material> {
    let role = id.strip_prefix("builtin:")?;
    catalog().get(role).cloned()
}

/// Only the generated standard image inventory enters the shipped namespace.
pub fn image_name(id: &str) -> Option<&str> {
    let name = id.strip_prefix("superspec-material:")?;
    ASSETS
        .iter()
        .filter_map(|asset| asset.key.strip_prefix("@standard/images/"))
        .any(|image| image == name)
        .then_some(name)
}

/// Shipped companion identities for coarse browser-side preloading of procedural recipes.
pub fn images() -> std::collections::BTreeSet<String> {
    catalog()
        .values()
        .flat_map(|m| m.companions().into_iter().map(str::to_owned))
        .collect()
}

/// One file of a shipped library: a source (`text`) or a binary companion that hosts load from
/// `source`, the path under the engine's `src` directory (the same path inside a package's
/// `libraries/` directory).
#[derive(Clone, Copy, Debug)]
pub struct Asset {
    /// `@<library>/<path>`, e.g. `@standard/modules/noise.material.ts`.
    pub key: &'static str,
    pub source: &'static str,
    pub text: Option<&'static str>,
}

include!(concat!(env!("OUT_DIR"), "/assets.rs"));

/// Every file of every shipped library, in key order within each library.
pub fn assets() -> &'static [Asset] {
    ASSETS
}

/// A shipped library file by its key.
pub fn asset(key: &str) -> Option<&'static Asset> {
    ASSETS.iter().find(|asset| asset.key == key)
}

/// Shipped material modules for source imports.
pub fn material_modules() -> std::collections::BTreeMap<String, String> {
    ASSETS
        .iter()
        .filter(|asset| asset.key.ends_with(".material.ts"))
        .filter_map(|asset| Some((asset.key.to_owned(), asset.text?.to_owned())))
        .collect()
}

/// Descriptions of shipped MaterialSpec modules with a declared metadata header.
pub fn material_metadata() -> Result<Vec<(&'static str, Metadata)>, String> {
    ASSETS
        .iter()
        .filter(|asset| asset.key.ends_with(".material.ts"))
        .filter_map(|asset| {
            let source = asset.text?;
            read_material_metadata(asset.key, source)
                .transpose()
                .map(|result| result.map(|metadata| (asset.key, metadata)))
        })
        .collect()
}

/// Read the optional one-line MaterialSpec header without compiling the recipe.
pub fn read_material_metadata(key: &str, source: &str) -> Result<Option<Metadata>, String> {
    const HEADER: &str = "export const meta = ";
    let Some((line, header)) = source.lines().enumerate().find_map(|(line, text)| {
        text.trim_end()
            .strip_prefix(HEADER)
            .map(|header| (line + 1, header))
    }) else {
        return Ok(None);
    };
    let json = header.strip_suffix(';').ok_or_else(|| {
        format!("{key}:{line}: Expected a one-line JSON metadata header ending with ';'.")
    })?;
    serde_json::from_str(json)
        .map(Some)
        .map_err(|error| format!("{key}:{line}: {error}"))
}

/// Resolves a material import the way the compiler does: `@` paths from their library's root,
/// others beside `from`.
pub fn resolve_import(from: &str, path: &str) -> String {
    resolve(from, path, ImportBase::Owner)
        .map(|key| {
            if key.ends_with(".ts") {
                key
            } else {
                key + ".ts"
            }
        })
        .unwrap_or_default()
}

/// `modules` plus every shipped library module they import, directly or through other library
/// modules: what a host supplies so a recipe can import `@<library>/...`.
pub fn with_library_imports(
    mut modules: std::collections::BTreeMap<String, String>,
) -> std::collections::BTreeMap<String, String> {
    let pending: Vec<String> = modules.keys().cloned().collect();
    add_library_imports(&mut modules, pending);
    modules
}

/// Resolve a material module for a standalone item, preferring the project's editable copy.
/// An explicit standard or own-library key can supply the module and its bundled imports.
pub fn item_material_source(
    entry: &str,
    item_entry: &str,
    modules: &mut BTreeMap<String, String>,
) -> Option<String> {
    if let Some(source) = modules.get(entry) {
        return Some(source.clone());
    }
    let own_library = item_entry
        .split_once('/')
        .filter(|(library, _)| library.starts_with('@'));
    if !entry.starts_with("@standard/")
        && !own_library.is_some_and(|(library, _)| {
            entry
                .split_once('/')
                .is_some_and(|(owner, _)| owner == library)
        })
    {
        return None;
    }
    let source = material_module(entry)?.to_owned();
    modules.insert(entry.to_owned(), source.clone());
    add_library_imports(modules, vec![entry.to_owned()]);
    Some(source)
}

fn add_library_imports(modules: &mut BTreeMap<String, String>, mut pending: Vec<String>) {
    while let Some(name) = pending.pop() {
        let text = modules[&name].clone();
        for line in text.lines() {
            let Some((_, rest)) = line.split_once("from \"") else {
                continue;
            };
            let Some((path, _)) = rest.split_once('"') else {
                continue;
            };
            if path.starts_with("@superspec/") {
                continue;
            }
            let key = resolve_import(&name, path);
            if modules.contains_key(&key) {
                continue;
            }
            if let Some(source) = material_module(&key) {
                modules.insert(key.clone(), source.to_owned());
                pending.push(key);
            }
        }
    }
}

/// Source of an explicitly named shipped MaterialSpec module.
pub fn material_module(key: &str) -> Option<&'static str> {
    key.ends_with(".material.ts").then(|| text(key)).flatten()
}

/// Every item definition a library ships, by key, as composed items name their sub-items.
pub fn item_definitions(library: &str) -> std::collections::BTreeMap<String, String> {
    let prefix = format!("@{library}/");
    ASSETS
        .iter()
        .filter(|asset| asset.key.starts_with(&prefix) && asset.key.ends_with(".geometry.json"))
        .filter_map(|asset| Some((asset.key.to_owned(), asset.text?.to_owned())))
        .collect()
}

/// A shipped library source by key.
pub fn text(key: &str) -> Option<&'static str> {
    asset(key)?.text
}

/// Prefer a host's current source, with embedded content for offline consumers.
pub fn supplied_text(
    key: &str,
    read: impl FnOnce() -> Result<std::sync::Arc<[u8]>, String>,
) -> Result<std::borrow::Cow<'static, str>, String> {
    match read() {
        Ok(bytes) => String::from_utf8(bytes.to_vec()).map(std::borrow::Cow::Owned)
            .map_err(|_| format!("Catalog source {key} must use UTF-8.")),
        Err(error) => text(key).map(std::borrow::Cow::Borrowed).ok_or(error),
    }
}

/// Registered content directories for hosts that read a checkout's current catalog.
pub fn source_roots(library: &str) -> &'static [String] {
    static ROOTS: OnceLock<Vec<(String, Vec<String>)>> = OnceLock::new();
    ROOTS.get_or_init(|| serde_json::from_str(include_str!("../libraries.json")).expect("valid catalog roots"))
        .iter().find(|(name, _)| name == library).map_or(&[], |(_, roots)| roots.as_slice())
}

/// Read the description of each shipped foliage source from its own definition.
pub fn foliage() -> Result<Vec<FoliageAsset>, String> {
    ASSETS
        .iter()
        .filter_map(|asset| {
            let kind = if asset.key.ends_with(".tree.json") {
                FoliageKind::Tree
            } else if asset.key.ends_with(".grass.json") {
                FoliageKind::Grass
            } else {
                return None;
            };
            Some(foliage_asset(asset, kind))
        })
        .collect()
}

fn foliage_asset(asset: &Asset, kind: FoliageKind) -> Result<FoliageAsset, String> {
    let header: FoliageHeader = serde_json::from_str(asset.text.unwrap_or_default())
        .map_err(|error| format!("{}: {error}", asset.key))?;
    if header.kind != kind {
        return Err(format!(
            "{}: Foliage kind must match the source suffix.",
            asset.key
        ));
    }
    if header.meta.as_ref().is_some_and(|meta| {
        meta.starter
            && meta
                .label
                .as_ref()
                .is_none_or(|label| label.trim().is_empty())
    }) {
        return Err(format!("{}: A foliage starter needs a label.", asset.key));
    }
    Ok(FoliageAsset {
        key: asset.key,
        header,
    })
}

/// Reads and validates a shipped style by key, such as `@standard/photoreal`.
pub fn style(key: &str) -> Result<superspec_types::style::Style, String> {
    let source = text(&format!("{key}.style.json")).ok_or_else(|| format!("No style {key}."))?;
    let style: superspec_types::style::Style =
        serde_json::from_str(source).map_err(|error| format!("{key}: {error}"))?;
    match style.validate().first() {
        Some(invalid) => Err(format!("{key}: {}: {}", invalid.field, invalid.message)),
        None => Ok(style),
    }
}

/// The keys of every shipped style.
pub fn styles() -> Vec<String> {
    ASSETS
        .iter()
        .filter_map(|asset| asset.key.strip_suffix(".style.json"))
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod material_tests {
    #[test]
    fn shipped_image_materials_use_versioned_live_operations() {
        let materials = super::catalog();
        assert!(!materials["bulkhead-spun-metal"].live.is_empty());
        for material in materials.values() {
            for operation in &material.live {
                assert_eq!(
                    operation.version,
                    superspec_types::material::LIVE_OPERATION_VERSION,
                    "{}: {}",
                    material.id,
                    operation.id
                );
            }
        }
    }
}

#[cfg(test)]
mod foliage_tests {
    use super::{Asset, FoliageKind, foliage, foliage_asset};

    #[test]
    fn shipped_records_read_optional_metadata_and_starters() {
        let foliage = foliage().unwrap();
        let street = foliage
            .iter()
            .find(|asset| asset.key == "@standard/trees/street.tree.json")
            .unwrap();
        assert_eq!(street.header.kind, FoliageKind::Tree);
        assert_eq!(street.header.version, 1);
        let meta = street.header.meta.as_ref().unwrap();
        assert_eq!(meta.label.as_deref(), Some("Street tree"));
        assert_eq!(meta.tags, ["urban"]);
        assert!(meta.starter);

        let standard: Vec<_> = foliage
            .iter()
            .filter(|asset| asset.key.starts_with("@standard/"))
            .map(|asset| asset.key)
            .collect();
        assert_eq!(
            standard,
            [
                "@standard/grass/painted-fescue.grass.json",
                "@standard/grass/painted-oatgrass.grass.json",
                "@standard/grass/painted-verge.grass.json",
                "@standard/grass/painted.grass.json",
                "@standard/trees/birch-twigged.tree.json",
                "@standard/trees/industrial-courtyard/painterly-young.tree.json",
                "@standard/trees/industrial-courtyard/painterly.tree.json",
                "@standard/trees/industrial-courtyard/photographic-young.tree.json",
                "@standard/trees/industrial-courtyard/photographic.tree.json",
                "@standard/trees/painterly/boxwood-mound.tree.json",
                "@standard/trees/painterly/columnar-aspen.tree.json",
                "@standard/trees/painterly/dogwood-thicket.tree.json",
                "@standard/trees/painterly/fescue-tussock.tree.json",
                "@standard/trees/painterly/kurume-azalea.tree.json",
                "@standard/trees/painterly/oatgrass-tussock.tree.json",
                "@standard/trees/painterly/terrace-pine.tree.json",
                "@standard/trees/painterly/umbrella-maple.tree.json",
                "@standard/trees/painterly/woodland-rosette.tree.json",
                "@standard/trees/street.tree.json",
            ]
        );
        let painted = foliage
            .iter()
            .find(|asset| asset.key == "@standard/grass/painted.grass.json")
            .unwrap();
        assert_eq!(painted.header.kind, FoliageKind::Grass);
        let custom = Asset {
            key: "@example/grass/lawn.grass.json",
            source: "assets/grass/lawn.grass.json",
            text: Some(r#"{"kind":"grass","version":1}"#),
        };
        assert!(
            foliage_asset(&custom, FoliageKind::Grass)
                .unwrap()
                .header
                .meta
                .is_none()
        );
    }

    #[test]
    fn a_starter_error_names_the_shipped_source() {
        let asset = Asset {
            key: "@standard/trees/invalid.tree.json",
            source: "assets/trees/invalid.tree.json",
            text: Some(r#"{"kind":"tree","version":1,"meta":{"starter":true}}"#),
        };
        let error = foliage_asset(&asset, FoliageKind::Tree).unwrap_err();
        assert!(error.starts_with(asset.key));
        assert!(error.contains("needs a label"));
    }
}

#[cfg(test)]
mod style_tests {
    #[test]
    fn every_shipped_style_reads_and_photoreal_is_the_default() {
        let keys = super::styles();
        assert!(keys.iter().any(|k| k == "@standard/photoreal"), "{keys:?}");
        for key in &keys {
            super::style(key).unwrap();
        }
        let photoreal = super::style("@standard/photoreal").unwrap();
        assert_eq!(
            superspec_types::style::Style {
                meta: None,
                ..photoreal
            },
            superspec_types::style::Style::photoreal()
        );
        assert!(super::style("@standard/none").is_err());
    }
}
