//! Assembles a scene from a Construction contribution and catalog placements.
mod reflections;

use crate::{
    Scene, Session,
    construction::build::{self, Building, ItemOutput, ThemeAdapter, finishes, plants},
};
use std::sync::Mutex;
use superspec_geometry::{Matrix, math};
use superspec_types::{
    architecture::Node,
    diagnostic::Diagnostic,
    hash::fnv1a64,
    lighting::{Light, Lighting},
};

const CEILING_FIXTURE: &str = "@standard/fixtures/service-day.fixture.json";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Visual {
    CollisionOnly,
    Draft,
    DraftLocal,
    Finished,
}

impl From<bool> for Visual {
    fn from(visible: bool) -> Self {
        if visible {
            Self::Finished
        } else {
            Self::CollisionOnly
        }
    }
}

fn place_fixture(
    mut fixture: Light,
    id: String,
    frame: Matrix,
    origin: [f64; 3],
    source: &Node,
) -> Result<Light, Diagnostic> {
    fixture.id = id;
    fixture.position = Some(frame.point(math::add(origin, fixture.position.unwrap_or_default())));
    if let Some(aim) = fixture.aim {
        fixture.aim = Some(
            math::unit(frame.direction(aim))
                .map_err(|message| source.fail("AML_LIGHTING", message))?,
        );
    }
    Ok(fixture)
}

/// What a part of a scene leaves for the build that joins it with the others.
#[derive(Default)]
pub(crate) struct Part {
    pub(crate) layer: build::PhysicalLayer,
    /// The part places lights or reflection volumes of its own.
    pub(crate) lights: bool,
}

/// With `part`, the document is one part of a scene: its architectural review waits for the
/// joined scene, and the part's physical layer is reported for it.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compile_prepared(
    placements: &[superspec_model::instances::Model],
    mut prepared: crate::source::PreparedDocument,
    revision: u32,
    assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    appearance: Visual,
    validate_image: &dyn Fn(&[u8]) -> Result<crate::assets::image_admission::ImageInfo, String>,
    cancelled: &(dyn Fn() -> bool + Sync),
    retain_solids: bool,
    observe: &dyn Fn(&str),
    theme: &mut dyn ThemeAdapter,
    office: Option<&dyn build::BuildingPolicy>,
    catalog_session: Option<&Mutex<Session>>,
    material_profile: crate::authoring::Profile,
    mut part: Option<&mut Part>,
) -> Result<Scene, Diagnostic> {
    let visual = appearance != Visual::CollisionOnly;
    let sources = crate::assets::Sources::new(assets, crate::MAX_SCENE_IMAGE_BYTES);
    let (prefabs, objects) =
        super::prefabs::expand_counted(&mut prepared.document, &|key| sources.read(key))?;
    let mut building = build::prepare(
        placements,
        prepared,
        revision,
        sources,
        visual,
        validate_image,
        cancelled,
        theme,
        office,
    )?;
    let Building {
        physical, scene, ..
    } = &mut building;
    if !prefabs.is_empty() {
        let placements = physical
            .resolved_nodes()
            .filter_map(|node| {
                Some(superspec_model::prefab::Placement {
                    id: node.id.clone(),
                    prefab: node.source.text("studiospec-prefab")?.into(),
                    frame: node.matrix.columns(),
                })
            })
            .collect();
        scene.manifest.game_objects = Some(superspec_model::prefab::World {
            format: "studiospec-world",
            version: 1,
            prefabs,
            placements,
        });
    }
    let mut unprofiled_fixtures = Vec::new();
    let mut fitted_reflections = reflections::ReflectionVolumes::new();
    if visual {
        let root = physical.root();
        let effects: Vec<_> = root
            .text("lighting-effects")
            .unwrap_or_default()
            .split_whitespace()
            .collect();
        let frames = root.text("lighting-fixtures");
        let profile = root
            .text("lighting-profile")
            .or_else(|| theme.lighting_profile());
        if profile.is_none() && (!effects.is_empty() || frames.is_some()) {
            return Err(root.fail(
                "AML_LIGHTING",
                "Lighting effects and fixtures need a lighting profile.",
            ));
        }
        let mut fitted_fixtures = Vec::new();
        for node in physical.visual_placements("group") {
            if let Some(record) = node.source.text("building-reflection") {
                fitted_reflections.place(record, &node.id, node.matrix, &node.source)?;
            }
            let Some(record) = node.source.text("building-fixture") else {
                continue;
            };
            let fixture: Light = serde_json::from_str(record)
                .map_err(|error| node.source.fail("AML_LIGHTING", error.to_string()))?;
            fitted_fixtures.push(place_fixture(
                fixture,
                format!("fixture-{:016x}", fnv1a64(node.id.as_bytes())),
                node.matrix,
                [0.; 3],
                &node.source,
            )?);
        }
        let mut boxes = physical
            .visual_placements("box")
            .filter_map(|node| {
                node.source
                    .text("lighting-fixture")
                    .map(|mode| (node, mode))
            })
            .peekable();
        if let Some(part) = &mut part {
            part.lights = boxes.peek().is_some()
                || !fitted_fixtures.is_empty()
                || !fitted_reflections.is_empty();
        }
        if profile.is_some()
            || boxes.peek().is_some()
            || !fitted_fixtures.is_empty()
            || !fitted_reflections.is_empty()
        {
            let resolved = profile
                .map(|profile| crate::style::profile_with_assets(profile, &effects, assets))
                .transpose()
                .map_err(|error| root.fail("AML_LIGHTING", error))?;
            let (mut lighting, style, template) = resolved.map_or_else(
                || (Lighting::default(), None, None),
                |resolved| (resolved.lighting, Some(resolved.style), resolved.fixture),
            );
            let mut fixtures = fitted_fixtures;
            for name in frames.unwrap_or_default().split_whitespace() {
                let frame = physical.frame(name).ok_or_else(|| {
                    root.fail("AML_LIGHTING", format!("Unknown fixture frame {name}."))
                })?;
                let fixture = template.clone().ok_or_else(|| {
                    root.fail(
                        "AML_LIGHTING",
                        "The lighting profile has no fixture template.",
                    )
                })?;
                fixtures.push(place_fixture(fixture, name.into(), frame, [0.; 3], root)?);
            }
            if let Some(&(first, _)) = boxes.peek() {
                let template = template.map_or_else(
                    || {
                        let text = superspec_catalog::text(CEILING_FIXTURE).ok_or_else(|| {
                            first
                                .source
                                .fail("AML_LIGHTING", format!("Missing {CEILING_FIXTURE}."))
                        })?;
                        serde_json::from_str(text)
                            .map_err(|error| first.source.fail("AML_LIGHTING", error.to_string()))
                    },
                    Ok,
                )?;
                for (node, mode) in boxes {
                    let mut fixture = template.clone();
                    fixture.runtime = (mode == "runtime").then_some(true);
                    let id = if node.id.len() <= 56
                        && node.id.bytes().all(|byte| {
                            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.')
                        }) {
                        format!("fixture-{}", node.id)
                    } else {
                        format!("fixture-{:016x}", fnv1a64(node.id.as_bytes()))
                    };
                    let origin = if node.source.text("anchor") == Some("bottom-center") {
                        [0.; 3]
                    } else {
                        [
                            node.source.number("width", 1.) / 2.,
                            node.source.number("depth", 1.) / 2.,
                            0.,
                        ]
                    };
                    fixtures.push(place_fixture(
                        fixture,
                        id,
                        node.matrix,
                        origin,
                        &node.source,
                    )?);
                }
            }
            if profile.is_some() {
                lighting.lights.extend(fixtures);
                if let Some(error) = lighting.validate().first() {
                    return Err(root.fail("AML_LIGHTING", error.to_string()));
                }
                scene.manifest.lighting = Some(lighting);
                scene.manifest.style = style;
            } else {
                unprofiled_fixtures = fixtures;
            }
        }
    }
    let layer = build::lower(
        &mut building,
        theme,
        visual,
        retain_solids,
        observe,
        cancelled,
        part.is_none(),
    )?;
    let layer = build::PhysicalLayer {
        // Prefab expansion has a budget of its own; a part's count stands for whichever is more.
        elements: layer.elements.max(objects),
        ..layer
    };
    crate::budgets::record(layer.usage());
    if let Some(part) = part {
        part.layer = layer;
    }
    let Building {
        physical,
        mut scene,
        bindings,
        ..
    } = building;
    if visual {
        let items =
            ItemOutput::new(scene).map_err(|message| physical.root().fail("AML_ITEM", message))?;
        let items = if appearance == Visual::DraftLocal {
            items.retain_local_draws(physical.world_space_lod_owners())
        } else {
            items
        };
        let items = theme.place_items(&physical, items)?;
        if !bindings.is_empty()
            || physical.visual_placements("foliage").next().is_some()
            || physical.visual_placements("visual-item").next().is_some()
            || physical
                .visual_placements("stairs")
                .any(|node| node.source.text("src").is_some())
            || physical.windows().next().is_some()
        {
            let local;
            let catalog = match catalog_session {
                Some(session) => session,
                None => {
                    local = Mutex::new(
                        Session::with_native_generators(32 * 1024 * 1024, None)
                            .expect("catalog session budget"),
                    );
                    &local
                }
            };
            let mut catalog = catalog.lock().map_err(|_| {
                physical
                    .root()
                    .fail("AML_MATERIAL", "The catalog build session is unavailable.")
            })?;
            catalog.set_world_material_profile(material_profile);
            observe("catalog-items");
            let items = items.place_windows(&physical, &mut catalog, cancelled)?;
            let items = items.place_catalog(
                &physical,
                theme,
                &mut catalog,
                matches!(appearance, Visual::Draft | Visual::DraftLocal),
                cancelled,
            )?;
            observe("catalog-foliage");
            let items = plants::place(items, &physical, theme, &catalog, cancelled)?;
            observe("item-composition");
            scene = items.finish();
            observe("world-materials");
            if appearance == Visual::Finished {
                scene = finishes::apply(scene, bindings, &physical, &mut catalog, cancelled)?;
            }
        } else {
            scene = items.finish();
        }
        physical.install_assembly_lods(&mut scene)?;
    }
    if !unprofiled_fixtures.is_empty() || !fitted_reflections.is_empty() {
        let (receivers, bounds) = if fitted_reflections.is_empty() {
            (None, None)
        } else {
            (
                crate::lighting::receivers::reflection_receiver_bounds(&scene),
                crate::lighting::receivers::visible_bounds(&scene).map(|(min, max)| [min, max]),
            )
        };
        let lighting = scene
            .manifest
            .lighting
            .get_or_insert_with(Lighting::default);
        lighting.lights.extend(unprofiled_fixtures);
        fitted_reflections.install(lighting, receivers, bounds);
        if let Some(error) = lighting.validate().first() {
            return Err(physical.root().fail("AML_LIGHTING", error.to_string()));
        }
    }
    observe("complete");
    physical.check_cancelled()?;
    Ok(scene)
}
