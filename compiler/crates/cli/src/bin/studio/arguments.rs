use std::{ffi::OsString, path::PathBuf};

pub const HELP: &str = "SuperSpec native authoring
Usage:
  superspec-studio bake-input <shade|shade-layouts|project-fields|aml-scene> < project.zip
  superspec-studio serve [--ui directory] [--artifacts directory] [--project folder] [--lighting-builds directory] [--port port]
  superspec-studio <scene|glb|collision|fbx|check> <project.json|source.material.ts|source.geometry.json> [--profile preview|production|ultra] [--textures ktx2|png] [--resolution pixels] [--seed 0-4294967295] [--parameters values.json] [--types] [--sdk <dir>]
  superspec-studio nav <project.json>
  superspec-studio <scene|glb|collision|fbx|check> <source.tree.json|source.grass.json> [--site ground.json] [--textures ktx2|png]
  superspec-studio scene <source.tree.json|source.grass.json> [--site ground.json] --gaussian <marks.bin>
  superspec-studio inspect <source.material.ts>
  superspec-studio inspect <source.geometry.json> [--parameters values.json]
  superspec-studio inspect <source.tree.json|source.grass.json>
  superspec-studio edit <source.material.ts> --op <json|@file> [--write]
  superspec-studio sdk --out <directory>
  superspec-studio catalog
Scene, GLB, collision GLB and FBX commands publish binary stdout; check, nav, inspect, edit and catalog publish a JSON report.
--source-root <directory> sets the import root for a raw material, item or foliage source.
inspect of an item definition reports its part keys, derived values, attachments, features, anchors, decals and handles.
check --types also runs strict TypeScript (tsc) against the generated SDK in --sdk <dir> (default generated/material-sdk).
edit prints the patches and the edited source; --write saves the edited module only after the recipe still compiles.
--profile production admits resolutions up to 2048 and bakes rows on native threads; output bytes match preview.
--profile ultra grows density-based atlases beyond 2048 when needed within image allocation limits.
glb stores textures as KTX2 (KHR_texture_basisu) by default; --textures png writes PNG for tools without KTX2 support.
glb --procedural-materials replaces eligible opt-in surface maps with a linked GPU program and flat PBR fallback.
sdk writes index.d.ts, ports.json, ai-reference.md and tsconfig.json for type-checking recipes.
";

/// Commands that read or edit recipe source without building a scene.
pub const RECIPE_COMMANDS: [&str; 4] = ["inspect", "edit", "sdk", "catalog"];

pub struct Arguments {
    pub command: String,
    pub site: Option<PathBuf>,
    pub gaussian: Option<PathBuf>,
    pub source: PathBuf,
    pub source_root: Option<PathBuf>,
    pub resolution: Option<usize>,
    pub profile: Option<superspec_engine::authoring::Profile>,
    pub textures: superspec_export::Textures,
    pub procedural_materials: bool,
    pub seed: Option<u32>,
    pub parameters: Option<PathBuf>,
    pub types: bool,
    pub sdk: Option<PathBuf>,
    pub op: Option<String>,
    pub write: bool,
    pub out: Option<PathBuf>,
}

impl Arguments {
    pub fn parse(values: impl IntoIterator<Item = OsString>) -> Result<Option<Self>, String> {
        let mut values = values.into_iter();
        let Some(command) = values.next() else {
            return Err(HELP.into());
        };
        if command == "--help" || command == "-h" {
            return Ok(None);
        }
        let command = command.to_str().ok_or("Command must be UTF-8.")?.to_owned();
        let known = ["scene", "glb", "collision", "fbx", "check", "nav"]
            .contains(&command.as_str())
            || RECIPE_COMMANDS.contains(&command.as_str());
        if !known {
            return Err(HELP.into());
        }
        let needs_source = !matches!(command.as_str(), "sdk" | "catalog");
        let source = if needs_source {
            values
                .next()
                .filter(|value| !value.to_string_lossy().starts_with('-'))
                .ok_or("A source or project file is required.")?
        } else {
            OsString::new()
        };
        let mut parsed = Self {
            command,
            site: None,
            gaussian: None,
            source: source.into(),
            source_root: None,
            resolution: None,
            profile: None,
            textures: superspec_export::Textures::Ktx2,
            procedural_materials: false,
            seed: None,
            parameters: None,
            types: false,
            sdk: None,
            op: None,
            write: false,
            out: None,
        };
        while let Some(option) = values.next() {
            let mut value = |name: &str| -> Result<OsString, String> {
                values.next().ok_or(format!("{name} requires a value."))
            };
            match option.to_str() {
                Some("--source-root")
                    if parsed.source_root.is_none()
                        && [
                            ".material.ts",
                            ".geometry.json",
                            ".tree.json",
                            ".grass.json",
                        ]
                        .iter()
                        .any(|suffix| parsed.source.to_string_lossy().ends_with(suffix)) =>
                {
                    parsed.source_root = Some(value("--source-root")?.into());
                }
                Some("--site")
                    if parsed.site.is_none()
                        && parsed.source.to_string_lossy().ends_with(".grass.json") =>
                {
                    parsed.site = Some(value("--site")?.into())
                }
                Some("--gaussian")
                    if parsed.gaussian.is_none()
                        && parsed.command == "scene"
                        && [".tree.json", ".grass.json"]
                            .iter()
                            .any(|suffix| parsed.source.to_string_lossy().ends_with(suffix)) =>
                {
                    parsed.gaussian = Some(value("--gaussian")?.into());
                }
                Some("--resolution") if parsed.resolution.is_none() => {
                    let value = value("--resolution")?;
                    let value: usize = value
                        .to_str()
                        .ok_or("Invalid resolution.")?
                        .parse()
                        .map_err(|_| "Invalid resolution.")?;
                    parsed.resolution = Some(value);
                }
                Some("--textures") if parsed.command == "glb" => {
                    parsed.textures = match value("--textures")?.to_str() {
                        Some("ktx2") => superspec_export::Textures::Ktx2,
                        Some("png") => superspec_export::Textures::Png,
                        _ => return Err("Textures must be ktx2 or png.".into()),
                    };
                }
                Some("--procedural-materials") if parsed.command == "glb" => {
                    parsed.procedural_materials = true;
                }
                Some("--profile") if parsed.profile.is_none() => {
                    use superspec_engine::authoring::Profile;
                    parsed.profile = Some(match value("--profile")?.to_str() {
                        Some("preview") => Profile::Preview,
                        Some("production") => Profile::Production,
                        Some("ultra") => Profile::Ultra,
                        _ => return Err("Profile must be preview, production, or ultra.".into()),
                    });
                }
                Some("--seed") if parsed.seed.is_none() => {
                    parsed.seed = Some(
                        value("--seed")?
                            .to_str()
                            .ok_or("Invalid seed.")?
                            .parse()
                            .map_err(|_| "Seed must be an unsigned 32-bit integer.")?,
                    );
                }
                Some("--parameters") if parsed.parameters.is_none() => {
                    parsed.parameters = Some(value("--parameters")?.into())
                }
                Some("--types") if !parsed.types && parsed.command == "check" => {
                    parsed.types = true;
                }
                Some("--sdk") if parsed.sdk.is_none() && parsed.command == "check" => {
                    parsed.sdk = Some(value("--sdk")?.into());
                }
                Some("--op") if parsed.op.is_none() && parsed.command == "edit" => {
                    parsed.op = Some(
                        value("--op")?
                            .into_string()
                            .map_err(|_| "--op must be UTF-8.")?,
                    );
                }
                Some("--write") if !parsed.write && parsed.command == "edit" => {
                    parsed.write = true;
                }
                Some("--out") if parsed.out.is_none() && parsed.command == "sdk" => {
                    parsed.out = Some(value("--out")?.into());
                }
                _ => {
                    return Err(format!(
                        "Unknown or repeated option {}.",
                        option.to_string_lossy()
                    ));
                }
            }
        }
        if let Some(resolution) = parsed.resolution {
            // A project file may supply the profile itself; the atlas enforces it.
            if resolution < 16 {
                return Err("Resolution must be at least 16.".into());
            }
            if let Some(max) = parsed.profile.and_then(|profile| profile.max_resolution()) {
                if resolution > max {
                    return Err(format!("Resolution must be between 16 and {max}."));
                }
            }
        }
        if parsed.command == "edit" && parsed.op.is_none() {
            return Err("edit requires --op.".into());
        }
        if parsed.command == "sdk" && parsed.out.is_none() {
            return Err("sdk requires --out.".into());
        }
        Ok(Some(parsed))
    }
}
