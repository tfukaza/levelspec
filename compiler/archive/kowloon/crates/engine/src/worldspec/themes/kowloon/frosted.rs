//! Bind the frosted finish to Kowloon door and facade panes.
use super::{
    bake_jobs::{self, Job},
    fixture::Fixture,
};
use crate::materialspec::finishes::frosted::Recipe;

pub fn panel(
    drawing: &mut Fixture<'_, '_>,
    bounds: [f64; 4],
    depth: f64,
    seed: f64,
    group: &str,
    textured: bool,
) -> Result<(), String> {
    let tint = superspec_types::color::srgb("#a59e83");
    if !textured || drawing.mesh.surveying() {
        return drawing.panel(
            "pane",
            [bounds[0], bounds[2], bounds[1], bounds[3]],
            depth,
            tint,
        );
    }
    if group.len() > 4096 {
        return Err("Frosted glass group exceeds identity budget.".into());
    }
    let recipe = Recipe {
        bounds,
        tint,
        seed,
        material: "pane".into(),
    };
    bake_jobs::face(
        drawing,
        "pane",
        &[
            [bounds[0], depth, bounds[1]],
            [bounds[2], depth, bounds[1]],
            [bounds[2], depth, bounds[3]],
            [bounds[0], depth, bounds[3]],
        ],
        Job {
            recipe: bake_jobs::Recipe::Frosted(recipe),
            density: 256.,
        },
        group.to_owned(),
    )
}
