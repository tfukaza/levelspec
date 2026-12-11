//! File inputs observed by one native preview or bake.
use crate::assets::is_catalog_key;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Mutex};

/// A build always receives the same bytes for a key. Recheck before accepting the result.
#[derive(Default)]
pub(crate) struct Snapshot(Mutex<Files>);

#[derive(Default)]
struct Files {
    contents: BTreeMap<String, Vec<u8>>,
    missing_definitions: BTreeMap<String, String>,
    size: usize,
}

impl Snapshot {
    pub(crate) fn read(
        &self,
        key: &str,
        load: impl FnOnce() -> Result<Vec<u8>, String>,
    ) -> Result<Vec<u8>, String> {
        let mut files = self.0.lock().expect("asset snapshot");
        if let Some(bytes) = files.contents.get(key) {
            return Ok(bytes.clone());
        }
        let bytes = load().inspect_err(|error| {
            if key.starts_with('@') && superspec_types::asset::is_geometry_source(key) {
                files
                    .missing_definitions
                    .insert(key.to_owned(), error.clone());
            }
        })?;
        if bytes.len() + files.size > superspec_types::limits::MAX_COMPANION_BYTES {
            return Err(format!(
                "Project assets exceed the combined companion limit at {key}."
            ));
        }
        files.size += bytes.len();
        files.contents.insert(key.to_owned(), bytes.clone());
        Ok(bytes)
    }

    pub(crate) fn verify(
        &self,
        load: impl Fn(&str) -> Result<Vec<u8>, String>,
    ) -> Result<(), String> {
        let files = self.0.lock().expect("asset snapshot");
        if let Some((key, error)) = files.missing_definitions.first_key_value() {
            return Err(format!("Missing catalog definition {key}: {error}"));
        }
        for (key, original) in &files.contents {
            if load(key)? != *original {
                return Err(format!(
                    "Asset {key} changed during the build. Run the review again."
                ));
            }
        }
        Ok(())
    }

    pub(crate) fn digests(&self, catalog: bool) -> BTreeMap<String, String> {
        self.0
            .lock()
            .expect("asset snapshot")
            .contents
            .iter()
            .filter(|(key, _)| is_catalog_key(key) == catalog)
            .map(|(key, bytes)| (key.clone(), format!("{:x}", Sha256::digest(bytes))))
            .collect()
    }
}
