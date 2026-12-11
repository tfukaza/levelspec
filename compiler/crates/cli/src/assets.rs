use std::path::{Path, PathBuf};

pub(crate) fn is_catalog_key(name: &str) -> bool {
    name.starts_with('@') || name.starts_with("superspec-material:")
}

/// Resolves shipped images outside the author's namespace. Installed releases use sibling assets.
fn library_path(name: &str) -> Result<PathBuf, String> {
    let file = superspec_catalog::image_name(name)
        .ok_or_else(|| format!("Unknown library image {name}."))?;
    Ok(crate::material_library::directory()?.join(file))
}

/// Preview dependencies must stay inside the source directory, including resolved links.
pub fn read_confined(parent: &Path, name: &str) -> Result<Vec<u8>, String> {
    if is_catalog_key(name) {
        return read(parent, name);
    }
    read_local_confined(parent, name, superspec_types::limits::MAX_FILE_BYTES)
}

/// Read a project-local companion with the caller's source-format size allowance.
pub fn read_local_confined(parent: &Path, name: &str, limit: usize) -> Result<Vec<u8>, String> {
    if name.is_empty()
        || name.contains(['\\', ':'])
        || name
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(format!("Invalid companion path {name}."));
    }
    let root = parent.canonicalize().map_err(|error| error.to_string())?;
    let path = parent
        .join(name)
        .canonicalize()
        .map_err(|error| format!("Cannot read asset {name}: {error}"))?;
    if !path.starts_with(&root) {
        return Err(format!("Companion {name} escapes the source directory."));
    }
    read_path(&path, name, limit)
}

/// A single bounded read for every native companion. Library IDs cannot be shadowed by local files.
pub fn read(parent: &Path, name: &str) -> Result<Vec<u8>, String> {
    let path = if name.starts_with('@') {
        crate::material_library::path(name)?
    } else if name.starts_with("superspec-material:") {
        library_path(name)?
    } else {
        parent.join(name)
    };
    read_path(&path, name, superspec_types::limits::MAX_FILE_BYTES)
}

/// Reads the already-resolved target; callers choose the namespace and containment policy.
fn read_path(path: &Path, name: &str, limit: usize) -> Result<Vec<u8>, String> {
    crate::files::read_bounded(path, limit).map_err(|failure| match failure {
        crate::files::Bounded::Io(e) => format!("Cannot read asset {name}: {e}"),
        crate::files::Bounded::Exceeded => {
            format!("Asset {name} exceeds the {} MiB file limit.", limit >> 20)
        }
    })
}
