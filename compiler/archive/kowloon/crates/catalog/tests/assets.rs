//! The generated index covers the library directories and follows the key rule.
use std::path::Path;

#[test]
fn every_indexed_asset_is_a_library_file_under_its_key() {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../engine/src");
    assert!(!superspec_catalog::assets().is_empty());
    for asset in superspec_catalog::assets() {
        let (library, path) = asset.key[1..].split_once('/').unwrap();
        assert!(
            asset.key.starts_with('@') && !library.is_empty(),
            "{}",
            asset.key
        );
        assert!(
            asset.source.ends_with(path),
            "{} at {}",
            asset.key,
            asset.source
        );
        let bytes = std::fs::read(source.join(asset.source)).unwrap();
        if let Some(text) = asset.text {
            assert_eq!(text.as_bytes(), bytes, "{}", asset.key);
        }
    }
}

#[test]
fn material_modules_are_the_material_sources_by_key() {
    let modules = superspec_catalog::material_modules();
    assert!(modules.contains_key("@standard/modules/noise.material.ts"));
    for (key, text) in &modules {
        assert_eq!(superspec_catalog::text(key), Some(text.as_str()));
        assert!(key.ends_with(".material.ts"));
    }
}

#[test]
fn material_starter_metadata_uses_catalog_identities() {
    let metadata: std::collections::BTreeMap<_, _> = superspec_catalog::material_metadata()
        .unwrap()
        .into_iter()
        .collect();
    let cast = &metadata["@standard/concrete/cast.material.ts"];
    assert!(cast.starter);
    assert_eq!(cast.label.as_deref(), Some("Standard concrete v2"));
    assert_eq!(cast.version, Some(2));
    let steel = &metadata["@standard/metal/rusted-steel.material.ts"];
    assert!(steel.starter);
    assert_eq!(steel.label.as_deref(), Some("Rusted steel"));
    assert!(!metadata.contains_key("@kowloon/metal/rusted-steel.material.ts"));
    assert!(!metadata.contains_key("@standard/modules/noise.material.ts"));
    for family in ["concrete", "metal", "tile", "wood"] {
        for finish in ["photographic", "painterly"] {
            let key = format!("@standard/{family}/{finish}.material.ts");
            assert!(metadata[key.as_str()].starter);
            let asset = superspec_catalog::asset(&key).unwrap();
            assert!(
                asset
                    .source
                    .starts_with("materialspec/assets/")
            );
        }
    }
}

#[test]
fn shared_materials_resolve_from_current_and_archived_item_bindings() {
    const CURRENT: &str = "@standard/concrete/weathered.material.ts";
    const ARCHIVED: &str = "@kowloon/concrete/weathered.material.ts";
    const NOISE: &str = "@standard/modules/noise.material.ts";
    let mut standard = std::collections::BTreeMap::new();
    let mut archived = std::collections::BTreeMap::new();
    let current = superspec_catalog::item_material_source(
        CURRENT,
        "@standard/concrete/wall-panel.item.json",
        &mut standard,
    )
    .unwrap();
    let old = superspec_catalog::item_material_source(
        ARCHIVED,
        "@kowloon/building/building.item.json",
        &mut archived,
    )
    .unwrap();
    assert_eq!(current, old);
    assert_eq!(standard[CURRENT], archived[ARCHIVED]);
    assert_eq!(standard[NOISE], archived[NOISE]);
    assert_eq!(superspec_catalog::asset(ARCHIVED).unwrap().key, CURRENT);
    assert!(
        superspec_catalog::assets()
            .iter()
            .all(|asset| asset.key != ARCHIVED)
    );
}

#[test]
fn duplicate_builtin_shares_channels_and_preserves_legacy_identity() {
    let current = superspec_catalog::material("builtin:concrete").unwrap();
    let mut archived = superspec_catalog::material("builtin:render-weathered").unwrap();
    assert_eq!(archived.id, "builtin:render-weathered");
    archived.id = current.id.clone();
    assert_eq!(archived, current);
    assert_eq!(
        superspec_catalog::asset("@standard/builtin/render-weathered.material.ts")
            .unwrap()
            .key,
        "@standard/builtin/concrete.material.ts",
    );
}

#[test]
fn builtin_finishes_are_image_material_recipes_over_library_images() {
    let builtins: Vec<_> = superspec_catalog::assets()
        .iter()
        .filter(|asset| asset.key.starts_with("@standard/builtin/"))
        .collect();
    assert!(!builtins.is_empty());
    for asset in builtins {
        let role = asset.key["@standard/builtin/".len()..]
            .strip_suffix(".material.ts")
            .unwrap();
        let material = superspec_catalog::material(&format!("builtin:{role}")).unwrap();
        for image in material.companions() {
            let name = image.strip_prefix("superspec-material:").unwrap();
            assert!(
                superspec_catalog::asset(&format!("@standard/images/{name}")).is_some(),
                "{role} names {image}, which is not a library image"
            );
            assert_eq!(superspec_catalog::image_name(image), Some(name));
        }
    }
    let foreign = r##"export default defineImageMaterial({"color": "#ffffff", "roughness": 1, "metalness": 0, "texture": "@kowloon/x.png"});"##;
    assert!(
        superspec_catalog::image_material(foreign)
            .unwrap_err()
            .contains("not a standard library image")
    );
    let unknown = r##"export default defineImageMaterial({"color": "#ffffff", "roughness": 1, "metalness": 0, "glow": 2});"##;
    assert!(
        superspec_catalog::image_material(unknown).is_err(),
        "unknown fields are refused"
    );
}

/// Kowloon's arena finishes, which the arena exporter (`tools/kowloon-export/compile.py`)
/// writes into empty `<material id="m-NAME"/>` elements, are image materials over library
/// images: the record reads, and every image it names ships.
#[test]
fn kowloon_arena_finishes_are_image_materials_over_library_images() {
    let arena: Vec<_> = superspec_catalog::assets()
        .iter()
        .filter(|asset| asset.key.starts_with("@kowloon/arena/"))
        .collect();
    assert!(!arena.is_empty());
    for asset in arena {
        assert!(asset.key.ends_with(".material.ts"), "{}", asset.key);
        let material = superspec_catalog::image_material(asset.text.unwrap())
            .unwrap_or_else(|error| panic!("{}: {error}", asset.key));
        for image in material.companions() {
            let name = superspec_catalog::image_name(image).unwrap();
            assert!(
                superspec_catalog::asset(&format!("@standard/images/{name}")).is_some(),
                "{} names {image}",
                asset.key
            );
        }
    }
}
