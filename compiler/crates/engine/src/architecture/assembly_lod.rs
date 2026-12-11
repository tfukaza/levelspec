//! Lower separately authored visual replacements without changing physical ownership.
use crate::resolve::Resolution;
use std::collections::{BTreeSet, HashSet};
use superspec_model::Scene;
use superspec_types::{
    architecture::Node,
    diagnostic::Diagnostic,
    lod::{AssemblyLodGroup, AssemblyLodLevel},
};

pub(super) struct AssemblyLods {
    declarations: Vec<Declaration>,
    replacement_sources: BTreeSet<String>,
    terminal_replacements: BTreeSet<String>,
}

struct Declaration {
    source: Node,
    covered: BTreeSet<String>,
    replacements: Vec<BTreeSet<String>>,
}

fn fail(source: &Node, message: impl Into<String>) -> Diagnostic {
    source.fail("AML_ASSEMBLY_LOD", message)
}

impl AssemblyLods {
    pub(super) fn resolve(resolution: &Resolution) -> Result<Self, Diagnostic> {
        let nodes = &resolution.nodes;
        let mut declarations = Vec::new();
        let mut claimed = BTreeSet::new();
        let mut replacement_sources = BTreeSet::new();
        let mut terminal_replacements = BTreeSet::new();
        for source in resolution
            .document
            .metadata
            .iter()
            .filter(|n| n.kind == "assembly-lod")
        {
            let id = |name: &str| {
                resolution
                    .ids
                    .get(name)
                    .copied()
                    .ok_or_else(|| fail(source, format!("Unknown assembly LOD source {name}.")))
            };
            let host = id(source.text("host").expect("parsed assembly LOD host"))?;
            if !matches!(nodes[host].source.kind.as_str(), "assembly" | "group") {
                return Err(fail(
                    source,
                    "An assembly LOD host must be an assembly, group or generated building.",
                ));
            }
            let child = |name: &str| {
                let index = id(name)?;
                if !std::iter::successors(nodes[index].parent, |p| nodes[*p].parent)
                    .any(|parent| parent == host)
                {
                    return Err(fail(
                        source,
                        format!("{name} is outside the LOD host {}.", nodes[host].id),
                    ));
                }
                Ok(index)
            };
            let mut covered = BTreeSet::new();
            for name in source.text("covers").unwrap().split_whitespace() {
                let mut pending = vec![child(name)?];
                while let Some(index) = pending.pop() {
                    if !covered.insert(nodes[index].id.clone()) {
                        return Err(fail(
                            source,
                            format!("Duplicate covered source {}.", nodes[index].id),
                        ));
                    }
                    pending.extend(&nodes[index].children);
                }
            }
            let mut replacements = Vec::new();
            for level in &source.children {
                let mut parts = BTreeSet::new();
                for name in level.text("parts").unwrap_or_default().split_whitespace() {
                    let node = &nodes[child(name)?];
                    if !matches!(node.source.kind.as_str(), "visual-item" | "visual-mesh")
                        || node.source.boolean("collidable", false)
                        || node.source.boolean("dynamic", false)
                    {
                        return Err(fail(
                            level,
                            format!(
                                "{name} must be a static visual item or mesh without collision."
                            ),
                        ));
                    }
                    if covered.contains(name) || !claimed.insert(name.to_owned()) {
                        return Err(fail(
                            level,
                            format!("{name} already belongs to an assembly LOD."),
                        ));
                    }
                    parts.insert(name.to_owned());
                    replacement_sources.insert(name.to_owned());
                    if source.boolean("building-terminal-lod", false) {
                        terminal_replacements.insert(name.to_owned());
                    }
                }
                replacements.push(parts);
            }
            for name in &covered {
                if !claimed.insert(name.clone()) {
                    return Err(fail(
                        source,
                        format!("{name} already belongs to an assembly LOD."),
                    ));
                }
            }
            declarations.push(Declaration {
                source: source.clone(),
                covered,
                replacements,
            });
        }
        Ok(Self {
            declarations,
            replacement_sources,
            terminal_replacements,
        })
    }

    pub(super) fn is_replacement(&self, source_id: &str) -> bool {
        self.replacement_sources.contains(source_id)
    }

    pub(super) fn world_space_owners(&self) -> BTreeSet<String> {
        self.declarations
            .iter()
            .flat_map(|entry| &entry.covered)
            .chain(&self.replacement_sources)
            .cloned()
            .collect()
    }

    pub(super) fn is_terminal_replacement(&self, source_id: &str) -> bool {
        self.terminal_replacements.contains(source_id)
    }

    pub(super) fn install(&self, scene: &mut Scene) -> Result<(), Diagnostic> {
        if self.declarations.is_empty() {
            return Ok(());
        }
        let (alternate_meshes, alternate_batches) =
            superspec_model::lod::alternate_ids(&scene.manifest.geometry_lods);
        let member_meshes: HashSet<_> = scene
            .manifest
            .geometry_lods
            .iter()
            .flat_map(|group| {
                group
                    .levels
                    .iter()
                    .flat_map(|level| level.meshes.iter().map(String::as_str))
            })
            .collect();
        let member_batches: HashSet<_> = scene
            .manifest
            .geometry_lods
            .iter()
            .flat_map(|group| {
                group
                    .levels
                    .iter()
                    .flat_map(|level| level.batch_ids().map(String::as_str))
            })
            .collect();
        let mesh_sources = scene
            .manifest
            .meshes
            .iter()
            .filter(|m| m.visible)
            .map(|mesh| (mesh.id.as_str(), mesh.object_id.as_str()));
        let batch_sources = scene
            .manifest
            .batches
            .iter()
            .filter(|b| b.visible)
            .map(|batch| (batch, scene.manifest.batch_owners(batch)));
        let colliders = scene
            .manifest
            .colliders
            .iter()
            .map(String::as_str)
            .collect::<HashSet<_>>();
        let mut compiled_groups = Vec::new();
        let mut derived = Vec::new();
        let mut warnings = Vec::new();
        let member_index = std::cell::OnceCell::new();
        let canonical_owners = mesh_sources
            .clone()
            .filter(|(mesh, _)| !alternate_meshes.contains(mesh))
            .map(|(_, owner)| owner)
            .collect::<HashSet<_>>();
        for Declaration {
            source,
            covered,
            replacements,
        } in &self.declarations
        {
            let mut covered_sources: BTreeSet<_> = covered
                .iter()
                .filter(|id| canonical_owners.contains(id.as_str()))
                .cloned()
                .collect();
            for (batch, owners) in batch_sources
                .clone()
                .filter(|(b, _)| !alternate_batches.contains(b.id.as_str()))
            {
                if let Some(owners) = owners {
                    let selected = owners
                        .iter()
                        .filter(|owner| covered.contains(*owner))
                        .count();
                    if selected != 0
                        && selected != owners.len()
                        && replacements.iter().any(|parts| !parts.is_empty())
                    {
                        return Err(fail(
                            source,
                            format!("Batch {} mixes covered and independent sources.", batch.id),
                        ));
                    }
                    if selected > 0 {
                        covered_sources.extend(
                            owners
                                .iter()
                                .filter(|owner| covered.contains(*owner))
                                .cloned(),
                        );
                    }
                } else if covered.contains(&batch.object_id) {
                    covered_sources.insert(batch.object_id.clone());
                }
            }
            if covered_sources.is_empty() {
                return Err(fail(
                    source,
                    "An assembly LOD needs at least one visible covered source.",
                ));
            }
            let mut levels = Vec::new();
            if source
                .children
                .iter()
                .any(|l| l.optional_number("member-level").is_some())
                && let Some(reason) = member_index
                    .get_or_init(|| member_draws::Index::new(scene))
                    .ineligible(scene, &covered_sources)
            {
                let mut warning = fail(
                    source,
                    format!("{} kept independent member LODs: {reason}.", source.id),
                );
                if replacements.iter().any(|parts| !parts.is_empty()) {
                    return Err(warning);
                }
                warning.severity = "warning";
                warnings.push(warning);
                continue;
            }
            for (level, parts) in source.children.iter().zip(replacements) {
                if level.optional_number("member-level").is_some() {
                    derived.push((compiled_groups.len(), levels.len(), level));
                    levels.push(AssemblyLodLevel {
                        member_level: level.optional_number("member-level").map(|n| n as u8),
                        distance: level.optional_number("distance"),
                        screen_coverage: level.optional_number("screen-coverage"),
                        meshes: Vec::new(),
                        batches: Vec::new(),
                    });
                    continue;
                }
                let meshes = mesh_sources
                    .clone()
                    .filter(|(_, owner)| parts.contains(*owner))
                    .map(|(mesh, _)| mesh.to_owned())
                    .collect::<Vec<_>>();
                let batches = batch_sources
                    .clone()
                    .filter(|(batch, owners)| {
                        owners.map_or_else(
                            || parts.contains(&batch.object_id),
                            |owners| {
                                !owners.is_empty()
                                    && owners.iter().all(|owner| parts.contains(owner))
                            },
                        )
                    })
                    .map(|(batch, _)| batch.id.clone())
                    .collect::<Vec<_>>();
                for part in parts {
                    if !mesh_sources.clone().any(|(_, owner)| owner == part)
                        && !batch_sources.clone().any(|(batch, owners)| {
                            owners.map_or_else(
                                || &batch.object_id == part,
                                |owners| owners.contains(part),
                            )
                        })
                    {
                        return Err(fail(
                            level,
                            format!("Replacement source {part} has no visible geometry."),
                        ));
                    }
                }
                if meshes.iter().any(|id| colliders.contains(id.as_str())) {
                    return Err(fail(level, "An assembly replacement cannot own collision."));
                }
                if meshes.iter().any(|id| member_meshes.contains(id.as_str()))
                    || batches
                        .iter()
                        .any(|id| member_batches.contains(id.as_str()))
                {
                    return Err(fail(
                        level,
                        "An assembly replacement must resolve to a single visual rendition.",
                    ));
                }
                if meshes.is_empty() && batches.is_empty() {
                    return Err(fail(
                        level,
                        "No complete visible draw is available for this assembly replacement.",
                    ));
                }
                levels.push(AssemblyLodLevel {
                    member_level: None,
                    distance: level.optional_number("distance"),
                    screen_coverage: level.optional_number("screen-coverage"),
                    meshes,
                    batches,
                });
            }
            compiled_groups.push(AssemblyLodGroup {
                id: source.id.clone(),
                covered_source_ids: covered_sources.into_iter().collect(),
                camera_only: source.boolean("building-terminal-lod", false),
                levels,
            });
        }
        let mut prepared = Vec::new();
        for (group_index, level_index, level) in derived {
            let group = &compiled_groups[group_index];
            let prefix = format!("{}/$member-lod/{}", group.id, level_index + 1);
            let draws = member_index
                .get()
                .unwrap()
                .prepare(
                    scene,
                    &group.covered_source_ids,
                    level.number("member-level", 0.) as usize,
                    &prefix,
                )
                .map_err(|message| fail(level, message))?;
            prepared.push((group_index, level_index, level, draws));
        }
        drop(member_index);
        let mut useful: Vec<_> = compiled_groups
            .iter()
            .map(|g| g.levels.iter().any(|l| l.member_level.is_none()))
            .collect();
        for (group, _, _, draws) in &prepared {
            useful[*group] |= draws.iter().any(member_draws::Draw::combines_members);
        }
        for (group_index, level_index, level, draws) in prepared {
            if !useful[group_index] {
                if level_index == 0 {
                    let mut warning = fail(
                        level,
                        format!(
                            "{} kept independent LODs because none of its member draws can combine.",
                            compiled_groups[group_index].id
                        ),
                    );
                    warning.severity = "warning";
                    warnings.push(warning);
                }
                continue;
            }
            compiled_groups[group_index].levels[level_index].meshes =
                member_draws::append(scene, draws).map_err(|message| fail(level, message))?;
        }
        scene.manifest.assembly_lods = compiled_groups
            .into_iter()
            .zip(useful)
            .filter_map(|(g, useful)| useful.then_some(g))
            .collect();
        scene.manifest.diagnostics.extend(warnings);
        Ok(())
    }
}

mod member_draws;

#[cfg(test)]
mod tests {
    use crate::{compile_collision_with_assets, compile_with_assets};

    const SOURCE: &str = r#"<architecture version="1" id="street">
      <assembly id="storefront">
        <box id="structural-jamb" position="0 0 0" width="0.3" depth="0.3" height="2.5"/>
        <group id="fittings">
          <visual-item id="close" src="close.geometry.json"/>
        </group>
        <visual-item id="distant" src="close.geometry.json" parameters='{"width":0.5}'/>
      </assembly>
      <assembly-lod id="storefront-detail" host="storefront" covers="fittings">
        <lod screen-coverage="0.09" parts="distant"/>
      </assembly-lod>
    </architecture>"#;

    fn assets(asset: &str) -> Result<Vec<u8>, String> {
        match asset {
            "close.geometry.json" => Ok(br#"{
                "format":"studiospec-geometry","version":1,"id":"close",
                "parameters":{"width":{"type":"number","default":0.2,"min":0.1,"max":1}},
                "parts":[{"id":"body","generator":{"kind":"box","size":["width",0.22,2]}}],
                "lods":[{"distance":15,"parameters":{"width":0.12}}]
            }"#
            .to_vec()),
            _ => Err(format!("Unexpected asset {asset}.")),
        }
    }

    #[test]
    fn scoped_assembly_replacement_leaves_collision_and_independent_sources_intact() {
        let scene = compile_with_assets(SOURCE, 1, &assets).unwrap();
        let physical = compile_collision_with_assets(SOURCE, 1, &assets).unwrap();
        assert_eq!(scene.manifest.colliders, physical.manifest.colliders);
        assert!(
            scene
                .manifest
                .colliders
                .iter()
                .any(|id| id.contains("structural-jamb"))
        );
        let [group] = scene.manifest.assembly_lods.as_slice() else {
            panic!("one assembly");
        };
        assert_eq!(group.id, "storefront-detail");
        assert_eq!(group.covered_source_ids, ["close"]);
        let [far] = group.levels.as_slice() else {
            panic!("one replacement");
        };
        assert_eq!(far.distance, None);
        assert_eq!(far.screen_coverage, Some(0.09));
        assert!(!far.meshes.is_empty());
        let [near_lod] = scene.manifest.geometry_lods.as_slice() else {
            panic!("only the close placement should retain a secondary chain");
        };
        assert_eq!(near_lod.levels[1].distance, 15.);
        assert!(
            near_lod
                .levels
                .iter()
                .flat_map(|level| &level.meshes)
                .all(|id| {
                    scene
                        .manifest
                        .meshes
                        .iter()
                        .any(|mesh| mesh.id == *id && mesh.object_id == "close")
                })
        );
        assert!(far.meshes.iter().all(|id| {
            scene
                .manifest
                .meshes
                .iter()
                .any(|mesh| mesh.id == *id && mesh.object_id == "distant")
                && !scene.manifest.colliders.contains(id)
        }));
        assert!(physical.manifest.assembly_lods.is_empty());
        superspec_model::lod::check(&scene).unwrap();
    }

    #[test]
    fn member_levels_batch_rotated_placements_and_keep_their_triangle_streams() {
        let source = r#"<architecture version="1" id="room">
          <assembly id="table-set">
            <visual-item id="left" baked-lighting="probes" src="close.geometry.json" position="1 2 1"/>
            <visual-item id="right" baked-lighting="probes" src="close.geometry.json" position="3 2 1" rotation="0 0 90"/>
            <box id="table" width="1" depth="2" height=".8"/>
          </assembly>
          <assembly-lod id="set-details" host="table-set" covers="left right table">
            <lod distance="18" member-level="8"/>
          </assembly-lod>
        </architecture>"#;
        let scene = crate::Session::default()
            .compile_placed(&[], source, 1, true, &assets)
            .unwrap();
        superspec_model::lod::check(&scene).unwrap();
        let group = &scene.manifest.assembly_lods[0];
        assert_eq!(group.covered_source_ids, ["left", "right", "table"]);
        let draws = &group.levels[0].meshes;
        let members: Vec<_> = scene
            .manifest
            .meshes
            .iter()
            .filter(|m| {
                m.visible
                    && (m.object_id == "table"
                        || scene
                            .manifest
                            .geometry_lods
                            .iter()
                            .any(|g| g.levels.last().unwrap().meshes.contains(&m.id)))
            })
            .collect();
        let far: Vec<_> = scene
            .manifest
            .meshes
            .iter()
            .filter(|m| draws.contains(&m.id))
            .collect();
        assert!(
            far.len() < members.len(),
            "retained {} draws for {} inputs",
            far.len(),
            members.len()
        );
        assert!(
            far.iter()
                .all(|m| !group.covered_source_ids.contains(&m.object_id)
                    && !scene.manifest.colliders.contains(&m.id))
        );
        let triangles = |list: &[&superspec_model::Mesh]| {
            let mut triangles = Vec::new();
            for m in list {
                for tri in
                    scene.indices[m.index_start..m.index_start + m.index_count].chunks_exact(3)
                {
                    let mut words = Vec::new();
                    for &index in tri {
                        let v = m.vertex_start + index as usize;
                        words.extend(
                            scene.positions[v * 3..v * 3 + 3]
                                .iter()
                                .chain(&scene.normals[v * 3..v * 3 + 3])
                                .chain(&scene.colors[v * 3..v * 3 + 3])
                                .chain(&scene.uvs[v * 2..v * 2 + 2])
                                .map(|f| f.to_bits()),
                        );
                    }
                    triangles.push((m.material.clone(), words));
                }
            }
            triangles.sort();
            triangles
        };
        assert_eq!(triangles(&members), triangles(&far));
        let bad = source.replace("member-level=\"8\"", "member-level=\"1.5\"");
        assert_eq!(
            compile_with_assets(&bad, 1, &assets).unwrap_err().code,
            "AML_ASSEMBLY_LOD"
        );
        let mixed = source.replace("member-level=\"8\"", "member-level=\"1\" parts=\"left\"");
        assert_eq!(
            compile_with_assets(&mixed, 1, &assets).unwrap_err().code,
            "AML_ASSEMBLY_LOD"
        );
        let moving = source.replace(
            "id=\"left\" baked-lighting",
            "id=\"left\" dynamic=\"true\" baked-lighting",
        );
        let scene = crate::Session::default()
            .compile_placed(&[], &moving, 1, true, &assets)
            .unwrap();
        assert!(scene.manifest.assembly_lods.is_empty());
        assert!(
            scene
                .manifest
                .diagnostics
                .iter()
                .any(|d| d.code == "AML_ASSEMBLY_LOD" && d.severity == "warning")
        );
    }

    #[test]
    fn a_single_unchanged_draw_keeps_its_original_storage_and_owner() {
        let source = r##"<architecture version="1" id="room"><material id="glass" color="#ffffff" opacity="0.5"/><assembly id="a">
            <box id="only" width="1" depth="1" height="1" material="glass"/>
          </assembly><assembly-lod id="detail" host="a" covers="only">
            <lod distance="12" member-level="1"/>
          </assembly-lod></architecture>"##;
        let scene = crate::Session::default()
            .compile_placed(&[], source, 1, true, &assets)
            .unwrap();
        assert!(scene.manifest.assembly_lods.is_empty());
        assert!(
            scene
                .manifest
                .meshes
                .iter()
                .all(|m| !m.id.contains("$member-lod"))
        );
        assert!(
            scene
                .manifest
                .diagnostics
                .iter()
                .any(|d| d.message.contains("none of its member draws can combine"))
        );
    }

    #[test]
    fn an_assembly_replacement_cannot_request_collision() {
        let source = SOURCE.replace(
            "<visual-item id=\"distant\" src=\"close.geometry.json\" parameters='{\"width\":0.5}'/>",
            "<box id=\"distant\" width=\"0.5\" depth=\"0.22\" height=\"2\"/>",
        );
        let error = compile_with_assets(&source, 1, &assets).unwrap_err();
        assert_eq!(error.code, "AML_ASSEMBLY_LOD");
        assert!(error.message.contains("without collision"));
    }

    #[test]
    fn an_assembly_cannot_claim_geometry_outside_its_host() {
        let source = SOURCE.replace("covers=\"fittings\"", "covers=\"street-clutter\"")
            .replace("<assembly id=\"storefront\">",
                "<box id=\"street-clutter\" width=\"1\" depth=\"1\" height=\"1\"/><assembly id=\"storefront\">");
        let error = compile_collision_with_assets(&source, 1, &assets).unwrap_err();
        assert_eq!(error.code, "AML_ASSEMBLY_LOD");
        assert!(error.message.contains("outside"));
    }
}
