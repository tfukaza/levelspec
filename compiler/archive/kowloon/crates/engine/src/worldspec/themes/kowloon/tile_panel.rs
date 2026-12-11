//! Bind ceramic finish recipes to Kowloon panels.
use crate::materialspec::finishes::tile::{Field, Recipe};

pub fn panel(
    drawing: &mut super::fixture::Fixture<'_, '_>,
    slot: &str,
    recipe: &Recipe,
    group: &str,
) -> Result<(), String> {
    let b = recipe.bounds;
    if drawing.mesh.surveying() {
        return drawing.panel(slot, [b[0], b[2], b[1], b[3]], 0., [1.; 3]);
    }
    Field::new(recipe)?;
    super::bake_jobs::face(
        drawing,
        slot,
        &[
            [b[0], 0., b[1]],
            [b[2], 0., b[1]],
            [b[2], 0., b[3]],
            [b[0], 0., b[3]],
        ],
        super::bake_jobs::Job {
            density: recipe.density,
            recipe: super::bake_jobs::Recipe::Tile(recipe.clone()),
        },
        group.into(),
    )
}
