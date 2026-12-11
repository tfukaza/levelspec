use super::{
    Arguments, CommandResult, assets, bake::studio_input, cancelled, path, publish_files,
    read_source,
};
use std::sync::Arc;
use superspec_engine::{Session, studiospec::audit};

/// Both AML and saved World Studio compositions pass through the original authoring compiler.
pub(super) fn run(arguments: &Arguments, result: &mut CommandResult) -> Result<(), String> {
    let input = path(&arguments.paths[0])?;
    let output = path(arguments.values.get("--out").ok_or("Missing --out.")?)?;
    let studio = studio_input::load(&input)?;
    let load = |name: &str| match &studio {
        Some(studio) => studio.asset(name),
        None => assets::read(input.parent().ok_or("Missing source directory.")?, name),
    };
    let mut session = Session::default();
    session.set_retained_world_budget(None);
    let scene = if let Some(studio) = studio.as_ref().filter(|s| s.is_composed()) {
        let output = session
            .build_project(
                &studio.project()?,
                0,
                &|name| load(name).map(Arc::from),
                &cancelled,
            )
            .map_err(|diagnostics| studio_input::diagnostics(&diagnostics))?;
        studio.scene(&output)?
    } else {
        let source = match &studio {
            Some(studio) => studio.source.clone(),
            None => read_source(&input).map_err(|e| e.to_string())?,
        };
        session
            .compile_cancellable(&source, 0, &load, true, &cancelled)
            .map_err(|e| e.to_string())?
    };
    let checked = audit::check(scene, &cancelled)?;
    result.diagnostics = checked.manifest.diagnostics.clone();
    let scene = checked
        .require()
        .map_err(|_| "Declared validation requirements failed.")?;
    let bytes = levelspec_interchange::encode(&scene, &cancelled)?;
    result.artifacts = publish_files(vec![(output, bytes)])?;
    result.source = Some(input);
    Ok(())
}
