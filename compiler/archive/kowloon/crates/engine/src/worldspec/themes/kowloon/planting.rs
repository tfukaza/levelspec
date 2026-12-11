//! Illustrated avenue vegetation. A shadow batch carries the local density sites and twigs
//! that the shared renderer draws, alongside the trunk and branch LODs.
use super::cache::Cache;
use crate::{
    treespec::{
        batches::{self, FoliageBatch},
        looks::canopy::{editable_levels, growth_mass},
        tree,
    },
    buildingspec::build::ItemOutput,
};
use std::sync::{Arc, Mutex};
use superspec_types::{architecture::Node, batch::FoliageFamily, diagnostic::Diagnostic};

pub(super) const STREET: &str = "@kowloon/street.tree.json";
pub(super) const STREET_ITEM: &str = "@kowloon/street-item.tree.json";
const SHRUB: &str = "@kowloon/shrub.tree.json";
const GROUNDCOVER: &str = "@kowloon/groundcover.tree.json";

pub(super) fn shipped_plant(key: &str) -> Result<tree::TreeDefinition, String> {
    let text =
        superspec_catalog::text(key).ok_or_else(|| format!("Missing foliage asset {key}."))?;
    tree::parse(key, text).map_err(|error| error.to_string())
}

/// The median's planting: dense, low mounds of groundcover between its planter kerbs, painted
/// as one mass made of the leaf sites and twigs of many small shrubs (each its own seed and
/// size, on a staggered row about 0.6 m apart). It is carried by an invisible box over the
/// planter, a `shadow` batch (drawn at every level, casting nothing for a mass), so the planting
/// is culled and drawn as one.
fn groundcover(
    shrub: &tree::TreeDefinition,
    look: &tree::EditableCanopy,
    length: f64,
    width: f64,
    point: &dyn Fn(f64, f64) -> [f64; 2],
    cancelled: &dyn Fn() -> bool,
    height: &dyn Fn(f64, f64) -> f64,
) -> Result<FoliageBatch, String> {
    use superspec_types::batch::FoliageMass;
    let inset = 0.32;
    let along = [
        2.5_f64.min(length / 4.) + inset,
        length - 3.5_f64.min(length / 4.) - inset,
    ];
    let across = [width / 2. - 0.85 + inset, width / 2. + 0.85 - inset];
    let [bx, by] = point(along[0], across[0]);
    let base = [bx, by, height(bx, by)];
    let spacing = 0.6;
    let rows = ((across[1] - across[0]) / spacing).floor() as usize + 1;
    let (mut sites, mut twigs) = (vec![], vec![]);
    let mut k = 0u64;
    let mut station = along[0];
    while station <= along[1] {
        for row in 0..rows {
            k += 1;
            // A stable jitter in [-0.5, 0.5) per mound and purpose.
            let jitter = |n: u64| {
                ((k.wrapping_mul(2_654_435_761) ^ n.wrapping_mul(40_503)) % 1000) as f64 / 1000.
                    - 0.5
            };
            let s = station + 0.5 * spacing * (row % 2) as f64 + 0.3 * spacing * jitter(1);
            if s > along[1] {
                continue;
            }
            let t = if rows == 1 {
                0.5 * (across[0] + across[1])
            } else {
                across[0] + (across[1] - across[0]) * row as f64 / (rows - 1) as f64
            } + 0.2 * spacing * jitter(2);
            let mut definition = shrub.clone().scaled_growth(0.3 + 0.1 * (jitter(3) + 0.5));
            definition.seed = shrub.seed + k;
            let plant = tree::generate(&definition, cancelled).map_err(|e| e.to_string())?;
            let mass = growth_mass(&definition, &plant);
            let [x, y] = point(s, t);
            let o = [x - base[0], y - base[1], height(x, y) - 0.04 - base[2]];
            sites.extend(
                mass.sites
                    .iter()
                    .map(|[a, b, c, size]| [a + o[0], b + o[1], c + o[2], *size]),
            );
            twigs.extend(mass.twigs.into_iter().map(|twig| {
                twig.into_iter()
                    .map(|p| [p[0] + o[0], p[1] + o[1], p[2] + o[2]])
                    .collect::<Vec<_>>()
            }));
        }
        station += spacing;
    }
    // The carrier: the shrub's shadow proxy batch with its mesh replaced by the box around the
    // planting's sites.
    let template = tree::generate(shrub, cancelled).map_err(|e| e.to_string())?;
    let mut carrier = batches::tree_levels_for(&template, base, &look.batch(&shrub.id), |f| {
        f == FoliageFamily::Shadow
    })?
    .into_iter()
    .next()
    .ok_or("Missing groundcover shadow proxy")?;
    let (mut low, mut high) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for site in &sites {
        for axis in 0..3 {
            low[axis] = low[axis].min(site[axis] - 0.2);
            high[axis] = high[axis].max(site[axis] + 0.2);
        }
    }
    let corner = |i: usize| {
        [
            if i & 1 == 0 { low[0] } else { high[0] },
            if i & 2 == 0 { low[1] } else { high[1] },
            if i & 4 == 0 { low[2] } else { high[2] },
        ]
    };
    carrier.mesh = superspec_model::instances::LocalMesh {
        vertex_attributes: Default::default(),
        positions: (0..8).map(corner).collect(),
        normals: vec![[0., 0., 1.]; 8],
        uvs: vec![[0., 0.]; 8],
        colors: vec![[1.; 3]; 8],
        indices: vec![
            0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4,
            6, 1, 3, 5, 3, 7, 5,
        ],
        tangents: vec![],
    };
    carrier.batch.vertex_scalars.clear();
    carrier.batch.vertex_vectors.clear();
    carrier.batch.id = "lane-groundcover/shadow".into();
    carrier.batch.object_id = "lane-groundcover".into();
    let foliage = carrier.batch.foliage.as_mut().unwrap();
    foliage.patch = "lane-groundcover".into();
    // Millimeters are plenty, and keep the document small.
    let mm = |v: f64| (v * 1000.).round() / 1000.;
    foliage.mass = Some(FoliageMass {
        sites: sites.into_iter().map(|s| s.map(mm)).collect(),
        twigs: twigs
            .into_iter()
            .map(|twig| twig.into_iter().map(|p| p.map(mm)).collect())
            .collect(),
        ..look
            .mass
            .clone()
            .ok_or("Groundcover needs an authored combined canopy.")?
    });
    Ok(carrier)
}

fn plant(
    source: &tree::TreeDefinition,
    look: &tree::EditableCanopy,
    station: usize,
    cancelled: &dyn Fn() -> bool,
    cache: &Mutex<Cache>,
) -> Result<Arc<[FoliageBatch]>, String> {
    let definition = source.at_station(station).map_err(|e| e.to_string())?;
    crate::treespec::check_cancelled(&definition.source, cancelled).map_err(|e| e.to_string())?;
    // All generation and painterly look inputs are intrinsic. Source locations, row names,
    // translations, rotations and placement scale are applied to a copy when the plant is bound.
    let key = crate::runtime::dependencies::producer_key(
        "kowloon-painted-plant-v2",
        &serde_json::to_vec(&definition).map_err(|e| e.to_string())?,
    );
    if let Some(levels) = Cache::access(cache)?.plant(&key)? {
        return Ok(levels);
    }
    let tree = tree::generate(&definition, cancelled).map_err(|e| e.to_string())?;
    let levels: Arc<[FoliageBatch]> = editable_levels(&definition, &tree, look)?.into();
    let bytes = levels.iter().map(plant_bytes).sum();
    Cache::access(cache)?.retain_plant(key, levels.clone(), bytes)?;
    Ok(levels)
}

/// Retained local bark and shadow levels have a single placement, named vertex attributes
/// and, on the carrier, the canopy sites and twigs. Charge buffer capacities, including the
/// per-twig vectors, plus the batch, strings, map nodes and the single transform.
fn plant_bytes(level: &FoliageBatch) -> usize {
    let mesh = &level.mesh;
    let batch = &level.batch;
    let mass = batch.foliage.as_ref().and_then(|f| f.mass.as_ref());
    8192 + 24 * (mesh.positions.capacity() + mesh.normals.capacity() + mesh.colors.capacity())
        + 16 * mesh.uvs.capacity()
        + 4 * mesh.indices.capacity()
        + batch
            .vertex_scalars
            .values()
            .map(|v| v.capacity() * 4)
            .sum::<usize>()
        + batch
            .vertex_vectors
            .values()
            .map(|v| v.capacity() * 12)
            .sum::<usize>()
        + mass.map_or(0, |m| {
            m.sites.capacity() * 32
                + m.twigs.capacity() * size_of::<Vec<[f64; 3]>>()
                + m.twigs.iter().map(|t| t.capacity() * 24).sum::<usize>()
        })
}

pub(super) fn append(
    items: &mut ItemOutput<'_>,
    node: &Node,
    cancelled: &dyn Fn() -> bool,
    cache: &Mutex<Cache>,
) -> Result<(), Diagnostic> {
    let source = match node.kind.as_str() {
        "avenue" => GROUNDCOVER,
        "shrub" => SHRUB,
        _ => STREET,
    };
    let definition = shipped_plant(source).map_err(|error| node.fail("AML_CITY", error))?;
    let look = definition
        .editable_canopy
        .as_ref()
        .ok_or_else(|| node.fail("AML_CITY", format!("{source} needs an editable canopy.")))?;
    let origin = node.vector("position", [0.; 3]);
    let step = node.vector("step", [0.; 3]);
    let count = node.number("count", 1.) as usize;
    let angle = node.number("heading", 0.).to_radians();
    for index in 0..count {
        let at = std::array::from_fn(|k| origin[k] + index as f64 * step[k]);
        let owner = superspec_profiles::city::placement_id(&node.id, count, index + 1);
        let levels = if node.kind == "avenue" {
            let (sin, cos) = angle.sin_cos();
            let point = |s: f64, t: f64| [at[0] + cos * s + sin * t, at[1] + sin * s - cos * t];
            let height = |x: f64, y: f64| {
                at[2] + 0.35 - 0.14
                    + 0.052
                    + 0.03
                        * ((1.3 * x + 0.4).sin() * (0.8 * y).cos()
                            + 0.5 * (0.5 * x - 0.9 * y).sin())
            };
            groundcover(
                &definition,
                look,
                node.number("length", 32.),
                node.number("width", 8.2),
                &point,
                cancelled,
                &height,
            )
            .map(|b| Arc::from([b]))
        } else {
            plant(&definition, look, index, cancelled, cache)
        }
        .map_err(|e| node.fail("AML_CITY", e))?;
        for level in levels.iter() {
            let mut batch = level.batch.clone();
            batch.id = format!("{owner}/{}", batch.id);
            batch.object_id = owner.clone();
            batch.source = node.source.clone();
            batch.foliage.as_mut().unwrap().patch = owner.clone();
            if node.kind != "avenue" {
                for p in &mut batch.placements {
                    p.translation = at;
                    p.rotation = [0., 0., (angle / 2.).sin(), (angle / 2.).cos()];
                    for axis in &mut p.scale {
                        *axis *= node.number("scale", 1.);
                    }
                }
            }
            items
                .add_batch(&batch, &level.mesh)
                .map_err(|e| node.fail("AML_CITY", e))?;
        }
    }
    items
        .project_foliage()
        .map_err(|e| node.fail("AML_CITY", e))?;
    Ok(())
}
