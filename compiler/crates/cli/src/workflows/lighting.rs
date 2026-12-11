//! Resolves an authored light rig and its effects without loading or baking a scene.

use super::{Arguments, CommandResult, path, publish_files};
use std::path::Path;
use superspec_types::lighting::{RESOLVED_PROFILE_VERSION, ResolvedLightingProfile};

pub(super) fn run(arguments: &Arguments, result: &mut CommandResult) -> Result<(), String> {
    let profile = arguments.paths[0]
        .to_str()
        .ok_or("LightingSpec profile paths must be UTF-8.")?;
    let root_option = arguments.values.get("--source-root");
    let (root, entry) = if profile.starts_with('@') {
        if root_option.is_some() {
            return Err("--source-root applies to a local LightingSpec profile.".into());
        }
        (None, profile.to_owned())
    } else {
        let source = Path::new(profile)
            .canonicalize()
            .map_err(|error| format!("Cannot open profile {profile}: {error}"))?;
        let root = match root_option {
            Some(root) => Path::new(root).canonicalize().map_err(|error| {
                format!(
                    "Cannot open source root {}: {error}",
                    Path::new(root).display()
                )
            })?,
            None => source
                .parent()
                .ok_or("Profile has no containing folder.")?
                .to_owned(),
        };
        if !root.is_dir() {
            return Err("Source root must be a directory.".into());
        }
        let entry = source
            .strip_prefix(&root)
            .map_err(|_| {
                format!(
                    "Profile {profile} is outside source root {}.",
                    root.display()
                )
            })?
            .to_str()
            .ok_or("LightingSpec profile paths must be UTF-8.")?
            .replace('\\', "/");
        result.source = Some(source);
        (Some(root), entry)
    };
    let resolved = superspec_engine::style::profile_with_assets(&entry, &[], &|key| {
        let root = root
            .as_deref()
            .ok_or_else(|| format!("No LightingSpec source {key}."))?;
        crate::assets::read_local_confined(root, key, superspec_lightingspec::MAX_MODULE_BYTES)
    })?;
    let profile = ResolvedLightingProfile {
        version: RESOLVED_PROFILE_VERSION,
        lighting: resolved.lighting,
        style: resolved.style,
    };
    if let Some(output) = arguments.values.get("--out") {
        let output = path(output)?;
        if let Some(root) = root.as_deref()
            && let Ok(existing) = output.canonicalize()
            && resolved
                .dependencies
                .iter()
                .filter(|key| !key.starts_with('@'))
                .any(|key| {
                    root.join(key)
                        .canonicalize()
                        .is_ok_and(|input| input == existing)
                })
        {
            return Err("Lighting profile output would replace an input dependency.".into());
        }
        let mut bytes = serde_json::to_vec_pretty(&profile).map_err(|error| error.to_string())?;
        bytes.push(b'\n');
        result.artifacts = publish_files(vec![(output, bytes)])?;
    } else {
        result.report = Some(serde_json::to_value(profile).map_err(|error| error.to_string())?);
    }
    Ok(())
}
