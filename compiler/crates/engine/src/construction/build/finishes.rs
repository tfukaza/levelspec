//! Theme and explicit MaterialSpec bindings for AML receiving surfaces.
use super::{PhysicalBuild, ThemeAdapter};
use crate::{
    Scene, Session,
    authoring::{Anchor, ContactScene, Mapping, Receiver, Request, material::precomputed_images},
    materialspec::program::{self, MaterialRequest, Sources},
};
use std::collections::{BTreeMap, BTreeSet};
use superspec_aml::architecture::Document;
use superspec_geometry::{Matrix, math::length};
use superspec_model::{composition::WorldModel, library_assets::LibraryDependencies};
use superspec_types::{architecture::Node, diagnostic::Diagnostic};

const MAX_RECIPE_PREVIEW_RESOLUTION: usize = 1024;

pub(crate) struct Binding {
    node: Node,
    source: String,
    material: MaterialRequest,
    preview_resolution: Option<usize>,
    texel_density: Option<f64>,
}

pub(crate) fn bindings(
    document: &Document,
    theme: &dyn ThemeAdapter,
) -> Result<Vec<Binding>, Diagnostic> {
    document
        .declarations
        .values()
        .filter(|node| node.kind == "material")
        .filter_map(|node| binding(node, theme).transpose())
        .collect()
}

fn binding(node: &Node, theme: &dyn ThemeAdapter) -> Result<Option<Binding>, Diagnostic> {
    let fail = |message: String| node.fail("AML_MATERIAL", message);
    let preview_resolution = node.optional_number("recipe-preview-resolution");
    if preview_resolution.is_some_and(|value| {
        value.fract() != 0. || !(16. ..=MAX_RECIPE_PREVIEW_RESOLUTION as f64).contains(&value)
    }) {
        return Err(fail(format!(
            "Recipe preview resolution must be an integer from 16 to {MAX_RECIPE_PREVIEW_RESOLUTION}."
        )));
    }
    let preview_resolution = preview_resolution.map(|value| value as usize);
    let texel_density = node.optional_number("recipe-texel-density");
    if texel_density.is_some_and(|n| !superspec_types::material::receiver::valid_texel_density(n)) {
        return Err(fail(
            "Recipe texel density must be finite and positive.".into(),
        ));
    }
    let mut material = if let Some(entry) = node.text("recipe") {
        MaterialRequest {
            entry: entry.into(),
            ..Default::default()
        }
    } else if let Some(role) = node.text("role") {
        theme
            .finish(role)
            .cloned()
            .ok_or_else(|| fail(format!("No material bound to role {role}.")))?
    } else if node.text("recipe-parameters").is_some() {
        return Err(fail(
            "Recipe parameters need a material recipe or role.".into(),
        ));
    } else if node.text("recipe-mapping").is_some() {
        return Err(fail(
            "Recipe mapping needs a material recipe or role.".into(),
        ));
    } else if preview_resolution.is_some() {
        return Err(fail(
            "Recipe preview resolution needs a material recipe or role.".into(),
        ));
    } else if texel_density.is_some() {
        return Err(fail(
            "Recipe texel density needs a material recipe or role.".into(),
        ));
    } else {
        return Ok(None);
    };
    if let Some(parameters) = node.text("recipe-parameters") {
        let overrides: BTreeMap<String, serde_json::Value> = serde_json::from_str(parameters)
            .map_err(|error| fail(format!("Invalid material recipe parameters: {error}")))?;
        material.parameters.extend(overrides);
    }
    if let Some(mapping) = node.text("recipe-mapping") {
        material.mapping = Some(
            serde_json::from_value(mapping.into())
                .map_err(|error| fail(format!("Invalid recipe mapping: {error}")))?,
        );
    }
    let source = superspec_catalog::material_module(&material.entry)
        .ok_or_else(|| fail(format!("No MaterialSpec source {}.", material.entry)))?;
    Ok(Some(Binding {
        node: node.clone(),
        material,
        source: source.into(),
        preview_resolution,
        texel_density,
    }))
}

pub(crate) fn library_assets(
    bindings: Vec<Binding>,
    images: &mut LibraryDependencies,
) -> Result<(), Diagnostic> {
    let mut entries = BTreeSet::new();
    for Binding {
        node,
        source,
        material,
        ..
    } in bindings
    {
        // All declarations of a catalog recipe compile the same source and imports.
        if !entries.insert(material.entry.clone()) {
            continue;
        }
        images
            .optional
            .extend(precomputed_images(&material.entry, &source).map(str::to_owned));
        let modules = BTreeMap::from([(material.entry.clone(), source)]);
        let program = program::compile(&Sources {
            entry: material.entry,
            modules,
        })
        .map_err(|errors| {
            node.fail(
                "AML_MATERIAL",
                errors.first().map_or_else(
                    || "Invalid MaterialSpec recipe.".into(),
                    |error| error.message.clone(),
                ),
            )
        })?;
        images.required.extend(
            program
                .metadata()
                .required_inputs
                .iter()
                .filter_map(|input| input.strip_prefix("image:"))
                .filter(|name| name.starts_with("superspec-material:") || name.starts_with('@'))
                .map(str::to_owned),
        );
    }
    Ok(())
}

/// Orient a rectangular member's pattern along its installed long dimension.
/// Dimensions select the axes; the renderer normalizes the frame to world metres.
fn box_pattern_anchor(matrix: Matrix, size: [f64; 3]) -> Anchor {
    let spans = [0, 1, 2].map(|i| size[i] * length(matrix.0[i]));
    let mut axes = [0, 1, 2];
    axes.sort_by(|&a, &b| spans[b].total_cmp(&spans[a]));
    Anchor {
        origin: matrix.0[3],
        u: matrix.0[axes[0]],
        v: matrix.0[axes[1]],
    }
}

pub(crate) fn apply(
    scene: Scene,
    bindings: Vec<Binding>,
    physical: &PhysicalBuild<'_>,
    session: &mut Session,
    cancelled: &dyn Fn() -> bool,
) -> Result<Scene, Diagnostic> {
    if bindings.is_empty() {
        return Ok(scene);
    }
    let revision = scene.manifest.revision;
    let authoring_revision = session.build_epoch();
    let fail = |message: String| physical.root().fail("AML_MATERIAL", message);
    let contacts = std::cell::OnceCell::<ContactScene>::new();
    let box_anchors = std::cell::OnceCell::<BTreeMap<&str, Anchor>>::new();
    let mut requests = Vec::new();
    let profile = session.world_material_profile;
    let (default_resolution, density) = match profile {
        crate::authoring::Profile::Preview => (256, 64.),
        crate::authoring::Profile::Production => (1024, 96.),
        crate::authoring::Profile::Ultra => (2048, 128.),
    };
    for binding in bindings {
        physical.check_cancelled()?;
        let receivers: Vec<_> = scene
            .manifest
            .meshes
            .iter()
            .filter(|mesh| mesh.visible && mesh.material.as_deref() == Some(&binding.node.id))
            .map(|mesh| Receiver::from_mesh(&scene, mesh, None))
            .collect();
        if receivers.is_empty() {
            continue;
        }
        let mut anchors = BTreeMap::new();
        if binding.material.mapping == Some(Mapping::Anchored) {
            let by_object = box_anchors.get_or_init(|| {
                physical
                    .visual_placements("box")
                    .map(|node| {
                        let size =
                            ["width", "depth", "height"].map(|axis| node.source.number(axis, 1.));
                        (node.id.as_str(), box_pattern_anchor(node.matrix, size))
                    })
                    .collect()
            });
            for receiver in &receivers {
                if let Some(anchor) = by_object.get(receiver.object_id.as_str()) {
                    anchors.insert(receiver.id.clone(), *anchor);
                }
            }
        }
        let mut resolution = default_resolution;
        let mut raster_profile = profile;
        if binding.texel_density.is_some() {
            // Explicit density is independent of the preview or production atlas cap.
            raster_profile = crate::authoring::Profile::Ultra;
        } else if profile == crate::authoring::Profile::Preview {
            resolution = binding.preview_resolution.unwrap_or(resolution);
            if profile.max_resolution().is_some_and(|max| resolution > max) {
                // Only the authored binding uses production-sized rasters.
                raster_profile = crate::authoring::Profile::Production;
            }
        }
        let mut request = Request {
            entry: binding.material.entry,
            source: binding.source,
            parameters: binding.material.parameters,
            seed: binding.material.seed,
            mapping: binding.material.mapping.unwrap_or_default(),
            profile: raster_profile,
            resolution,
            texel_density: binding.texel_density.or(Some(density)),
            fit_texel_density: binding.texel_density.is_none()
                && profile != crate::authoring::Profile::Preview,
            receivers,
            anchors,
            ..Default::default()
        };
        session
            .add_scene_contacts(&mut request, &scene, &contacts, cancelled)
            .map_err(|errors| material_error(&binding.node, errors))?;
        requests.push((binding.node, request));
    }
    if requests.is_empty() {
        return Ok(scene);
    }
    let mut scene = scene;
    if session.page_materials {
        for (node, request) in &mut requests {
            session
                .page_world_material(&mut scene, request, cancelled)
                .map_err(|errors| material_error(node, errors))?;
        }
    }
    let mut world =
        WorldModel::from_scene_with_limits(scene, session.world_limits).map_err(&fail)?;
    for (node, request) in requests {
        physical.check_cancelled()?;
        let selected = request
            .receivers
            .iter()
            .map(|receiver| receiver.id.clone())
            .collect();
        let output = session
            .build_bound_material(
                &request,
                authoring_revision,
                &|name| physical.asset(name),
                cancelled,
            )
            .map_err(|errors| material_error(&node, errors))?;
        world
            .replace_receivers(output.model, selected)
            .map_err(|message| node.fail("AML_MATERIAL", message))?;
    }
    world.scene_cancellable(revision, cancelled).map_err(fail)
}

fn material_error(node: &Node, errors: Vec<crate::authoring::Diagnostic>) -> Diagnostic {
    node.fail(
        "AML_MATERIAL",
        errors
            .into_iter()
            .map(|finding| finding.message)
            .collect::<Vec<_>>()
            .join("\n"),
    )
}
