//! Native host for the same portable material/item projects accepted by the browser studios.
#[path = "studio/archive.rs"]
mod archive;
#[path = "studio/arguments.rs"]
mod arguments;
#[path = "../assets.rs"]
mod assets;
#[path = "studio/chart_delta.rs"]
mod chart_delta;
#[path = "studio/delivery.rs"]
mod delivery;
#[path = "../delivery_frames.rs"]
mod delivery_frames;
#[path = "studio/field_lane.rs"]
mod field_lane;
#[path = "../files.rs"]
mod files;
#[path = "studio/foliage.rs"]
mod foliage;
#[path = "studio/input.rs"]
mod input;
#[path = "studio/item.rs"]
mod item;
#[path = "../material_library.rs"]
mod material_library;
#[path = "studio/planar_lane.rs"]
mod planar_lane;
#[path = "studio/recipe.rs"]
mod recipe;

#[path = "studio/serve.rs"]
mod serve;
#[path = "studio/shading.rs"]
mod shading;
#[path = "studio/world.rs"]
mod world;

use files::cancelled;
use serde_json::json;
use std::{
    io::{self, Write},
    process::ExitCode,
};
use superspec_engine::{Session, authoring::Diagnostic};

fn failure(diagnostics: Vec<Diagnostic>, status: u8) -> ExitCode {
    eprintln!(
        "{}",
        json!({"schemaVersion":1,"success":false,"diagnostics":diagnostics})
    );
    ExitCode::from(status)
}

/// Native offline clients send one stored project archive and receive the same binary
/// shader/layout or field report as an editor session, without starting a web service.
fn bake_input(action: &str) -> Result<(), Vec<Diagnostic>> {
    let invalid = |e| vec![Diagnostic::message("bake-input", e)];
    if !matches!(
        action,
        "shade"
            | "shade-layouts"
            | "project-fields"
            | "project-color-bake"
            | "project-compute-bake"
            | "project-bake-pixels"
            | "aml-scene"
    ) {
        return Err(invalid(
            "Expected shade, shade-layouts, project-fields, project-color-bake, project-compute-bake, project-bake-pixels or aml-scene."
                .into(),
        ));
    }
    let limit = superspec_types::limits::MAX_PROJECT_FILE_BYTES;
    let bytes =
        files::take_bounded(io::stdin().lock(), limit).map_err(|failure| match failure {
            files::Bounded::Io(e) => invalid(e.to_string()),
            files::Bounded::Exceeded => invalid("Project archive exceeds its allowance.".into()),
        })?;
    let input = archive::read(&bytes).map_err(invalid)?;
    drop(bytes);
    let mut session = Session::default();
    let output = if action == "aml-scene" {
        world::build(&session, input, action, &mut Default::default(), &cancelled)?
    } else {
        shading::build(
            &mut session,
            &mut Default::default(),
            &mut Default::default(),
            input,
            1,
            action,
            &cancelled,
        )?
    };
    io::stdout()
        .lock()
        .write_all(&output)
        .map_err(|e| invalid(e.to_string()))
}

fn main() -> ExitCode {
    if std::env::args_os().len() == 2
        && std::env::args_os()
            .nth(1)
            .is_some_and(|arg| arg == "--build-info")
    {
        println!(
            "{{\"build\":\"{}\",\"review\":1}}",
            env!("SUPERSPEC_NATIVE_BUILD")
        );
        return ExitCode::SUCCESS;
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "planar-material-lane")
    {
        return match planar_lane::run() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => failure(vec![Diagnostic::message("planar-material-lane", error)], 1),
        };
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "project-fields-lane")
    {
        return match field_lane::run() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => failure(vec![Diagnostic::message("project-fields-lane", error)], 1),
        };
    }
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "bake-input")
    {
        return match bake_input(&std::env::args().nth(2).unwrap_or_default()) {
            Ok(()) => ExitCode::SUCCESS,
            Err(errors) => failure(errors, 1),
        };
    }
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "serve") {
        return match serve::run(std::env::args_os().skip(2)) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => failure(vec![Diagnostic::message("", error)], 1),
        };
    }
    let arguments = match arguments::Arguments::parse(std::env::args_os().skip(1)) {
        Ok(Some(arguments)) => arguments,
        Ok(None) => {
            print!("{}", arguments::HELP);
            return ExitCode::SUCCESS;
        }
        Err(message) => return failure(vec![Diagnostic::message("", message)], 2),
    };
    // An item definition is inspected by what it generates; a recipe by what it declares.
    if arguments.command == "inspect"
        && superspec_types::asset::is_geometry_source(&arguments.source.to_string_lossy())
    {
        return item::inspect(&arguments);
    }
    let source = arguments.source.to_string_lossy();
    if source.ends_with(".tree.json") || source.ends_with(".grass.json") {
        let run = || -> Result<bool, String> {
            files::cancel_on_ctrl_c()?;
            let bytes = foliage::read(
                &arguments.source,
                superspec_engine::treespec::MAX_DEFINITION_BYTES,
            )?;
            let (parent, entry) = input::source_entry(&arguments)?;
            if arguments.command == "inspect" {
                let text = std::str::from_utf8(&bytes).map_err(|error| error.to_string())?;
                let dependencies = superspec_engine::treespec::scene::dependencies(&entry, text)?;
                println!(
                    "{}",
                    serde_json::json!({"schemaVersion":1,"success":true,"entry":entry,"dependencies":dependencies})
                );
                return Ok(true);
            }
            let site = arguments
                .site
                .as_ref()
                .map(|p| foliage::read(p, superspec_types::limits::MAX_FILE_BYTES))
                .transpose()?;
            use superspec_engine::treespec::scene::{compile_gaussian_input, compile_with_assets};
            let assets =
                |path: &str| crate::assets::read_confined(&parent, path).map(std::sync::Arc::from);
            let scene = if arguments.gaussian.is_some() {
                compile_gaussian_input(&entry, &bytes, site.as_deref(), &assets, &cancelled)
            } else {
                compile_with_assets(&entry, &bytes, site.as_deref(), 0, &assets, &cancelled)
            }?;
            let success = scene.manifest.success;
            let gaussian = arguments.gaussian.as_deref().map(|path| {
                let existing = path.canonicalize().ok();
                if existing.is_some() && (existing == arguments.source.canonicalize().ok()
                    || existing == arguments.site.as_ref().and_then(|source| source.canonicalize().ok())) {
                    return Err("Gaussian draw output must have a different path from the source or ground site.".to_owned());
                }
                superspec_engine::treespec::looks::gaussian::packet(&scene, &cancelled).map(|bytes| (path, bytes))
            }).transpose()?;
            let output =
                foliage::deliver(scene, &arguments.command, arguments.textures, &cancelled)?;
            io::stdout()
                .lock()
                .write_all(&output)
                .map_err(|e| e.to_string())?;
            if let Some((path, bytes)) = gaussian {
                files::replace(path, &bytes)?;
            }
            Ok(success)
        };
        return match run() {
            Ok(true) => ExitCode::SUCCESS,
            Ok(false) => ExitCode::FAILURE,
            Err(e) => failure(vec![Diagnostic::message(&source, e)], 1),
        };
    }
    if arguments::RECIPE_COMMANDS.contains(&arguments.command.as_str()) {
        return recipe::run(&arguments);
    }
    let input = match input::Input::open(&arguments) {
        Ok(input) => input,
        Err(message) => return failure(vec![Diagnostic::message(&source, message)], 1),
    };
    if let Err(error) = files::cancel_on_ctrl_c() {
        return failure(vec![Diagnostic::message(&source, error)], 1);
    }
    let built = delivery::build(
        &mut Session::default(),
        &mut Default::default(),
        &input,
        0,
        &cancelled,
    );
    // Strict TypeScript runs beside the compiler's own checks so one report lists both.
    let mut diagnostics = match &built {
        Ok(_) => Vec::new(),
        Err(diagnostics) => diagnostics.clone(),
    };
    if arguments.types {
        match recipe::type_check(&arguments, &input) {
            Ok(found) => diagnostics.extend(found),
            Err(message) => return failure(vec![Diagnostic::message(&source, message)], 2),
        }
    }
    let (output, occlusion) = match built {
        Ok(output) if diagnostics.is_empty() => output,
        _ => return failure(diagnostics, 1),
    };
    let bytes = delivery::project(
        &output,
        &input,
        0,
        &arguments.command,
        occlusion.as_ref(),
        superspec_export::Options {
            textures: arguments.textures,
            procedural_materials: arguments.procedural_materials,
            cancelled: &cancelled,
            ..Default::default()
        },
    );
    let bytes = match bytes {
        Ok(bytes) => bytes,
        Err(error) => return failure(vec![Diagnostic::message(&source, error)], 1),
    };
    // The export report: what a glTF importer without SuperSpec support skips and shows baked.
    if arguments.procedural_materials {
        eprintln!("export: eligible procedural materials use linked WebGPU surfaces and flat glTF fallbacks.");
    } else if arguments.command == "glb" {
        if let Ok(scene) = output.scene(0) {
            for line in superspec_export::live_report(&scene.manifest.materials) {
                eprintln!("export: {line}");
            }
        }
    }
    if cancelled() {
        return failure(
            vec![Diagnostic::message(&source, "Authoring cancelled.")],
            1,
        );
    }
    match io::stdout().lock().write_all(&bytes) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => failure(
            vec![Diagnostic::message(
                &source,
                format!("Cannot write output: {error}"),
            )],
            1,
        ),
    }
}
