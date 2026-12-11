//! Native generation and conversion entry points with shared transactional source publication.
pub(crate) mod bake;
mod generate;
mod lighting;
mod migrate;
mod pack_input;
mod reconstruct;
mod text_export;
mod trace;
mod visibility;
use super::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

struct Arguments {
    paths: Vec<OsString>,
    values: BTreeMap<String, OsString>,
    flags: BTreeSet<String>,
}
impl Arguments {
    fn text(&self, name: &str) -> Result<Option<&str>, String> {
        self.values
            .get(name)
            .map(|v| v.to_str().ok_or_else(|| format!("{name} must be UTF-8.")))
            .transpose()
    }
    fn parse(values: &[OsString], named: &[&str], flags: &[&str]) -> Result<Self, String> {
        let mut result = Self {
            paths: vec![],
            values: BTreeMap::new(),
            flags: BTreeSet::new(),
        };
        let mut args = values.iter();
        let mut positional = false;
        while let Some(arg) = args.next() {
            if !positional && arg == "--" {
                positional = true;
                continue;
            }
            let name = arg.to_string_lossy();
            if !positional && flags.contains(&name.as_ref()) {
                if !result.flags.insert(name.into_owned()) {
                    return Err("Repeated flag.".into());
                }
                continue;
            }
            if !positional && named.contains(&name.as_ref()) {
                let value = args
                    .next()
                    .ok_or_else(|| format!("Missing value for {name}."))?
                    .clone();
                if result.values.insert(name.into_owned(), value).is_some() {
                    return Err("Repeated option.".into());
                }
                continue;
            }
            if !positional && name.starts_with('-') {
                return Err(format!("Unknown option {name}."));
            }
            result.paths.push(arg.clone());
        }
        Ok(result)
    }
    fn number(&self, name: &str, default: f64) -> Result<f64, String> {
        self.values
            .get(name)
            .map(|v| {
                v.to_str()
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|n| n.is_finite())
                    .ok_or_else(|| format!("Invalid number for {name}."))
            })
            .unwrap_or(Ok(default))
    }
    fn integer(&self, name: &str, default: usize) -> Result<usize, String> {
        let n = self.number(name, default as f64)?;
        if n < 0. || n.fract() != 0. || n > usize::MAX as f64 {
            return Err(format!("Invalid integer for {name}."));
        }
        Ok(n as usize)
    }
}

pub fn dispatch(values: &[OsString]) -> Option<(CommandResult, bool, u8)> {
    let command = values.first()?.to_str()?;
    if ![
        "trace",
        "pack-input",
        "generate",
        "migrate",
        "reconstruct",
        "bake",
        "lighting",
        "visibility",
        "obj",
        "plan",
    ]
    .contains(&command)
    {
        return None;
    }
    let json = values.iter().any(|v| v == "--json");
    let mut result = CommandResult::new(command);
    let start = if command == "lighting" {
        if values.get(1).is_none_or(|verb| verb != "resolve") {
            result.fail(
                "arguments",
                "Expected lighting resolve <profile.lighting.ts>.",
            );
            return Some((result, json, 2));
        }
        2
    } else {
        1
    };
    let named: &[&str] = if command == "lighting" {
        &["--out", "--source-root"]
    } else if ["visibility", "obj", "plan", "pack-input"].contains(&command) {
        &["--out"]
    } else if command == "bake" {
        &[
            "--out",
            "--resolution",
            "--stage",
            "--probes",
            "--reflections",
            "--lighting",
            "--cache",
            "--receivers",
            "--bake-budget",
            "--game-tiers",
            "--material-cache-mib",
            "--transport-cache-mib",
            "--world-memory-mib",
            "--shared-material-tiles",
        ]
    } else if command == "reconstruct" {
        &[
            "--source",
            "--evidence",
            "--out",
            "--max-dimension",
            "--model",
            "--api-url",
            "--max-revisions",
            "--max-source-characters",
        ]
    } else if command == "migrate" {
        &["--out"]
    } else if command == "generate" {
        &[
            "--out",
            "--seed",
            "--depth",
            "--min-routes",
            "--archetype",
            "--theme",
            "--attempts",
        ]
    } else {
        &[
            "--out",
            "--evidence",
            "--id",
            "--name",
            "--cells",
            "--bands",
            "--grid",
            "--span",
            "--fill",
            "--bg-tol",
            "--alpha-cut",
            "--smooth",
            "--min-band",
        ]
    };
    let flags: &[&str] = match command {
        "bake" => &[
            "--json",
            "--ultra",
            "--game",
            "--plan",
            "--material-pages",
            "--materials-only",
            "--no-tree-transport",
            "--no-material-sheets",
            "--reflections-only",
        ],
        "trace" => &["--json", "--no-crop", "--raster"],
        _ => &["--json"],
    };
    let arguments = match Arguments::parse(&values[start..], named, flags) {
        Ok(a) => a,
        Err(error) => {
            result.fail("arguments", error);
            return Some((result, json, 2));
        }
    };
    let correct_paths = if command == "visibility" {
        arguments.paths.len() == 2
    } else if command == "reconstruct" {
        arguments.paths.len() == usize::from(!arguments.values.contains_key("--source"))
    } else if command == "bake" {
        arguments.paths.len() == usize::from(!arguments.values.contains_key("--stage"))
    } else {
        arguments.paths.len() == usize::from(command != "generate")
    };
    if !correct_paths {
        result.fail(
            "arguments",
            if command == "lighting" {
                "Lighting resolve requires exactly one profile."
            } else {
                "Trace requires one input path. Generate uses named options only."
            },
        );
        return Some((result, json, 2));
    }
    let outcome = if command == "pack-input" {
        pack_input::run(&arguments, &mut result)
    } else if ["obj", "plan"].contains(&command) {
        text_export::run(command, &arguments, &mut result)
    } else if command == "visibility" {
        visibility::run(&arguments, &mut result)
    } else if command == "trace" {
        trace::run(&arguments, &mut result)
    } else if command == "migrate" {
        migrate::run(&arguments, &mut result)
    } else if command == "reconstruct" {
        reconstruct::run(&arguments, &mut result)
    } else if command == "bake" {
        bake::run(&arguments, &mut result)
    } else if command == "lighting" {
        lighting::run(&arguments, &mut result)
    } else {
        generate::run(&arguments, &mut result)
    };
    match outcome {
        Ok(()) => result.success = true,
        Err(error) => result.fail("workflow", error),
    }
    let status = if cancelled() {
        result.success = false;
        result.fail("cancelled", "Operation cancelled.");
        130
    } else if result.success {
        0
    } else {
        1
    };
    Some((result, json, status))
}

fn validate_proposal(aml: &str) -> Result<superspec_engine::Scene, String> {
    let scene = superspec_engine::Session::default()
        .compile_cancellable(
            aml,
            0,
            &|_| Err("Generated proposal has no external assets.".into()),
            false,
            &cancelled,
        )
        .map_err(|e| e.to_string())?;
    let scene = superspec_engine::studiospec::audit::check(scene, &cancelled)?
        .require()
        .map_err(|refused| {
            refused
                .manifest
                .diagnostics
                .iter()
                .filter(|d| d.severity == "error")
                .map(|d| d.message.as_ref())
                .collect::<Vec<_>>()
                .join("\n")
        })?;
    if scene
        .manifest
        .validation
        .as_ref()
        .is_none_or(|v| v.navigation.polygons.is_empty())
    {
        return Err("Generated proposal has no traversable navigation support.".into());
    }
    Ok(scene.into_scene())
}

/// Publishes the files together, under the process's ctrl-c cancellation.
fn publish_files(files: Vec<(PathBuf, Vec<u8>)>) -> Result<Vec<PathBuf>, String> {
    crate::files::publish(files, &super::cancelled)
}

fn path(value: &OsString) -> Result<PathBuf, String> {
    std::path::absolute(Path::new(value)).map_err(|e| e.to_string())
}
