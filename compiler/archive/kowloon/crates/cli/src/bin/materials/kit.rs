use super::{decode, write};
use std::{fs, path::Path};
use superspec_engine::worldspec::shipped::material_recipes::KitSelection;

#[path = "kit/lettering.rs"]
mod lettering;
pub(super) fn bake(
    output: &Path,
    font_dir: Option<&Path>,
    names: &[String],
    extra: &str,
    extend: Option<&Path>,
) -> Result<(), String> {
    let selected = KitSelection::new(names, extra, extend.is_some())?;
    if output.exists() {
        return Err(format!("Output already exists: {}", output.display()));
    }
    let shipped = extend
        .map(|path| decode(path).map_err(|error| format!("{}: {error}", path.display())))
        .transpose()?;
    let font_dir = font_dir.unwrap_or_else(|| Path::new("generated/kowloon-kit-fonts"));
    let files = selected.render(shipped.as_ref(), &mut lettering::loader(font_dir))?;
    fs::create_dir(output).map_err(|e| format!("{}: {e}", output.display()))?;
    for recipe in files {
        for (name, bytes) in recipe? {
            write(&output.join(name), &bytes)?;
        }
    }
    Ok(())
}
