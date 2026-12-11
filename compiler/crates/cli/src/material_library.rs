use std::path::{Path, PathBuf};

fn package_libraries() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    Ok(executable
        .parent()
        .ok_or("Executable has no directory")?
        .join("libraries"))
}

pub(crate) fn directory() -> Result<PathBuf, String> {
    let libraries = package_libraries()?;
    if libraries.is_dir() {
        return Ok(libraries.join("standard/images"));
    }
    Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../engine/src/materialspec/assets/images"))
}

#[allow(dead_code)] // The material tool reads the whole standard image directory.
pub(crate) fn path(key: &str) -> Result<PathBuf, String> {
    let libraries = package_libraries()?;
    if libraries.is_dir() {
        let asset =
            superspec_catalog::asset(key).ok_or_else(|| format!("Unknown shipped asset {key}."))?;
        return Ok(libraries.join(asset.key.trim_start_matches('@')));
    }
    let (library, name) = key
        .strip_prefix('@')
        .and_then(|key| key.split_once('/'))
        .ok_or_else(|| format!("Invalid catalog key {key}."))?;
    if name.contains(['\\', ':'])
        || name
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(format!("Invalid catalog key {key}."));
    }
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../engine/src");
    let mut found = None;
    for directory in superspec_catalog::source_roots(library) {
        let root = source.join(directory);
        let Ok(file) = root.join(name).canonicalize() else {
            continue;
        };
        if !file.is_file() {
            continue;
        }
        if !file.starts_with(root.canonicalize().map_err(|error| error.to_string())?) {
            return Err(format!(
                "Catalog asset {key} escapes its library directory."
            ));
        }
        if found.replace(file).is_some() {
            return Err(format!(
                "Duplicate catalog key {key} in the current checkout."
            ));
        }
    }
    found.ok_or_else(|| format!("Unknown catalog asset {key}."))
}
