//! Bind reusable TreeSpec assets to authored foliage placements.
use super::{ItemOutput, PhysicalBuild, ThemeAdapter};
use crate::{
    Session,
    treespec::{
        catalog::plant_model,
        grass::{DensityMask, GrassSite, GroundMesh},
        scene,
    },
};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_aml::architecture::Document;
use superspec_model::instances::Model;
use superspec_types::{
    architecture::Node,
    asset::{ImportBase, resolve},
    collision::CollisionBox,
    diagnostic::{Diagnostic, SourceLocation},
    plant::PlantRow,
};

/// Trees of one species written by one source element: one set of batches, a row per tree.
struct RowGroup {
    key: String,
    species: Arc<Model>,
    source: SourceLocation,
    /// The error a failure to place the rows reports: at the group's element.
    failure: Diagnostic,
    rows: Vec<PlantRow>,
}

fn source_key(node: &Node, theme: &dyn ThemeAdapter) -> Result<String, Diagnostic> {
    let reference = node
        .text("src")
        .or_else(|| node.text("role").and_then(|role| theme.plant(role)))
        .ok_or_else(|| node.fail("AML_FOLIAGE", "No asset is bound to this foliage role."))?;
    resolve("", reference, ImportBase::Project)
        .filter(|key| key.ends_with(".tree.json") || key.ends_with(".grass.json"))
        .ok_or_else(|| {
            node.fail(
                "AML_FOLIAGE",
                format!("Invalid TreeSpec source {reference}."),
            )
        })
}

fn catalog_source(key: &str) -> Result<&'static str, String> {
    superspec_catalog::text(key).ok_or_else(|| format!("No TreeSpec source {key}."))
}

fn local_source<'a>(key: &str, bytes: &'a [u8]) -> Result<&'a str, String> {
    if bytes.len() > crate::treespec::MAX_DEFINITION_BYTES {
        return Err(format!("{key} exceeds the TreeSpec definition size limit."));
    }
    std::str::from_utf8(bytes).map_err(|error| format!("Invalid TreeSpec source {key}: {error}."))
}

/// Admit the same explicitly authored collision in visual and collision-only builds, without
/// loading foliage companions or generating any foliage geometry.
pub(crate) fn collision(
    physical: &PhysicalBuild<'_>,
    theme: &dyn ThemeAdapter,
) -> Result<BTreeMap<String, CollisionBox>, Diagnostic> {
    let mut collision_by_source = BTreeMap::new();
    let mut placed = BTreeMap::new();
    for node in physical.collision_placements("foliage") {
        physical.check_cancelled()?;
        let source = &node.source;
        let fail = |error: String| source.fail("AML_FOLIAGE", error);
        let key = source_key(source, theme)?;
        if !key.ends_with(".tree.json") {
            continue;
        }
        let shape = match collision_by_source.entry(key) {
            std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                let key = entry.key();
                let bytes;
                let text = if key.starts_with('@') {
                    catalog_source(key).map_err(&fail)?
                } else {
                    bytes = physical.asset(key).map_err(&fail)?;
                    local_source(key, &bytes).map_err(&fail)?
                };
                let definition = crate::treespec::tree::parse(key, text)
                    .map_err(|error| fail(error.to_string()))?;
                *entry.insert(definition.collision)
            }
        };
        if let Some(shape) = shape {
            placed.insert(node.id.clone(), shape);
        }
    }
    Ok(placed)
}

pub(crate) fn library_assets(
    document: &Document,
    theme: &dyn ThemeAdapter,
    supplied: &dyn Fn(&str) -> Result<Arc<[u8]>, String>,
    names: &mut BTreeSet<String>,
) -> Result<(), Diagnostic> {
    let mut examined = BTreeSet::new();
    let mut inspected = BTreeSet::new();
    let mut pending: Vec<_> = document.elements.iter().collect();
    while let Some(node) = pending.pop() {
        if !node.boolean("visible", true) || node.kind == "collision" {
            continue;
        }
        if node.kind == "foliage" {
            let key = source_key(node, theme)?;
            if key.ends_with(".tree.json") && inspected.insert(key.clone()) {
                let fail = |error: String| node.fail("AML_FOLIAGE", error);
                let bytes;
                let text = if key.starts_with('@') {
                    catalog_source(&key).map_err(&fail)?
                } else {
                    // The browser mounts user assets before discovering catalog companions.
                    let Ok(supplied) = supplied(&key) else {
                        continue;
                    };
                    bytes = supplied;
                    local_source(&key, &bytes).map_err(&fail)?
                };
                names.extend(
                    scene::dependencies(&key, text)
                        .map_err(&fail)?
                        .into_iter()
                        .filter(|name| {
                            name.starts_with("superspec-material:") || name.starts_with('@')
                        }),
                );
            }
        } else if node.kind == "instance"
            && let Some(key) = node.text("ref")
            && examined.insert(key)
            && let Some(definition) = document.declarations.get(key)
        {
            pending.push(definition);
        }
        pending.extend(&node.children);
    }
    Ok(())
}

fn grass_site(node: &Node) -> Result<GrassSite, Diagnostic> {
    // Construction can supply the tessellated receiver of a fitted bed.
    let points = node.points("points");
    if !points.is_empty() {
        let ([x0, y0], [x1, y1]) = points.iter().fold(
            ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]),
            |(low, high), p| {
                (
                    std::array::from_fn(|i| low[i].min(p[i])),
                    std::array::from_fn(|i| high[i].max(p[i])),
                )
            },
        );
        return Ok(GrassSite {
            ground: GroundMesh {
                positions: points,
                indices: node
                    .triangles()
                    .into_iter()
                    .flatten()
                    .map(|i| i as u32)
                    .collect(),
            },
            // The mesh already supplies soil and all clip edges. Treat the
            // bounds as a mask so a rectangular tile also uses that receiver.
            mask: DensityMask::Polygon {
                points: vec![[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
            },
        });
    }
    let half_x = 0.5 * node.number("width", 0.);
    let half_y = 0.5 * node.number("depth", 0.);
    if half_x <= 0. || half_y <= 0. {
        return Err(node.fail(
            "AML_FOLIAGE",
            "A grass patch needs positive width and depth in meters.",
        ));
    }
    Ok(GrassSite {
        ground: GroundMesh {
            positions: vec![
                [-half_x, -half_y, 0.],
                [half_x, -half_y, 0.],
                [half_x, half_y, 0.],
                [-half_x, half_y, 0.],
            ],
            indices: vec![0, 1, 2, 0, 2, 3],
        },
        mask: DensityMask::Uniform,
    })
}

pub(crate) fn place<'a>(
    mut items: ItemOutput,
    physical: &'a PhysicalBuild<'_>,
    theme: &dyn ThemeAdapter,
    session: &Session,
    cancelled: &dyn Fn() -> bool,
) -> Result<ItemOutput, Diagnostic> {
    let mut grass_atlases = BTreeMap::new();
    // A tree's model depends on its source alone, so placements of one source share it
    // without hashing the definition or listing its companions again.
    let mut trees = BTreeMap::<String, Arc<Model>>::new();
    // Keyed by species and by the element's source range, so a pick still names its element.
    let mut groups = BTreeMap::<(String, usize, Option<usize>), RowGroup>::new();
    let open = || {
        session
            .item_memo
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    };
    for node in physical.visual_placements("foliage") {
        physical.check_cancelled()?;
        let fail = |error: String| node.source.fail("AML_FOLIAGE", error);
        let key = source_key(&node.source, theme)?;
        let local = if let Some(local) = trees.get(&key) {
            local.clone()
        } else {
            let bytes;
            let text = if key.starts_with('@') {
                catalog_source(&key).map_err(&fail)?
            } else {
                bytes = physical.asset(&key).map_err(&fail)?;
                local_source(&key, &bytes).map_err(&fail)?
            };
            let site = key
                .ends_with(".grass.json")
                .then(|| grass_site(&node.source))
                .transpose()?;
            // A grass model is a function of its definition and site: the same ones, bit for
            // bit, give the model built before without digesting the site again.
            let kept = site
                .as_ref()
                .and_then(|site| open().grass(&node.id, &key, text, site));
            if let Some(kept) = kept {
                kept
            } else {
                let local = plant_model(
                    session,
                    &key,
                    text,
                    site.as_ref(),
                    &mut grass_atlases,
                    &|path| physical.asset(path),
                    cancelled,
                )
                .map_err(&fail)?;
                match site {
                    Some(site) => open().keep_grass(&node.id, &key, text, site, local.clone()),
                    None => {
                        trees.insert(key.clone(), local.clone());
                    }
                }
                local
            }
        };
        // A tree with its species' own wind and an unsheared pose is a row of that species, when
        // each of the species' batches draws it once: a renderer then finds the whole plant at
        // each instance's placement.
        if !key.ends_with(".grass.json")
            && local
                .batches
                .iter()
                .all(|batch| batch.placements.len() == 1)
            && WIND
                .iter()
                .all(|name| node.source.number(name, f64::NAN).is_nan())
            && let Ok(placement) = crate::treespec::batches::placement(&node.matrix.0)
        {
            let location = &node.source.source;
            groups
                .entry((key.clone(), location.offset, location.end))
                .or_insert_with(|| RowGroup {
                    key: key.clone(),
                    species: local.clone(),
                    source: location.clone(),
                    failure: node.source.fail("AML_FOLIAGE", ""),
                    rows: Vec::new(),
                })
                .rows
                .push(PlantRow {
                    id: node.id.clone(),
                    variant: 0,
                    placement,
                    random: row_random(placement.translation),
                    tint: None,
                    wind: None,
                });
            continue;
        }
        // The piece a placement adds is a function of its plant model, pose and wind.
        let pose: Vec<u64> = node
            .matrix
            .0
            .iter()
            .flatten()
            .copied()
            .chain(WIND.map(|name| node.source.number(name, f64::NAN)))
            .map(f64::to_bits)
            .chain([u64::from(items.keeps(&node.id) == Some(true))])
            .collect();
        if items.keeps(&node.id).is_some() {
            let kept = open().plant(&node.id, &local, &pose, false);
            if let Some(kept) = kept {
                items = items
                    .append_kept(&node.id, &node.source.source, &kept)
                    .map_err(&fail)?;
                continue;
            }
        }
        let mut placed =
            scene::place_tree(&local, &node.id, node.matrix, &node.source.source).map_err(&fail)?;
        for batch in &mut placed.batches {
            if let Some(wind) = &mut batch.foliage_wind {
                *wind = override_wind(&node.source, *wind);
            }
            if let Some(look) = &mut batch.foliage {
                look.wind = override_wind(&node.source, look.wind);
            }
        }
        items = if items.keeps(&node.id).is_some() {
            items.attach_keeping(&node.id, placed, |scene, receiver| {
                open().keep_plant(
                    &node.id,
                    local.clone(),
                    pose,
                    scene,
                    receiver,
                    node.source.source.clone(),
                )
            })
        } else {
            items.attach_visual(&node.id, placed)
        }
        .map_err(&fail)?;
    }
    for group in groups.into_values() {
        let failure = group.failure.clone();
        items = place_rows(items, group, session).map_err(|error| Diagnostic {
            message: error.into_boxed_str(),
            ..failure
        })?;
    }
    Ok(items)
}

/// Place a group's rows as one model. Every batch draws one placement per row, so with more
/// than one row each batch names its rows' owners in order, as repeated catalog items do.
fn place_rows(items: ItemOutput, group: RowGroup, session: &Session) -> Result<ItemOutput, String> {
    use crate::treespec::species::{PlantSpecies, instance};
    use superspec_types::batch::attribute::TILE;
    let owner = group.rows[0].id.clone();
    let open = || {
        session
            .item_memo
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    };
    // The piece is a function of the species model and its rows; the source range is rewritten.
    // Each row's owner decides whether its draws stay local, so every one is in the pose.
    let pose = items
        .keeps(&owner)
        .map(|_| rows_pose(&group.rows, |id| items.keeps(id) == Some(true)));
    if let Some(pose) = &pose
        && let Some(kept) = open().plant(&owner, &group.species, pose, true)
    {
        return items.append_kept(&owner, &group.source, &kept);
    }
    let local = group.species.clone();
    let source = group.source.clone();
    let species = PlantSpecies {
        id: group.key.clone(),
        key: group.key,
        variants: vec![group.species],
    };
    let mut model = instance(&species, &owner, &group.rows)?;
    // `instance` names its owner on every transport record, one run of records per row.
    let per_row = model.tree_transport.len() / group.rows.len();
    if per_row > 0 {
        for (records, row) in model.tree_transport.chunks_mut(per_row).zip(&group.rows) {
            for record in records {
                record.owner.clone_from(&row.id);
            }
        }
    }
    for local in &mut model.instances {
        local.source.clone_from(&group.source);
    }
    let shared = group.rows.len() > 1;
    // Shared rows are tiles of their batches, one per row: a renderer culls and chooses a level
    // for each tree, and finds each tree's base at its own placement.
    let tiles: Vec<f32> = (0..group.rows.len()).map(|row| row as f32).collect();
    for batch in &mut model.batches {
        batch.source.clone_from(&group.source);
        if shared {
            batch.template = Some(batch.id.clone());
            batch.scalars.insert(TILE.into(), tiles.clone());
        }
    }
    let owners: Vec<String> = group.rows.iter().map(|row| row.id.clone()).collect();
    let hosts = owners.iter().cloned().collect();
    let batch_owners = if shared {
        BTreeMap::from([(owner.clone(), owners)])
    } else {
        BTreeMap::new()
    };
    let keep = pose.map(|pose| {
        let owner = owner.clone();
        move |scene| open().keep_plant(&owner, local, pose, scene, None, source)
    });
    items.attach_shared(&hosts, model, batch_owners, keep)
}

/// Everything about a group's rows that its scene piece depends on, with whether each row's
/// owner draws in world space.
fn rows_pose(rows: &[PlantRow], world: impl Fn(&str) -> bool) -> Vec<u64> {
    let mut pose = vec![1 << 63];
    for row in rows {
        pose.push(u64::from(world(&row.id)));
        let placement = &row.placement;
        pose.extend(
            placement
                .translation
                .iter()
                .chain(&placement.rotation)
                .chain(&placement.scale)
                .map(|value| value.to_bits()),
        );
        pose.push(u64::from(row.random.to_bits()));
        pose.push(row.id.len() as u64);
        pose.extend(row.id.as_bytes().chunks(8).map(|chunk| {
            chunk
                .iter()
                .fold(0u64, |word, byte| (word << 8) | u64::from(*byte))
        }));
    }
    pose
}

/// A value in [0, 1) for a tree's wind phase. It follows where the tree stands, so the same
/// tree draws the same however it is written: directly, from a prefab, or renamed.
fn row_random(at: [f64; 3]) -> f32 {
    let hash = at
        .iter()
        .flat_map(|value| value.to_bits().to_le_bytes())
        .fold(0xcbf2_9ce4_8422_2325_u64, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3)
        });
    (hash >> 40) as f32 / (1u64 << 24) as f32
}

/// The attributes [`override_wind`] reads.
const WIND: [&str; 7] = [
    "wind-strength",
    "wind-angle",
    "wind-flutter",
    "wind-azimuth",
    "wind-scale",
    "wind-speed",
    "wind-bias",
];

fn override_wind(
    node: &Node,
    mut wind: superspec_types::batch::FoliageWind,
) -> superspec_types::batch::FoliageWind {
    let strength = node.number("wind-strength", 1.);
    wind.angle = (node.number("wind-angle", wind.angle) * strength).min(60.);
    wind.flutter = (node.number("wind-flutter", wind.flutter) * strength).min(20.);
    wind.azimuth = node.number("wind-azimuth", wind.azimuth);
    wind.scale = node.number("wind-scale", wind.scale);
    wind.speed = node.number("wind-speed", wind.speed);
    wind.bias = node.number("wind-bias", wind.bias);
    wind
}
