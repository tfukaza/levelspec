//! The stages a compiled scene passes before it is published: audit, then require success.
//!
//! Each stage returns a type that only the stage can make, so a host that publishes only
//! [`Audited`] scenes cannot skip either one. Compilation stays with [`crate::Session`], whose
//! variants (collision, brushes, cancellable, baked) the callers choose. The exporter consumes the
//! model, not the engine, so hosts prepare a lightmap with [`Audited::derive`] and encode the
//! audited scene through `Deref`. Nothing here writes files.

use crate::Scene;
use std::ops::Deref;

/// A compiled scene after its collision and navigation audit. Its declared requirements may
/// still have failed; [`Checked::require`] separates the two outcomes.
pub struct Checked(Scene);

/// An audited scene whose declared requirements all hold. Only [`Checked::require`] makes one.
pub struct Audited(Scene);

/// Audits a compiled scene. Invalid inputs or cancellation return errors. Failed
/// requirements are reported by the scene.
pub fn check(mut scene: Scene, cancelled: &dyn Fn() -> bool) -> Result<Checked, String> {
    crate::validation::audit(&mut scene, cancelled)?;
    Ok(Checked(scene))
}

/// Samples assembled collision with the default movement profile. Imported AML
/// fragments retain their visual provenance but have independent route namespaces.
pub fn check_collision(mut scene: Scene, cancelled: &dyn Fn() -> bool) -> Result<Checked, String> {
    let architecture = scene.manifest.architecture.take();
    crate::validation::audit(&mut scene, cancelled)?;
    scene.manifest.architecture = architecture;
    Ok(Checked(scene))
}

/// Audits a compiled scene and requires its declared requirements, returning `failed` when one
/// does not hold. Callers that need the failing scene's report use [`check`] and
/// [`Checked::require`].
pub fn audit(scene: Scene, cancelled: &dyn Fn() -> bool, failed: &str) -> Result<Audited, String> {
    check(scene, cancelled)?
        .require()
        .map_err(|_| failed.to_owned())
}

impl Checked {
    /// Whether every declared requirement holds.
    pub fn success(&self) -> bool {
        self.0.manifest.success
    }
    /// The audited scene when every declared requirement holds; otherwise this checked scene,
    /// whose manifest carries the diagnostics and validation report.
    pub fn require(self) -> Result<Audited, Checked> {
        if self.success() {
            Ok(Audited(self.0))
        } else {
            Err(self)
        }
    }
    pub fn into_scene(self) -> Scene {
        self.0
    }
}

impl Audited {
    /// Derives the published form, such as a lightmap atlas from
    /// `superspec_export::prepare_lightmap`, without auditing again. `derive` adds output
    /// buffers; it must not move the audited geometry.
    pub fn derive(
        self,
        derive: impl FnOnce(&Scene) -> Result<Scene, String>,
    ) -> Result<Audited, String> {
        self.derive_ref(derive)
    }
    /// Derives one publication variant while retaining the canonical audited scene for others.
    pub fn derive_ref(
        &self,
        derive: impl FnOnce(&Scene) -> Result<Scene, String>,
    ) -> Result<Audited, String> {
        derive(&self.0).map(Audited)
    }
    pub fn into_scene(self) -> Scene {
        self.0
    }
}

impl Deref for Checked {
    type Target = Scene;
    fn deref(&self) -> &Scene {
        &self.0
    }
}

impl Deref for Audited {
    type Target = Scene;
    fn deref(&self) -> &Scene {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn samples_canonical_collision_without_architecture_metadata() {
        let mut scene = crate::compile(
            r#"<architecture version="1" id="set"><box id="platform" width="6" depth="6" height="0.3"/></architecture>"#,
            1,
        )
        .unwrap();
        let before = scene.manifest.colliders.clone();
        assert!(!before.is_empty());
        scene.manifest.architecture = None;
        let checked = check(scene, &|| false).unwrap();
        assert!(checked.manifest.architecture.is_none());
        assert_eq!(checked.manifest.colliders, before);
        assert_eq!(checked.manifest.navigation_validation, "sampled");
        let nav = &checked.manifest.validation.as_ref().unwrap().navigation;
        assert!(nav.nearest([3., 3., 0.3], 0.5, 0.5).is_some());
    }
}
