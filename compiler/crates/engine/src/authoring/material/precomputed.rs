//! Validate a shipped lookup against the sources supplied by this project.
use super::{Diagnostic, Request, image_digest};
use crate::authoring::Project;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

#[derive(Deserialize)]
struct Header {
    precomputed: Guard,
}

#[derive(Deserialize)]
struct Replacement {
    entry: String,
    sha256: String,
}

#[derive(Deserialize)]
struct Guard {
    replaces: Option<Replacement>,
    parameter: String,
    availability: String,
    inputs: BTreeMap<String, String>,
}

type Assets<'a> = dyn Fn(&str) -> Result<Arc<[u8]>, String> + 'a;
const UNAVAILABLE: &str = "export const precomputedAvailable = false;\n";

fn guard(entry: &str) -> Result<Option<Guard>, Vec<Diagnostic>> {
    // Only shipped presets can request additional assets from the host.
    let header = superspec_catalog::material_module(entry)
        .and_then(|source| {
            source
                .lines()
                .find_map(|line| line.strip_prefix("export const meta = "))
        })
        .and_then(|header| header.strip_suffix(';'))
        .filter(|header| header.contains("\"precomputed\""));
    header
        .map(|header| {
            serde_json::from_str::<Header>(header)
                .map(|parsed| parsed.precomputed)
                .map_err(|error| vec![Diagnostic::message(entry, error.to_string())])
        })
        .transpose()
}

impl Guard {
    fn matches(
        &self,
        entry: &str,
        source: &str,
        modules: &BTreeMap<String, String>,
        assets: &Assets<'_>,
    ) -> Result<bool, Vec<Diagnostic>> {
        if !superspec_catalog::material_module(entry)
            .is_some_and(|root| root == source || root.lines().eq(source.lines()))
        {
            return Ok(false);
        }
        for (key, expected) in &self.inputs {
            let digest = if key.ends_with(".material.ts") {
                modules
                    .get(key)
                    .map(String::as_str)
                    .or_else(|| superspec_catalog::material_module(key))
                    .map(|source| {
                        format!(
                            "{:x}",
                            Sha256::digest(source.replace("\r\n", "\n").as_bytes())
                        )
                    })
            } else {
                let bytes = assets(key).map_err(|error| vec![Diagnostic::message(key, error)])?;
                Some(format!(
                    "{:x}",
                    sha2::digest::Output::<Sha256>::from(image_digest(&bytes))
                ))
            };
            if digest.as_ref() != Some(expected) {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

fn replacement(entry: &str, source: &str) -> Option<(&'static str, &'static Guard)> {
    static INDEX: std::sync::OnceLock<BTreeMap<String, (&'static str, Guard)>> =
        std::sync::OnceLock::new();
    let index = INDEX.get_or_init(|| {
        superspec_catalog::assets()
            .iter()
            .filter_map(|asset| {
                if !asset.key.ends_with(".material.ts") || !asset.text?.contains("\"precomputed\"")
                {
                    return None;
                }
                let guard = guard(asset.key).ok()??;
                Some((guard.replaces.as_ref()?.entry.clone(), (asset.key, guard)))
            })
            .collect()
    });
    let (entry, guard) = index.get(entry)?;
    let digest = format!(
        "{:x}",
        Sha256::digest(source.replace("\r\n", "\n").as_bytes())
    );
    (digest == guard.replaces.as_ref()?.sha256).then_some((*entry, guard))
}

/// List the optional image inputs a shipped recipe can use when baked.
pub(crate) fn precomputed_images(entry: &str, source: &str) -> impl Iterator<Item = &'static str> {
    replacement(entry, source)
        .into_iter()
        .flat_map(|(_, guard)| guard.inputs.keys())
        .filter(|name| !name.ends_with(".material.ts"))
        .map(String::as_str)
}

/// An optional shipped offline representation may warm a known source. Missing companions or
/// edited inputs always leave the authored program available. Other recipes use the same
/// per-output planner without catalog entries.
pub(super) fn accelerated(request: &Request, assets: &Assets<'_>) -> Option<Request> {
    let (entry, guard) = replacement(&request.entry, &request.source)?;
    let source = superspec_catalog::material_module(entry)?;
    if request.parameters.contains_key(&guard.parameter)
        || request.modules.get(&guard.availability).is_some_and(|s| {
            !superspec_catalog::material_module(&guard.availability)
                .is_some_and(|stock| stock.lines().eq(s.lines()))
        })
        || !guard
            .matches(entry, source, &request.modules, assets)
            .ok()?
    {
        return None;
    }
    let mut raster = request.clone();
    raster.source = source.into();
    raster
        .parameters
        .insert(guard.parameter.clone(), true.into());
    Some(raster)
}

pub(super) fn resolve_owned(
    request: Request,
    assets: &Assets<'_>,
) -> Result<Request, Vec<Diagnostic>> {
    match resolve(&request, assets)? {
        Cow::Borrowed(_) => Ok(request),
        Cow::Owned(fallback) => Ok(fallback),
    }
}

pub(super) fn resolve<'a>(
    request: &'a Request,
    assets: &Assets<'_>,
) -> Result<Cow<'a, Request>, Vec<Diagnostic>> {
    let Some(guard) = guard(&request.entry)? else {
        return Ok(Cow::Borrowed(request));
    };
    if request
        .parameters
        .get(&guard.parameter)
        .and_then(|v| v.as_bool())
        != Some(true)
        || guard.matches(&request.entry, &request.source, &request.modules, assets)?
    {
        return Ok(Cow::Borrowed(request));
    }
    let mut fallback = request.clone();
    fallback.parameters.insert(guard.parameter, false.into());
    Ok(Cow::Owned(fallback))
}

/// Editable uniforms may change without preparing a new shader. Specialize the
/// availability module once against this immutable snapshot of the source assets.
pub(in crate::authoring) fn prepare_project(
    project: &mut Project,
    assets: &Assets<'_>,
) -> Result<(), Vec<Diagnostic>> {
    let entries: BTreeSet<_> = project
        .materials
        .iter()
        .flat_map(|material| {
            std::iter::once(&material.entry).chain(material.layers.iter().map(|layer| &layer.entry))
        })
        .collect();
    for entry in entries {
        let Some(guard) = guard(entry)? else { continue };
        let Some(source) = project.modules.get(entry) else {
            continue;
        };
        if !guard.matches(entry, source, &project.modules, assets)? {
            project
                .modules
                .insert(guard.availability, UNAVAILABLE.into());
        }
    }
    Ok(())
}
