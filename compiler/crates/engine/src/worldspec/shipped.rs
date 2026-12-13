//! Product entry points explicitly compose the shipped source profile and theme.
use crate::construction::standard::{Standard, office_asset};
use crate::{Scene, Session};
use crate::{construction::build, studiospec::assembly};
use std::sync::Mutex;
use superspec_profiles::{StandardPalette, standard_theme};
use superspec_types::diagnostic::Diagnostic;

pub(super) fn selected_theme(
    root: &superspec_types::architecture::Node,
) -> Result<Standard, Diagnostic> {
    match root.text("theme") {
        None | Some("standard") => Ok(Standard::default()),
        Some(name) => {
            let theme = standard_theme(name)
                .ok_or_else(|| root.fail("AML_THEME", format!("Unknown scene theme {name}.")))?;
            let standard = match theme.palette {
                StandardPalette::Painterly => Standard::painterly(),
                StandardPalette::Photographic => Standard::photographic(),
            };
            Ok(standard
                .with_industrial_buildings(theme.industrial_buildings.then_some(theme.palette)))
        }
    }
}

/// The shipped library companions a source needs, or a source diagnostic.
pub fn library_assets(source: &str) -> Result<std::collections::BTreeSet<String>, Diagnostic> {
    library_assets_with(source, &|path| {
        Err(format!("Asset {path} has yet to be supplied."))
    })
}

pub fn library_assets_with(
    source: &str,
    supplied: &superspec_types::asset::Reader<'_>,
) -> Result<std::collections::BTreeSet<String>, Diagnostic> {
    library_dependencies_with(source, supplied).map(|assets| assets.into_names())
}

/// Library dependencies for a host that can recover when optional inputs are unavailable.
pub fn library_dependencies_with(
    source: &str,
    supplied: &superspec_types::asset::Reader<'_>,
) -> Result<superspec_model::library_assets::LibraryDependencies, Diagnostic> {
    let mut prepared = crate::source::prepare(source, superspec_profiles::default_registry())?;
    let theme = selected_theme(&prepared.document().root)?;
    let office = office_asset(&prepared.document().root);
    crate::studiospec::prefabs::expand(&mut prepared.document, supplied)?;
    build::library_dependencies(&mut prepared.document, &theme, Some(office), supplied)
}

/// Compiles the architectural model with the shipped profile and portable kernel.
pub fn compile(source: &str, revision: u32) -> Result<Scene, Diagnostic> {
    compile_with_assets(source, revision, &|path| {
        Err(format!("Asset {path} was not supplied."))
    })
}

/// Asset paths remain authored identities. Host adapters supply bounded bytes explicitly.
pub fn compile_with_assets(
    source: &str,
    revision: u32,
    assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
) -> Result<Scene, Diagnostic> {
    compile_target(
        &[],
        source,
        revision,
        assets,
        assembly::Visual::Finished,
        &crate::assets::image_admission::validate_image,
        None,
        crate::authoring::Profile::Preview,
        &|| false,
        false,
        &|_| {},
    )
}

/// Uses a host-selected source profile with the shipped physical and visual adapter.
pub fn compile_with_registry(
    source: &str,
    revision: u32,
    assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    registry: &superspec_aml::extensions::Registry,
) -> Result<Scene, Diagnostic> {
    let prepared = crate::source::prepare(source, registry)?;
    let mut theme = selected_theme(&prepared.document().root)?;
    let office = office_asset(&prepared.document().root);
    assembly::compile_prepared(
        &[],
        prepared,
        revision,
        assets,
        assembly::Visual::Finished,
        &crate::assets::image_admission::validate_image,
        &|| false,
        false,
        &|_| {},
        &mut theme,
        Some(office),
        None,
        crate::authoring::Profile::Preview,
        None,
    )
}

/// Compiles collision and source findings without loading visual material images.
/// Geometric dependencies such as terrain heightmaps remain required.
pub fn compile_collision_with_assets(
    source: &str,
    revision: u32,
    assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
) -> Result<Scene, Diagnostic> {
    compile_target(
        &[],
        source,
        revision,
        assets,
        assembly::Visual::CollisionOnly,
        &crate::assets::image_admission::validate_image,
        None,
        crate::authoring::Profile::Preview,
        &|| false,
        false,
        &|_| {},
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn compile_target(
    placements: &[superspec_model::instances::Model],
    source: &str,
    revision: u32,
    assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    visual: assembly::Visual,
    validate_image: &dyn Fn(&[u8]) -> Result<crate::assets::image_admission::ImageInfo, String>,
    catalog_session: Option<&Mutex<Session>>,
    material_profile: crate::authoring::Profile,
    cancelled: &(dyn Fn() -> bool + Sync),
    retain_solids: bool,
    observe: &dyn Fn(&str),
) -> Result<Scene, Diagnostic> {
    observe("parse-resolve");
    let prepared = crate::source::prepare(source, superspec_profiles::default_registry())?;
    let mut theme = selected_theme(&prepared.document().root)?;
    let office = office_asset(&prepared.document().root);
    assembly::compile_prepared(
        placements,
        prepared,
        revision,
        assets,
        visual,
        validate_image,
        cancelled,
        retain_solids,
        observe,
        &mut theme,
        Some(office),
        catalog_session,
        material_profile,
        None,
    )
}

impl Default for Session {
    fn default() -> Self {
        Self::new(64 * 1024 * 1024).expect("default cache bound")
    }
}

impl Session {
    /// A session with the given image cache bound.
    pub fn new(encoded_byte_limit: usize) -> Result<Self, String> {
        Self::with_native_generators(encoded_byte_limit, None)
    }

    pub fn compile(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            &[],
            source,
            revision,
            assets,
            assembly::Visual::Finished,
            &|| false,
            false,
            &|_| {},
            false,
        )
    }

    /// Placed models are read-only site context. Studio owns their final composition.
    pub(crate) fn compile_placed(
        &self,
        placements: &[superspec_model::instances::Model],
        source: &str,
        revision: u32,
        draft: bool,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            placements,
            source,
            revision,
            assets,
            if draft {
                assembly::Visual::Draft
            } else {
                assembly::Visual::Finished
            },
            &|| false,
            false,
            &|_| {},
            false,
        )
    }

    pub fn compile_collision(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            &[],
            source,
            revision,
            assets,
            assembly::Visual::CollisionOnly,
            &|| false,
            false,
            &|_| {},
            false,
        )
    }

    pub fn compile_cancellable(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        visual: bool,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            &[],
            source,
            revision,
            assets,
            visual.into(),
            cancelled,
            false,
            &|_| {},
            false,
        )
    }

    /// Interactive architecture and item geometry with base materials.
    pub fn compile_draft(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            &[],
            source,
            revision,
            assets,
            assembly::Visual::Draft,
            cancelled,
            false,
            &|_| {},
            false,
        )
    }

    /// The compact Draft scene as one flat scene: what the retained parts deliver joined.
    #[cfg(test)]
    pub(crate) fn compile_draft_local(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        cancelled: &(dyn Fn() -> bool + Sync),
        observe: &dyn Fn(&str),
    ) -> Result<Scene, Diagnostic> {
        self.compile_draft_parts(source, revision, assets, cancelled, false, observe)
            .map(super::retained::Draft::into_scene)
    }

    /// The compact Draft scene from the parts kept since the last build, with the parts left
    /// apart from the tail that joins them, for a host that sends them as chunks. With `defer`,
    /// a scene kept as parts leaves its findings and context to [`Self::settle_draft`].
    pub(crate) fn compile_draft_parts(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        cancelled: &(dyn Fn() -> bool + Sync),
        defer: bool,
        observe: &dyn Fn(&str),
    ) -> Result<super::retained::Draft, Diagnostic> {
        self.request(
            &[],
            source,
            revision,
            assets,
            assembly::Visual::DraftLocal,
            cancelled,
            false,
            observe,
            Some(defer),
        )
    }

    /// The findings and context the last compact Draft build deferred, if its parts are
    /// `serials` in scene order; None when there is nothing to settle for them.
    pub(crate) fn settle_draft(
        &self,
        serials: &[u64],
        cancelled: &(dyn Fn() -> bool + Sync),
        observe: &dyn Fn(&str),
    ) -> Result<Option<superspec_model::updates::chunks::Settled>, Diagnostic> {
        super::retained::settle(self, serials, cancelled, observe)
    }

    /// The compact Draft scene of the document built whole, which the retained parts must equal.
    #[cfg(test)]
    pub(crate) fn compile_draft_whole(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            &[],
            source,
            revision,
            assets,
            assembly::Visual::DraftLocal,
            &|| false,
            false,
            &|_| {},
            false,
        )
    }

    /// Retains closed brush sources only for explicit native delivery.
    pub fn compile_for_brushes(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            &[],
            source,
            revision,
            assets,
            assembly::Visual::Finished,
            cancelled,
            true,
            &|_| {},
            false,
        )
    }

    /// Reports host-clock phases without embedding timings in deterministic packets.
    pub fn compile_observed(
        &self,
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        cancelled: &(dyn Fn() -> bool + Sync),
        observe: &dyn Fn(&str),
    ) -> Result<Scene, Diagnostic> {
        self.compile_request(
            &[],
            source,
            revision,
            assets,
            assembly::Visual::Finished,
            cancelled,
            false,
            observe,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn compile_request(
        &self,
        placements: &[superspec_model::instances::Model],
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        visual: assembly::Visual,
        cancelled: &(dyn Fn() -> bool + Sync),
        retain_solids: bool,
        observe: &dyn Fn(&str),
        retained: bool,
    ) -> Result<Scene, Diagnostic> {
        self.request(
            placements,
            source,
            revision,
            assets,
            visual,
            cancelled,
            retain_solids,
            observe,
            retained.then_some(false),
        )
        .map(super::retained::Draft::into_scene)
    }

    fn request(
        &self,
        placements: &[superspec_model::instances::Model],
        source: &str,
        revision: u32,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        visual: assembly::Visual,
        cancelled: &(dyn Fn() -> bool + Sync),
        retain_solids: bool,
        observe: &dyn Fn(&str),
        // A retained compact Draft build, and whether it defers its whole-scene passes.
        retained: Option<bool>,
    ) -> Result<super::retained::Draft, Diagnostic> {
        let epoch = self.begin_build();
        let runtime = &self.runtime;
        self.producer_states.with(
            || {
                Mutex::new(
                    Session::with_native_generators(32 * 1024 * 1024, None)
                        .expect("catalog session budget"),
                )
            },
            |catalog| {
                if let Ok(mut session) = catalog.lock() {
                    session.page_materials = self.page_materials;
                    session.shared_tile_period = self.shared_tile_period;
                    session.world_limits = self.world_limits;
                    session.material_bake = self.material_bake.clone();
                    session.begin_world_build();
                }
                if let Some(defer) = retained {
                    return super::retained::compile(
                        self,
                        self.item_settings(),
                        source,
                        &super::retained::Inputs {
                            revision,
                            assets,
                            validate_image: &|bytes| self.validate_image(bytes),
                            catalog,
                            material_profile: self.world_material_profile,
                            cancelled: &|| cancelled() || !runtime.current(epoch),
                            observe,
                            defer,
                        },
                    );
                }
                compile_target(
                    placements,
                    source,
                    revision,
                    assets,
                    visual,
                    &|bytes| self.validate_image(bytes),
                    Some(catalog),
                    self.world_material_profile,
                    &|| cancelled() || !runtime.current(epoch),
                    retain_solids,
                    observe,
                )
                .map(super::retained::Draft::Whole)
            },
        )
    }
}
