//! Draws the standard casement in every window opening the physical build fitted.
//! The window's AML node keeps its canonical collision; the casement only adds draws.
use super::ItemOutput;
use crate::{Session, architecture::build::PhysicalBuild, authoring::Request};
use superspec_types::diagnostic::Diagnostic;

/// The casement every AML `window` draws, whatever the theme.
pub(crate) const CASEMENT: &str = "@standard/window/casement.geometry.json";

pub(crate) fn request(width: f64, height: f64, open: bool) -> Result<Request, String> {
    let source = superspec_catalog::text(CASEMENT).ok_or("The standard casement is missing.")?;
    Ok(Request {
        kind: "geometry".into(),
        entry: CASEMENT.into(),
        source: source.into(),
        parameters: [
            ("width".into(), width.into()),
            ("height".into(), height.into()),
            ("open".into(), open.into()),
        ]
        .into(),
        ..Default::default()
    })
}

impl ItemOutput {
    pub(crate) fn place_windows(
        mut self,
        physical: &PhysicalBuild<'_>,
        session: &mut Session,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Self, Diagnostic> {
        let revision = session.build_epoch();
        for (node, matrix, width, height) in physical.windows() {
            physical.check_cancelled()?;
            let fail = |error: String| node.source.fail("AML_WINDOW", error);
            let mut request =
                request(width, height, node.source.boolean("open", false)).map_err(&fail)?;
            request.placement_transform = Some(matrix.0);
            let mut model = session
                .build(&request, revision, &|path| physical.asset(path), cancelled)
                .map_err(|errors| {
                    fail(
                        errors
                            .into_iter()
                            .map(|e| e.message)
                            .collect::<Vec<_>>()
                            .join("\n"),
                    )
                })?
                .model;
            model.instances.retain(|part| part.visible);
            model.place_under(&node.id);
            for part in &mut model.instances {
                part.collidable = false;
                part.source = node.source.source.clone();
            }
            self = self.attach_visual(&node.id, model).map_err(&fail)?;
        }
        Ok(self)
    }
}
