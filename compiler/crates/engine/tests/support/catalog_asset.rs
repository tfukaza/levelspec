use std::path::Path;

pub fn catalog_asset(name: &str) -> Result<Vec<u8>, String> {
    let image_key =
        superspec_catalog::image_name(name).map(|file| format!("@standard/images/{file}"));
    let asset = superspec_catalog::asset(image_key.as_deref().unwrap_or(name))
        .ok_or_else(|| format!("Missing {name}"))?;
    std::fs::read(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join(asset.source),
    )
    .map_err(|error| error.to_string())
}
