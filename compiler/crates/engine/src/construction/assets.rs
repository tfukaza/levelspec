//! Select and compose Construction assets before the shared physical compiler runs.
use super::procedural::{generated, text, vector};
use crate::resolve::{MAX_EXPANDED_ELEMENTS, Resolution};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
use superspec_aml::architecture::{Document, Node, Value};
use superspec_geometry::{Profile, triangulate};
use superspec_types::asset::Reader as AssetReader;
use superspec_types::{
    asset::{ImportBase, resolve},
    diagnostic::Diagnostic,
};

const ROOT: &str = "@standard/architecture.prefab.json";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Asset {
    input: String,
    generator: String,
    #[serde(default)]
    sub_assets: BTreeMap<String, String>,
    /// Shared finish colors for this floor kit, keyed by the generator's surface roles.
    #[serde(default)]
    finishes: BTreeMap<String, String>,
    #[serde(default)]
    placements: BTreeMap<String, String>,
}

struct Dispatch<'a> {
    supplied: &'a AssetReader<'a>,
    assets: BTreeMap<String, Arc<Asset>>,
    claimed: BTreeSet<String>,
    registered_finishes: BTreeSet<String>,
    profiles: BTreeMap<String, Profile>,
    declarations: BTreeMap<String, Node>,
    metadata: Vec<Node>,
    remaining: usize,
}

fn asset_key(node: &Node, owner: &str, reference: &str) -> Result<String, Diagnostic> {
    resolve(owner, reference, ImportBase::Owner)
        .filter(|key| key.ends_with(".prefab.json"))
        .ok_or_else(|| {
            node.fail(
                "AML_CONSTRUCTION",
                format!("Invalid Construction reference {reference}."),
            )
        })
}

pub(super) fn expand(
    document: &mut Document,
    supplied: &AssetReader<'_>,
) -> Result<(), Diagnostic> {
    let mut pending: Vec<_> = document.elements.iter().collect();
    let mut active = document.root.text("construction-profile").is_some();
    let mut requested_profiles = BTreeSet::new();
    let mut claimed = BTreeSet::new();
    while let Some(node) = pending.pop() {
        active |= matches!(node.kind.as_str(), "floor" | "building");
        if node.kind == "floor"
            && let Some(id) = node.text("profile")
        {
            requested_profiles.insert(id.to_owned());
        }
        claimed.insert(node.id.clone());
        if node.kind != "building" {
            pending.extend(&node.children);
        }
    }
    if !active {
        return Ok(());
    }
    let remaining = MAX_EXPANDED_ELEMENTS.saturating_sub(claimed.len());
    claimed.extend(document.root.children.iter().map(|n| n.id.clone()));
    claimed.extend(document.declarations.keys().cloned());
    let profiles = if !requested_profiles.is_empty() {
        // Sample path curves and apply profile frames through the same resolver used by slabs.
        // Exclude scene elements, solid geometry and profiles owned by unrelated buildings.
        let declarations = document
            .declarations
            .iter()
            .filter(|(id, n)| {
                matches!(n.kind.as_str(), "coordinate-frame" | "path")
                    || requested_profiles.contains(*id)
            })
            .map(|(id, n)| (id.clone(), n.clone()))
            .collect();
        let root = generated(
            &document.root,
            "architecture",
            document.root.id.clone(),
            [(
                "curve-tolerance",
                Value::Number(document.root.number("curve-tolerance", 0.01)),
            )],
        );
        Resolution::from_declarations(Document {
            root,
            declarations,
            elements: vec![],
            metadata: vec![],
        })?
        .profiles
    } else {
        BTreeMap::new()
    };
    let registered_finishes = document
        .declarations
        .values()
        .filter(|n| n.kind == "material")
        .map(|n| n.id.clone())
        .collect();
    let mut dispatch = Dispatch {
        supplied,
        assets: BTreeMap::new(),
        claimed,
        registered_finishes,
        profiles,
        declarations: BTreeMap::new(),
        metadata: Vec::new(),
        remaining,
    };
    let root = &document.root;
    let key = asset_key(root, "", root.text("construction-profile").unwrap_or(ROOT))?;
    let asset = dispatch.load(root, &key)?;
    for node in &mut document.elements {
        dispatch.section(node, &key, &asset)?;
    }
    document.declarations.extend(dispatch.declarations);
    super::visual_lod::respect_authored_groups(document, &mut dispatch.metadata);
    document.metadata.extend(dispatch.metadata);
    Ok(())
}

impl Dispatch<'_> {
    fn load(&mut self, node: &Node, key: &str) -> Result<Arc<Asset>, Diagnostic> {
        let fail = |s: String| node.fail("AML_CONSTRUCTION", format!("{key}: {s}"));
        let inline = node.text("construction-config");
        let cache_key = inline.map_or_else(|| key.to_owned(), |config| format!("{key}\0{config}"));
        let asset = match self.assets.entry(cache_key) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.get().clone(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                let asset: Asset = if let Some(settings) = inline {
                    serde_json::from_str(settings).map_err(|e| fail(e.to_string()))?
                } else {
                    let source = if key.starts_with('@') {
                        std::borrow::Cow::Borrowed(
                            superspec_catalog::text(key)
                                .ok_or_else(|| fail("Unknown construction prefab.".into()))?,
                        )
                    } else {
                        superspec_catalog::supplied_text(key, || (self.supplied)(key))
                            .map_err(&fail)?
                    };
                    if source.len() > 1024 * 1024 {
                        return Err(fail("Prefab exceeds 1 MiB.".into()));
                    }
                    let prefab: superspec_model::prefab::Prefab =
                        serde_json::from_str(&source).map_err(|e| fail(e.to_string()))?;
                    let [component] = prefab.root.components.as_slice() else {
                        return Err(fail("This construction selector requires one construction.generate component.".into()));
                    };
                    if prefab.format != "studiospec-prefab"
                        || prefab.version != 1
                        || component.kind != superspec_model::prefab::CONSTRUCTION
                        || !prefab.root.children.is_empty()
                        || prefab.root.transform.is_some()
                    {
                        return Err(fail(
                            "Place multi-component or transformed prefabs with <object>.".into(),
                        ));
                    }
                    let config = superspec_model::prefab::Construction::deserialize(
                        serde_json::Value::Object(component.config.clone()),
                    )
                    .map_err(|e| fail(e.to_string()))?;
                    if !config.parameters.is_empty() {
                        return Err(fail(
                            "Place parameterized prefab definitions with <object>.".into(),
                        ));
                    }
                    Asset::deserialize(serde_json::Value::Object(config.settings))
                        .map_err(|e| fail(e.to_string()))?
                };
                let valid = match asset.generator.as_str() {
                    "compose" => {
                        matches!(asset.input.as_str(), "architecture" | "group" | "assembly")
                            && asset.finishes.is_empty()
                            && asset.placements.is_empty()
                    }
                    "plaza" => asset.input == "floor" && asset.sub_assets.is_empty(),
                    "framed-floorplan" | "industrial-office" | "building" => {
                        asset.input == "building"
                            && asset.sub_assets.is_empty()
                            && asset.finishes.is_empty()
                            && asset.placements.is_empty()
                    }
                    _ => false,
                };
                if !valid {
                    return Err(fail(
                        "Unsupported format, input, or generator combination.".into(),
                    ));
                }
                entry.insert(Arc::new(asset)).clone()
            }
        };
        if asset.input != node.kind {
            return Err(fail(format!(
                "Expected <{}>, received <{}>.",
                asset.input, node.kind
            )));
        }
        Ok(asset)
    }

    fn section(
        &mut self,
        node: &mut Node,
        parent_key: &str,
        parent: &Asset,
    ) -> Result<(), Diagnostic> {
        let kind = node.kind.as_str();
        let key = if matches!(kind, "building" | "floor") && node.text("src").is_some() {
            Some(asset_key(node, "", node.text("src").unwrap())?)
        } else if let Some(reference) = parent.sub_assets.get(kind) {
            Some(asset_key(node, parent_key, reference)?)
        } else {
            None
        };
        if let Some(key) = key {
            let asset = self.load(node, &key)?;
            let generator = asset.generator.as_str();
            if let Some(interior) = node.children.iter().find(|child| child.kind == "interior")
                && (generator != "framed-floorplan" || node.text("shell") != Some("ground-access"))
            {
                return Err(interior.fail(
                    "AML_INTERIOR",
                    "Graphic Pop interiors require a Framed Window building with shell=\"ground-access\".",
                ));
            }
            if node.text("shell").is_some_and(|shell| {
                shell != "solid" && !(generator == "framed-floorplan" && shell == "ground-access")
            }) {
                return Err(node.fail(
                    "AML_BUILDING_SHELL",
                    "This Construction generator does not support the requested shell mode.",
                ));
            }
            match generator {
                "compose" => {
                    for child in &mut node.children {
                        self.section(child, &key, &asset)?;
                    }
                }
                "plaza" => *node = self.floor(node, &key, &asset)?,
                "framed-floorplan" => {
                    if node.text("construction-config").is_none()
                        || node.text("shell") != Some("ground-access")
                    {
                        return Err(node.fail(
                            "AML_INTERIOR",
                            "A fitted floorplan requires a ground-access prefab component.",
                        ));
                    }
                    let (assembly, declarations) = super::floorplan::expand(node, self.supplied)?;
                    let mut pending: Vec<_> = assembly.children.iter().collect();
                    while let Some(part) = pending.pop() {
                        self.claim(node, &part.id)?;
                        pending.extend(&part.children);
                    }
                    for declaration in declarations {
                        self.claim(node, &declaration.id)?;
                        if declaration.kind == "assembly-lod" {
                            self.metadata.push(declaration);
                        } else {
                            self.declarations
                                .insert(declaration.id.clone(), declaration);
                        }
                    }
                    *node = assembly;
                }
                "industrial-office" => {
                    if node.text("subtheme").is_some_and(|s| {
                        !matches!(
                            s,
                            "office" | "office-glass" | "office-metal" | "office-ribbon"
                        )
                    }) {
                        return Err(node.fail(
                            "AML_CONSTRUCTION",
                            "An industrial office requires an office subtheme.",
                        ));
                    }
                    node.attributes
                        .insert("construction-office".into(), Value::Boolean(true));
                }
                "building" => {}
                _ => unreachable!(),
            }
        } else if matches!(kind, "assembly" | "group") {
            for child in &mut node.children {
                self.section(child, parent_key, parent)?;
            }
        } else if matches!(kind, "floor" | "building") {
            return Err(node.fail(
                "AML_CONSTRUCTION",
                format!("{parent_key} has no sub-asset for <{kind}>. Specify src on the node."),
            ));
        }
        Ok(())
    }

    fn claim(&mut self, node: &Node, id: &str) -> Result<(), Diagnostic> {
        self.remaining = self.remaining.checked_sub(1).ok_or_else(|| {
            node.fail(
                "AML_COMPLEXITY",
                "Construction expansion exceeded the scene element budget.",
            )
        })?;
        if !self.claimed.insert(id.to_owned()) {
            return Err(node.fail(
                "AML_DUPLICATE_ID",
                format!("Generated Construction ID {id} is in use."),
            ));
        }
        Ok(())
    }

    fn floor(&mut self, source: &Node, key: &str, asset: &Asset) -> Result<Node, Diagnostic> {
        let inline;
        let profile = if let Some(id) = source.text("profile") {
            self.profiles.get(id).ok_or_else(|| {
                source.fail("AML_REFERENCE", format!("Unknown floor profile {id}."))
            })?
        } else {
            inline = triangulate(vec![source.points("points")], &[], &[])
                .map_err(|e| source.fail("AML_PROFILE", e))?;
            &inline
        };
        let ring = &profile.loops[0];
        let base = ring[0][2];
        if profile.loops.len() != 1 || profile.points.iter().any(|p| (p[2] - base).abs() > 1e-6) {
            return Err(source.fail("AML_FLOOR", "The plaza needs a horizontal profile with one outer boundary. Divide courtyards and terraces into floor parcels."));
        }
        let xy: Vec<_> = ring.iter().map(|p| [p[0], p[1]]).collect();
        let placement = [
            "frame",
            "position",
            "rotation",
            "scale",
            "label",
            "group",
            "visible",
            "collidable",
            "dynamic",
            "batch",
            "batch-group",
        ]
        .into_iter()
        .filter_map(|k| source.attributes.get(k).cloned().map(|v| (k, v)));
        let mut group = generated(source, "group", source.id.clone(), placement);
        let z = base + source.number("elevation", 0.);
        let plan_id = format!("{}/footprint", source.id);
        let mut profiles = vec![generated(
            source,
            "profile",
            plan_id.clone(),
            [(
                "points",
                Value::Points(xy.iter().map(|&[x, y]| [x, y, 0.]).collect()),
            )],
        )];
        let use_ = source.text("use");
        let role = if use_ == Some("pedestrian") && source.text("paving") == Some("quay-stripe") {
            "quay-stripe"
        } else if use_ == Some("pedestrian") || source.text("program") == Some("garden") {
            "paving-tile"
        } else {
            "plaza-yard-concrete"
        };
        let ground = format!("{}/ground", source.id);
        group.children.push(generated(
            source,
            "slab",
            ground.clone(),
            [
                ("profile", text(&plan_id)),
                ("thickness", Value::Number(source.number("thickness", 0.2))),
                ("material", text(role)),
                ("building-roadbed", Value::Boolean(use_ == Some("road"))),
                (
                    "building-walk-surface",
                    Value::Boolean(matches!(use_, Some("pedestrian" | "plaza"))),
                ),
            ],
        ));
        if role == "quay-stripe" {
            let [x, y] = source.vector("paving-origin", [0., 0.]);
            let angle = source.number("paving-angle", 0.).to_radians();
            let slab = &mut group.children[0];
            slab.attributes
                .insert("uv-plane-origin".into(), vector([x, y, 0.]));
            slab.attributes
                .insert("uv-plane-u".into(), vector([angle.cos(), angle.sin(), 0.]));
        }
        let planting = super::plaza::PlantingPalette {
            lawn: asset.placements.contains_key("lawn-grass"),
            shade: asset.placements.contains_key("shade-tree"),
            pine: asset.placements.contains_key("pine-tree"),
            dogwood: asset.placements.contains_key("tall-shrub"),
        };
        super::plaza::generate(
            source,
            &xy,
            &mut group,
            &mut profiles,
            planting,
            super::plaza::PavementDetails {
                utility_covers: asset.finishes.contains_key("service-metal"),
                freight_staging: [
                    "industrial-service-concrete",
                    "plaza-traffic-white",
                    "plaza-safety-paint",
                ]
                .iter()
                .all(|role| asset.finishes.contains_key(*role)),
            },
        )?;
        // A custom kit opts into this translucent surface effect with its own finish.
        if !asset.finishes.contains_key("plaza-tire-wear") {
            group
                .children
                .retain(|node| node.text("material") != Some("plaza-tire-wear"));
        }
        // Surfacing cut into the ground leaves its remaining parts and covered colliders.
        let ground_part = format!("{ground}/");
        for part in &mut group.children {
            self.claim(source, &part.id)?;
            if let Some(slot) = part.text("src") {
                let suffix = match part.kind.as_str() {
                    "foliage" if slot == "lawn-grass" => ".grass.json",
                    "foliage" => ".tree.json",
                    _ => ".geometry.json",
                };
                let binding = asset
                    .placements
                    .get(slot)
                    .and_then(|reference| resolve(key, reference, ImportBase::Owner))
                    .filter(|binding| binding.ends_with(suffix))
                    .ok_or_else(|| {
                        source.fail(
                            "AML_CONSTRUCTION",
                            format!("{key} requires a {suffix} placement for {slot}."),
                        )
                    })?;
                if part.kind == "visual-item" && !binding.starts_with('@') {
                    return Err(source.fail(
                        "AML_CONSTRUCTION",
                        format!("{key}: use a catalog geometry recipe key for {slot}."),
                    ));
                }
                part.attributes.insert("src".into(), text(&binding));
            }
            let attr = part.text("material").map(str::to_owned);
            if (part.id == ground || part.id.starts_with(&ground_part))
                && source.text("material").is_some()
            {
                part.attributes
                    .insert("material".into(), source.attributes["material"].clone());
            } else if let Some(role) = attr {
                let id = self.finish(source, key, asset, &role)?;
                part.attributes.insert("material".into(), text(&id));
            }
            if z != 0. {
                let mut p = part.vector("position", [0.; 3]);
                p[2] += z;
                part.attributes.insert("position".into(), vector(p));
            }
        }
        for profile in profiles {
            self.claim(source, &profile.id)?;
            self.declarations.insert(profile.id.clone(), profile);
        }
        Ok(group)
    }

    fn finish(
        &mut self,
        source: &Node,
        key: &str,
        asset: &Asset,
        role: &str,
    ) -> Result<String, Diagnostic> {
        // Existing project-local floor kits name the original receiving roles.
        let previous = match role {
            "plaza-transfer-slab" => "industrial-service-concrete",
            "plaza-yard-concrete" => "plaza-asphalt",
            "plaza-traffic-asphalt" => "plaza-route-concrete",
            "plaza-pedestrian-oxide" => "plaza-safety-paint",
            _ => role,
        };
        let value = asset
            .finishes
            .get(role)
            .or_else(|| asset.finishes.get(previous))
            .ok_or_else(|| {
                source.fail(
                    "AML_CONSTRUCTION",
                    format!("{key} needs a finish for {role}."),
                )
            })?;
        let material = if value.starts_with("builtin:") {
            if self.registered_finishes.contains(value) || self.declarations.contains_key(value) {
                return Ok(value.clone());
            }
            if superspec_catalog::material(value).is_none() {
                return Err(source.fail(
                    "AML_CONSTRUCTION",
                    format!("Unknown catalog finish {value} in {key}."),
                ));
            }
            generated(source, "material", value.clone(), [])
        } else {
            let rgb = value
                .strip_prefix('#')
                .filter(|v| v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
                .ok_or_else(|| {
                    source.fail(
                        "AML_CONSTRUCTION",
                        format!("Invalid finish {value} for {role} in {key}."),
                    )
                })?;
            let id = format!("plaza-finish/{role}/{}", rgb.to_ascii_lowercase());
            if self.declarations.contains_key(&id) {
                return Ok(id);
            }
            generated(
                source,
                "material",
                id,
                [("color", text(value)), ("roughness", Value::Number(0.86))],
            )
        };
        let id = material.id.clone();
        self.claim(source, &id)?;
        self.declarations.insert(id.clone(), material);
        Ok(id)
    }
}
