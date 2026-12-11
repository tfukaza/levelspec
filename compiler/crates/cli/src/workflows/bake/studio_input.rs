//! Adapt a saved World Studio folder to the same project compiler as the preview.
use crate::assets;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use superspec_engine::authoring::{Diagnostic, Project, ProjectOutput};
use superspec_model::Scene;
use superspec_aml::studio_project::WorldProject;
use superspec_types::limits::MAX_FILE_BYTES;

pub(crate) struct Input {
    pub source: String,
    root: PathBuf,
    record: WorldProject,
    composition: Option<(Value, String)>,
}

pub(crate) fn load(path: &Path) -> Result<Option<Input>, String> {
    if !path.to_string_lossy().ends_with(".studio.json") {
        return Ok(None);
    }
    let root = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid World Studio filename.")?;
    let record: WorldProject =
        serde_json::from_slice(&assets::read_local_confined(root, name, MAX_FILE_BYTES)?)
            .map_err(|error| format!("Invalid World Studio folder entry: {error}"))?;
    if record.schema_version != 1 {
        return Err("Unsupported World Studio folder version.".into());
    }
    let composition = record
        .composition
        .as_deref()
        .map(|name| {
            let bytes = assets::read_local_confined(root, name, MAX_FILE_BYTES)?;
            let document: Value = serde_json::from_slice(&bytes)
                .map_err(|error| format!("Invalid Studio composition: {error}"))?;
            if document["schemaVersion"] != 1
                || document["kind"] != "world"
                || !document["world"].is_object()
            {
                return Err("Expected a version 1 Studio world composition.".into());
            }
            Ok::<_, String>((document, format!("{:x}", Sha256::digest(&bytes))))
        })
        .transpose()?;
    let source = String::from_utf8(assets::read_local_confined(
        root,
        &record.entry,
        MAX_FILE_BYTES,
    )?)
    .map_err(|_| "World Studio AML must be UTF-8.")?;
    Ok(Some(Input {
        root: root.into(),
        record,
        composition,
        source,
    }))
}

impl Input {
    pub(crate) fn is_composed(&self) -> bool {
        self.composition.is_some()
    }

    pub fn project(&self) -> Result<Project, String> {
        let (document, _) = self
            .composition
            .as_ref()
            .ok_or("Missing Studio composition.")?;
        let mut project: Project = serde_json::from_value(document.clone())
            .map_err(|error| format!("Invalid Studio composition: {error}"))?;
        if project.entry.is_empty()
            || project
                .modules
                .insert(project.entry.clone(), self.source.clone())
                .is_some()
        {
            return Err("Studio composition must reference its separately saved AML entry.".into());
        }
        Ok(project)
    }

    pub fn asset(&self, name: &str) -> Result<Vec<u8>, String> {
        if name.starts_with('@') || name.starts_with("superspec-material:") {
            return assets::read(&self.root, name);
        }
        let path = self
            .record
            .assets
            .get(name)
            .ok_or_else(|| format!("Missing World Studio companion {name}."))?;
        assets::read_local_confined(&self.root, path, MAX_FILE_BYTES)
    }

    pub fn scene(&self, output: &ProjectOutput) -> Result<Scene, String> {
        let mut scene = output.scene(0)?;
        let (document, _) = self
            .composition
            .as_ref()
            .ok_or("Missing Studio composition.")?;
        let (lighting, style) = superspec_engine::style::project_records(document)?;
        superspec_export::add_project_batches(
            &mut scene,
            &superspec_export::project_batches(document)?,
        )?;
        scene.manifest.lighting = lighting.or(scene.manifest.lighting);
        scene.manifest.style = style.or(scene.manifest.style);
        Ok(scene)
    }

    pub fn composition_hash(&self) -> Option<&str> {
        self.composition.as_ref().map(|(_, hash)| hash.as_str())
    }
}

pub(crate) fn diagnostics(diagnostics: &[Diagnostic]) -> String {
    diagnostics
        .iter()
        .map(|item| {
            format!(
                "{}:{}:{}: {}",
                item.source_name, item.line, item.column, item.message
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}
