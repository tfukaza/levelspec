//! Structural build order with a supplied, compiled-in theme adapter.
use crate::{
    Scene,
    architecture::build::{PhysicalBuild, PhysicalOutput, RenderSurfaces},
    materialspec::program::MaterialRequest,
};
use std::collections::{BTreeMap, BTreeSet};
use superspec_aml::architecture::Document;
use superspec_model::visual::{BakedVisualInput, VisualInput};
use superspec_types::{architecture::Node, diagnostic::Diagnostic, material::Material};

pub(crate) mod finishes;
mod items;
pub(crate) mod plants;
pub(crate) use super::procedural::Theme as BuildingPolicy;
pub(crate) use items::ItemOutput;

/// Connects compiled-in themes to receiving surfaces and delivery.
pub(crate) trait ThemeAdapter {
    fn building_theme(&self) -> Option<&dyn super::procedural::Theme> {
        None
    }

    /// Expand theme-owned source declarations before ordinary physical resolution.
    fn expand_source(&self, _document: &mut Document) -> Result<(), Diagnostic> {
        Ok(())
    }

    fn lighting_profile(&self) -> Option<&str> {
        None
    }

    fn finish(&self, _role: &str) -> Option<&MaterialRequest> {
        None
    }

    fn plant(&self, _role: &str) -> Option<&str> {
        None
    }

    fn item_parameters(
        &self,
        _entry: &str,
    ) -> Option<&crate::geometry_recipes::definition::Values> {
        None
    }

    fn library_images(&self, _document: &Document, _images: &mut BTreeSet<String>) {}

    fn prepare(
        &mut self,
        _physical: &PhysicalBuild<'_>,
        _materials: &[Material],
    ) -> Result<(), Diagnostic> {
        Ok(())
    }
    fn needs_surfaces(&self) -> bool {
        false
    }
    fn plan(
        &mut self,
        _physical: &PhysicalBuild<'_>,
        _diagnostics: &mut Vec<Diagnostic>,
        _output: &PhysicalOutput,
        _render: &RenderSurfaces,
    ) -> Result<(), Diagnostic> {
        Ok(())
    }
    fn render_structure(
        &mut self,
        physical: &mut PhysicalBuild<'_>,
        scene: &mut Scene,
        render: RenderSurfaces,
    ) -> Result<(), Diagnostic> {
        physical.render_structure(scene, render)
    }
    fn publish(
        &mut self,
        _physical: &PhysicalBuild<'_>,
        _visuals: &mut VisualOutput<'_>,
    ) -> Result<(), Diagnostic> {
        Ok(())
    }
    /// Compose admitted item models, including any physical contributions, after architecture.
    fn place_items<'build>(
        &self,
        _physical: &'build PhysicalBuild<'_>,
        items: ItemOutput,
    ) -> Result<ItemOutput, Diagnostic> {
        Ok(items)
    }
    fn fallback_source(&self) -> Option<&Node> {
        None
    }
}

fn expand_source(
    context: Option<super::procedural::SurveyInputs<'_>>,
    document: &mut Document,
    theme: &dyn ThemeAdapter,
    office: Option<&dyn BuildingPolicy>,
    supplied: &superspec_types::asset::Reader<'_>,
) -> Result<(), Diagnostic> {
    super::assets::expand(document, supplied)?;
    super::procedural::expand(document, theme.building_theme(), office, context)?;
    theme.expand_source(document)
}

pub(crate) fn library_dependencies(
    document: &mut Document,
    theme: &dyn ThemeAdapter,
    office: Option<&dyn BuildingPolicy>,
    supplied: &superspec_types::asset::Reader<'_>,
) -> Result<superspec_model::library_assets::LibraryDependencies, Diagnostic> {
    use superspec_model::library_assets::LibraryDependencies;

    expand_source(None, document, theme, office, supplied)?;
    let mut assets = LibraryDependencies::default();
    theme.library_images(document, &mut assets.required);
    items::catalog_assets(document, theme, supplied, &mut assets)?;
    for node in document
        .declarations
        .values()
        .filter(|node| node.kind == "material")
    {
        if let Ok(material) = superspec_aml::material_catalog::registered_material(node) {
            assets.required.extend(
                material
                    .companions()
                    .into_iter()
                    .filter(|path| path.starts_with("superspec-material:"))
                    .map(str::to_owned),
            );
        }
    }
    finishes::library_assets(finishes::bindings(document, theme)?, &mut assets)?;
    plants::library_assets(document, theme, supplied, &mut assets.required)?;
    Ok(assets)
}

/// Post-review dressing can add draw data and visual provenance. Canonical mesh ranges,
/// colliders and physical findings stay under the build coordinator's ownership.
pub(crate) struct VisualOutput<'a>(&'a mut Scene);

impl VisualOutput<'_> {
    pub(crate) fn ensure_material(&mut self, material: &Material) -> Result<(), String> {
        let materials = &mut self.0.manifest.materials;
        if let Some(existing) = materials.iter().find(|existing| existing.id == material.id) {
            if existing != material {
                return Err(format!("Conflicting visual material {}.", material.id));
            }
        } else {
            material.validate()?;
            materials.push(material.clone());
        }
        Ok(())
    }

    pub(crate) fn append(
        &mut self,
        host: &str,
        drawing: &impl VisualInput,
        bindings: &BTreeMap<String, String>,
        bakes: &[impl BakedVisualInput],
    ) -> Result<(), String> {
        self.0.append_baked_visual(host, drawing, bindings, bakes)
    }
}

#[cfg(test)]
mod tests;

pub(crate) struct Building<'a> {
    pub(crate) physical: PhysicalBuild<'a>,
    pub(crate) scene: Scene,
    pub(crate) bindings: Vec<finishes::Binding>,
    /// Resolved elements, and the declarations and metadata source expansion generated.
    pub(crate) elements: usize,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn prepare<'a>(
    placements: &[superspec_model::instances::Model],
    mut prepared: crate::source::PreparedDocument,
    revision: u32,
    sources: crate::assets::Sources<'a>,
    visual: bool,
    validate_image: &'a dyn Fn(&[u8]) -> Result<crate::assets::image_admission::ImageInfo, String>,
    cancelled: &'a (dyn Fn() -> bool + Sync),
    theme: &dyn ThemeAdapter,
    office: Option<&dyn BuildingPolicy>,
) -> Result<Building<'a>, Diagnostic> {
    let mut meshes = crate::geometry_recipes::imports::MeshCache::default();
    let context = super::procedural::SurveyInputs {
        placements,
        meshes: &mut meshes,
        sources: &sources,
        cancelled,
    };
    let authored: BTreeSet<String> = prepared.document.declarations.keys().cloned().collect();
    expand_source(
        Some(context),
        &mut prepared.document,
        theme,
        office,
        &|key| sources.read(key),
    )?;
    // What Construction expansion counts against the element budget (authored elements and
    // the identities it claims) is each a resolved element, an added declaration or metadata.
    let document = prepared.document();
    let generated = document
        .declarations
        .keys()
        .filter(|id| !authored.contains(*id))
        .count()
        + document.metadata.len();
    let bindings = if visual {
        finishes::bindings(prepared.document(), theme)?
    } else {
        vec![]
    };
    let (physical, scene) = PhysicalBuild::new(
        prepared,
        revision,
        sources,
        meshes,
        validate_image,
        cancelled,
    )?;
    let elements = physical.resolved_nodes().count() + generated;
    Ok(Building {
        physical,
        scene,
        bindings,
        elements,
    })
}

/// How much of a lowered scene is its physical layer: the collision and structure meshes the
/// architectural review reads, which every later stage leaves in place at the front. Beside it,
/// what the build counted against the budgets it shares between its elements
/// ([`crate::budgets`]), so that parts built apart can be summed against them.
#[derive(Clone, Copy, Default)]
pub(crate) struct PhysicalLayer {
    pub(crate) meshes: usize,
    pub(crate) vertices: usize,
    pub(crate) indices: usize,
    pub(crate) colliders: usize,
    /// Position floats and indices right after the physical lowering.
    pub(crate) lowered_positions: usize,
    pub(crate) lowered_indices: usize,
    pub(crate) generated_triangles: usize,
    /// At least what each element budget counted (see [`crate::budgets::Usage::elements`]).
    pub(crate) elements: usize,
    /// Face painting's work, the triangles that looked among every authored triangle, and the
    /// authored triangles.
    pub(crate) paint_work: usize,
    pub(crate) paint_searches: usize,
    pub(crate) authored: usize,
}

impl PhysicalLayer {
    pub(crate) fn usage(&self) -> crate::budgets::Usage {
        crate::budgets::Usage {
            lowered_positions: self.lowered_positions,
            lowered_indices: self.lowered_indices,
            physical_positions: self.vertices * 3,
            physical_indices: self.indices,
            generated_triangles: self.generated_triangles,
            elements: self.elements,
            paint_work: self.paint_work,
            paint_searches: self.paint_searches,
            authored_triangles: self.authored,
        }
    }
}

/// Reviews a lowered physical layer and records its findings in the scene.
pub(crate) fn review(
    scene: &mut Scene,
    root: &Node,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<(), Diagnostic> {
    let findings = crate::validation::review_structure(scene, cancelled).map_err(|message| {
        root.fail(
            if cancelled() {
                "CANCELLED"
            } else {
                "AML_REVIEW"
            },
            message,
        )
    })?;
    let review = crate::review::bind(scene, findings, cancelled)?;
    scene.manifest.reviews = review.findings;
    scene.manifest.diagnostics.extend(review.diagnostics);
    Ok(())
}

/// `review` is false for one part of a scene that is reviewed once its parts are joined.
pub(crate) fn lower(
    building: &mut Building<'_>,
    theme: &mut dyn ThemeAdapter,
    visual: bool,
    retain_solids: bool,
    observe: &dyn Fn(&str),
    cancelled: &(dyn Fn() -> bool + Sync),
    review: bool,
) -> Result<PhysicalLayer, Diagnostic> {
    let Building {
        physical,
        scene,
        elements,
        ..
    } = building;
    theme.prepare(physical, &scene.manifest.materials)?;
    physical.check_cancelled()?;
    physical.validate_relationships()?;
    observe("physical-solids");
    let foliage_collision = plants::collision(physical, theme)?;
    let output = physical.lower(scene, foliage_collision)?;
    let (lowered_positions, lowered_indices) = (scene.positions.len(), scene.indices.len());
    observe("structural-validation");
    physical.validate_structure(&output)?;
    observe("face-materials");
    let render = physical.surfaces(&output, visual || theme.needs_surfaces())?;
    if retain_solids {
        physical.retain_solids(scene, &output)?;
    }
    theme.plan(physical, &mut scene.manifest.diagnostics, &output, &render)?;
    physical.check_cancelled()?;
    observe("architectural-render");
    if visual {
        theme.render_structure(physical, scene, render)?;
    }
    physical.check_cancelled()?;
    observe("physical-context");
    scene.manifest.architecture = Some(physical.context(&output)?);
    let (paint_work, paint_searches, authored) = physical.paint_usage();
    let layer = PhysicalLayer {
        meshes: scene.manifest.meshes.len(),
        vertices: scene.positions.len() / 3,
        indices: scene.indices.len(),
        colliders: scene.manifest.colliders.len(),
        lowered_positions,
        lowered_indices,
        generated_triangles: physical.generated_triangles(),
        elements: *elements,
        paint_work,
        paint_searches,
        authored,
    };
    if review {
        observe("architectural-review");
        self::review(scene, physical.root(), cancelled)?;
    }
    scene.manifest.success = true;
    scene.manifest.vertex_count = scene.positions.len() / 3;
    scene.manifest.index_count = scene.indices.len();
    if visual {
        theme.publish(physical, &mut VisualOutput(scene))?;
    }
    physical.check_cancelled()?;
    observe("asset-publication");
    scene.manifest.materials.retain(|material| {
        scene
            .manifest
            .meshes
            .iter()
            .any(|mesh| mesh.visible && mesh.material.as_deref() == Some(&material.id))
    });
    physical.publish_assets(scene, theme.fallback_source())?;
    physical.check_cancelled()?;
    Ok(layer)
}
