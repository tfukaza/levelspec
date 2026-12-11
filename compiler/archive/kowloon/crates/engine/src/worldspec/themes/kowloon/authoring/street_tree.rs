//! The painted tree renditions used by Kowloon's ordinary glTF delivery.

use super::super::planting::{STREET, shipped_plant};
use crate::treespec::looks::{
    canopy::{
        stamp,
        static_sprigs::{Sprigs, fitted_hull},
    },
    ink, prepared,
};
use serde::Deserialize;
use serde_json::{Value, json};
use superspec_codec::image::Image;
use superspec_geometry::math::V3;
use superspec_model::{Scene, batches::Batch, instances::LocalMesh};
use superspec_types::batch::{
    FoliageFamily,
    attribute::{self, Domain},
};

const BARK: usize = 0;
const LEAVES: usize = 1;
const HULL: usize = 2;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ArchiveDelivery {
    low: [f64; 3],
    very_low: [f64; 2],
    unreached: [f64; 3],
}

fn archive_ink(color: &str) -> V3 {
    ink(u32::from_str_radix(&color[1..], 16).expect("TreeSpec admits sRGB colors"))
}

pub struct Rendition {
    pub node: String,
    pub mesh: String,
    pub draws: [usize; 2],
    pub extras: Value,
}

pub struct StreetTree {
    pub draws: Vec<(LocalMesh, usize)>,
    pub renditions: Vec<Rendition>,
    pub materials: [Value; 3],
    pub coverage: Image,
}

fn triplets(values: &[f32]) -> Vec<V3> {
    values
        .chunks_exact(3)
        .map(|v| std::array::from_fn(|i| f64::from(v[i])))
        .collect()
}

fn plain(scene: &Scene, batch: &Batch) -> LocalMesh {
    let view = scene.batches.view(batch);
    LocalMesh {
        vertex_attributes: Default::default(),
        positions: triplets(view.positions),
        normals: triplets(view.normals),
        indices: view.indices.to_vec(),
        uvs: Vec::new(),
        colors: Vec::new(),
        tangents: Vec::new(),
    }
}

fn compact_wood(source: &LocalMesh, target: &mut LocalMesh, levels: Option<(&[f32], f32)>) {
    let mut remap = vec![u32::MAX; source.positions.len()];
    for triangle in source.indices.chunks_exact(3) {
        if levels.is_some_and(|(levels, keep)| triangle.iter().any(|&v| levels[v as usize] > keep))
        {
            continue;
        }
        for &v in triangle {
            let v = v as usize;
            if remap[v] == u32::MAX {
                remap[v] = target.positions.len() as u32;
                target.positions.push(source.positions[v]);
                target.normals.push(source.normals[v]);
            }
            target.indices.push(remap[v]);
        }
    }
}

fn push_draw(draws: &mut Vec<(LocalMesh, usize)>, geometry: LocalMesh, material: usize) -> usize {
    let index = draws.len();
    draws.push((geometry, material));
    index
}

fn bough_levels<'a>(scene: &'a Scene, batch: &'a Batch) -> Option<&'a [f32]> {
    scene
        .batches
        .attributes_in(batch, Domain::Vertex)
        .find(|(a, _)| a.name == attribute::LEVEL && a.components == 1)
        .map(|(_, values)| values)
}

pub fn prepare(
    scene: &mut Scene,
    name: &str,
    cancelled: &dyn Fn() -> bool,
) -> Result<StreetTree, String> {
    let definition = shipped_plant(STREET)?;
    let appearance = definition
        .appearance
        .as_ref()
        .ok_or("Stoa needs authored street tree materials.")?;
    let full_count = appearance
        .sprig_card_limit
        .ok_or("Stoa needs a near sprig count.")?;
    let palette = appearance
        .sprig_palette
        .as_ref()
        .ok_or("Stoa needs a sprig palette.")?;
    let hull_material = appearance
        .hull
        .as_ref()
        .ok_or("Stoa needs an authored hull material.")?;
    let delivery: ArchiveDelivery = serde_json::from_value(
        definition
            .meta
            .as_ref()
            .and_then(|meta| meta.get("archiveDelivery"))
            .cloned()
            .unwrap_or_default(),
    )
    .map_err(|error| format!("{STREET}/meta/archiveDelivery: {error}"))?;
    let rendition = |name: &str| {
        appearance.sprig_renditions.get(name).ok_or_else(|| {
            format!("{STREET}/appearance/sprigRenditions/{name}: Missing Stoa rendition.")
        })
    };
    let [low, shell, rim] = [
        rendition("thinned")?,
        rendition("shell")?,
        rendition("rim")?,
    ];
    prepared::append_prototypes(scene, cancelled)?;
    let batches = &scene.manifest.batches;
    let family = |batch: &Batch, family, level| {
        batch
            .foliage
            .as_ref()
            .is_some_and(|f| f.family == family && f.level == level)
    };
    let mut leaf_batches = batches
        .iter()
        .filter(|b| family(b, FoliageFamily::Leaves, 0));
    let leaves = leaf_batches
        .next()
        .ok_or("Street tree delivery needs an authored illustrated leaf crown.")?;
    if leaf_batches.next().is_some() {
        return Err("Street tree delivery needs one tree prototype per source.".into());
    }
    let bark = batches
        .iter()
        .find(|b| family(b, FoliageFamily::Bark, 1) && b.object_id == leaves.object_id)
        .ok_or("Street tree delivery needs authored bark.")?;
    let owned = |b: &&Batch| b.object_id == bark.object_id;
    let distant = batches.iter().filter(owned).find(|b| {
        family(b, FoliageFamily::Bark, 2) && b.foliage.as_ref().is_some_and(|f| f.distance > 0.)
    });
    let hull = batches.iter().filter(owned).find(|b| {
        b.foliage
            .as_ref()
            .is_some_and(|f| f.family == FoliageFamily::Shadow && f.mass.is_some())
            && b.index_count > 0
    });
    let coverage = stamp::raster(cancelled)?;
    let sprigs = Sprigs::new(
        scene,
        leaves,
        full_count,
        palette.each_ref().map(|color| archive_ink(color)),
        cancelled,
    )?;
    let full = sprigs.mesh(full_count, None, cancelled)?;
    let near_bark = plain(scene, bark);
    let bark_tint = archive_ink(&appearance.bark.color);
    let leaf_material = &appearance.leaves;
    let materials = [
        json!({"name":"Kowloon street bark", "pbrMetallicRoughness": {"baseColorFactor":[bark_tint[0],bark_tint[1],bark_tint[2],1.],"metallicFactor":appearance.bark.metalness,"roughnessFactor":appearance.bark.roughness}}),
        json!({"name":"Kowloon illustrated canopy", "doubleSided":leaf_material.double_sided,"alphaMode":leaf_material.alpha_mode,"alphaCutoff":leaf_material.alpha_cutoff,
            "extras":{"foliageClusterNormals":leaf_material.foliage_cluster_normals,"foliagePaintCoverage":leaf_material.foliage_paint_coverage},
            "pbrMetallicRoughness":{"baseColorTexture":{"index":0},"metallicFactor":leaf_material.metalness,"roughnessFactor":leaf_material.roughness}}),
        json!({"name":"Kowloon canopy mass", "pbrMetallicRoughness":{"metallicFactor":hull_material.metalness,"roughnessFactor":hull_material.roughness}}),
    ];
    let mut draws = Vec::with_capacity(9);
    let bark_draw = push_draw(&mut draws, near_bark, BARK);
    let crown_draw = push_draw(&mut draws, full, LEAVES);
    let near = Rendition {
        node: name.into(),
        mesh: name.into(),
        draws: [bark_draw, crown_draw],
        extras: Value::Null,
    };
    let mut renditions = vec![near];
    if let Some(distant) = distant {
        let distant_bark = plain(scene, distant);
        let mut branches = LocalMesh {
            vertex_attributes: Default::default(),
            positions: Vec::new(),
            normals: Vec::new(),
            indices: Vec::new(),
            uvs: Vec::new(),
            colors: Vec::new(),
            tangents: Vec::new(),
        };
        compact_wood(
            &draws[bark_draw].0,
            &mut branches,
            bough_levels(scene, bark).map(|v| (v, 1.)),
        );
        let massed = hull.is_some();
        let distance = distant.foliage.as_ref().unwrap().distance;
        let [drop_low, drop_shell, drop_rim] = delivery.unreached;
        renditions[0].extras = if massed {
            json!({"worldSpecMinGraphics":"medium","worldSpecLod":{"version":1,"distances":[0.,distance,drop_low,drop_shell,drop_rim],"presetDistances":{"low":delivery.low,"very-low":delivery.very_low}}})
        } else {
            json!({"worldSpecMinGraphics":"medium","worldSpecLod":{"version":1,"distances":[0.,distance,drop_low],"presetDistances":{"low":[0],"very-low":[0]}}})
        };
        let distant_draw = push_draw(&mut draws, distant_bark, BARK);
        renditions.push(Rendition {
            node: format!("{name}/lod/2"),
            mesh: format!("{name}/far"),
            draws: [distant_draw, crown_draw],
            extras: json!({"worldSpecMinGraphics":"medium"}),
        });
        let branches_draw = push_draw(&mut draws, branches, BARK);
        let low_crown = push_draw(
            &mut draws,
            sprigs.mesh(low.sprigs, low.scale, cancelled)?,
            LEAVES,
        );
        renditions.push(Rendition {
            node: format!("{name}/lod/low"),
            mesh: format!("{name}/low"),
            draws: [branches_draw, low_crown],
            extras: if massed {
                json!({"worldSpecMinGraphics":"low"})
            } else {
                Value::Null
            },
        });
        if let Some(hull) = hull {
            let shell_fit = shell.hull.ok_or("Stoa shell rendition needs a hull fit.")?;
            let rim_fit = rim.hull.ok_or("Stoa rim rendition needs a hull fit.")?;
            let carrier = plain(scene, hull);
            let mut shell_body = fitted_hull(&carrier, &draws[crown_draw].0, shell_fit)?;
            let mut rim_body = if shell_fit == rim_fit {
                shell_body.clone()
            } else {
                fitted_hull(&carrier, &draws[crown_draw].0, rim_fit)?
            };
            let distant_bark = &draws[distant_draw].0;
            compact_wood(distant_bark, &mut shell_body, None);
            compact_wood(
                distant_bark,
                &mut rim_body,
                bough_levels(scene, distant).map(|v| (v, 0.)),
            );
            shell_body
                .colors
                .resize(shell_body.positions.len(), bark_tint);
            rim_body.colors.resize(rim_body.positions.len(), bark_tint);
            for (label, body, foliage) in [
                (
                    "very-low",
                    shell_body,
                    sprigs.mesh(shell.sprigs, shell.scale, cancelled)?,
                ),
                (
                    "distant",
                    rim_body,
                    sprigs.mesh(rim.sprigs, rim.scale, cancelled)?,
                ),
            ] {
                let body_draw = push_draw(&mut draws, body, HULL);
                let foliage_draw = push_draw(&mut draws, foliage, LEAVES);
                renditions.push(Rendition {
                    node: format!("{name}/lod/{label}"),
                    mesh: format!("{name}/{label}"),
                    draws: [body_draw, foliage_draw],
                    extras: Value::Null,
                });
            }
        }
    }
    Ok(StreetTree {
        draws,
        renditions,
        materials,
        coverage,
    })
}
