//! Expand the buildable components of a prefab before physical lowering. Behavior stays data.
mod construction;
mod foliage;
mod geometry_collision;
mod model;
mod model_lod;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use superspec_aml::architecture::{Document, Node, Value};
use superspec_model::prefab::{Object, Prefab};
use superspec_types::{
    asset::{ImportBase, resolve},
    diagnostic::Diagnostic,
};

#[derive(Deserialize)]
struct BoxPart {
    center: [f64; 3],
    size: [f64; 3],
    color: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prism {
    points: Vec<[f64; 2]>,
    #[serde(default)]
    holes: Vec<Vec<[f64; 2]>>,
    depth: f64,
}

fn child(source: &Node, kind: &str, id: String) -> Node {
    Node {
        kind: kind.into(),
        id,
        source: source.source.clone(),
        attributes: BTreeMap::new(),
        children: Vec::new(),
    }
}

struct Expansion {
    declarations: BTreeMap<String, Node>,
    visual_lods: Vec<Node>,
    templates: BTreeMap<String, Prefab>,
    remaining: usize,
}
impl Expansion {
    fn claim(&mut self, node: &Node) -> Result<(), Diagnostic> {
        self.remaining = self
            .remaining
            .checked_sub(1)
            .ok_or_else(|| node.fail("AML_PREFAB", "Object expansion budget exceeded."))?;
        Ok(())
    }
    fn object(
        &mut self,
        owner: &str,
        node: &mut Node,
        object: &Object,
        mutable: bool,
    ) -> Result<(), Diagnostic> {
        self.claim(node)?;
        let local = |id: &str| {
            !id.is_empty()
                && id.len() <= 256
                && !id.contains(['/', '\\'])
                && !id.chars().any(char::is_control)
        };
        if !local(&object.id) {
            return Err(node.fail("AML_PREFAB", format!("{}: Invalid object ID.", node.id)));
        }
        let mut components = BTreeSet::new();
        let mutable = mutable || object.components.iter().any(|c| !c.writes.is_empty());
        if mutable {
            node.attributes
                .insert("dynamic".into(), Value::Boolean(true));
            node.attributes
                .insert("batch".into(), Value::Text("separate".into()));
        }
        if let Some(t) = &object.transform {
            if t.scale.is_some_and(|s| s.contains(&0.)) {
                return Err(node.fail(
                    "AML_PREFAB",
                    format!(
                        "{}: Object scale requires three nonzero coordinates.",
                        node.id
                    ),
                ));
            }
            for (key, value) in [
                ("position", t.position),
                ("rotation", t.rotation),
                ("scale", t.scale),
            ] {
                if let Some(v) = value {
                    node.attributes
                        .insert(key.into(), Value::Vector(v.to_vec()));
                }
            }
        }
        for component in &object.components {
            if !local(&component.id)
                || !local(&component.kind)
                || !components.insert(&component.id)
                || component.writes.len() > 1
            {
                return Err(node.fail(
                    "AML_PREFAB",
                    format!(
                        "Invalid or duplicate component {} on {}.",
                        component.id, node.id
                    ),
                ));
            }
            let visible = match component.kind.as_str() {
                "render.lod" => {
                    self.claim(node)?;
                    if mutable {
                        return Err(
                            node.fail("AML_PREFAB", "Baked LODs require fixed model placements.")
                        );
                    }
                    self.visual_lods
                        .push(model_lod::declaration(node, object, component)?);
                    continue;
                }
                "collision.prism" => {
                    self.claim(node)?;
                    let prism =
                        Prism::deserialize(serde_json::Value::Object(component.config.clone()))
                            .map_err(|error| {
                                node.fail("AML_PREFAB", format!("{}: {error}", component.id))
                            })?;
                    if prism.points.len() < 3
                        || prism.holes.iter().any(|ring| ring.len() < 3)
                        || prism.points.len() + prism.holes.iter().map(Vec::len).sum::<usize>()
                            > 256
                        || prism.depth <= 0.
                    {
                        return Err(
                            node.fail("AML_PREFAB", "Invalid collision.prism section or depth.")
                        );
                    }
                    let rings: Vec<Vec<_>> = std::iter::once(prism.points)
                        .chain(prism.holes)
                        .map(|ring| ring.into_iter().map(|[x, y]| [x, y, 0.]).collect())
                        .collect();
                    superspec_geometry::profile::triangulate(rings.clone(), &[], &[]).map_err(
                        |error| node.fail("AML_PREFAB", format!("{}: {error}", component.id)),
                    )?;
                    if !mutable {
                        let id = format!("{}/{}", node.id, component.id);
                        let mut profile = child(node, "profile", format!("{id}/profile"));
                        let mut rings = rings.into_iter();
                        profile
                            .attributes
                            .insert("points".into(), Value::Points(rings.next().unwrap()));
                        for (i, ring) in rings.enumerate() {
                            let mut hole = child(node, "hole", format!("{id}/hole-{i}"));
                            hole.attributes.insert("points".into(), Value::Points(ring));
                            profile.children.push(hole);
                        }
                        let mut solid = child(node, "extrusion", id);
                        solid
                            .attributes
                            .insert("profile".into(), Value::Text(profile.id.clone()));
                        solid
                            .attributes
                            .insert("distance".into(), Value::Number(prism.depth));
                        solid
                            .attributes
                            .insert("visible".into(), Value::Boolean(false));
                        solid
                            .attributes
                            .insert("collidable".into(), Value::Boolean(true));
                        self.declarations.insert(profile.id.clone(), profile);
                        node.children.push(solid);
                    }
                    continue;
                }
                superspec_model::prefab::CONSTRUCTION => {
                    self.claim(node)?;
                    node.children
                        .push(construction::placement(owner, node, component, mutable)?);
                    continue;
                }
                geometry_collision::KIND => {
                    self.claim(node)?;
                    if let Some(collision) =
                        geometry_collision::placement(owner, node, component, mutable)?
                    {
                        node.children.push(collision);
                    }
                    continue;
                }
                "render.model" => {
                    let (model, count, guide) = model::placement(owner, node, component, mutable)?;
                    self.remaining = self.remaining.checked_sub(count).ok_or_else(|| {
                        node.fail(
                            "AML_PREFAB",
                            "Model placements exceed the object expansion budget.",
                        )
                    })?;
                    if let Some(guide) = guide {
                        self.declarations.insert(guide.id.clone(), guide);
                    }
                    node.children.push(model);
                    continue;
                }
                foliage::KIND => {
                    self.claim(node)?;
                    if mutable {
                        return Err(node.fail(
                            "AML_PREFAB",
                            "A planted TreeSpec asset needs a fixed object transform.",
                        ));
                    }
                    node.children.push(foliage::lower(owner, node, component)?);
                    continue;
                }
                "render.boxes" => true,
                "collision.boxes" => false,
                _ => continue,
            };
            let boxes = component
                .config
                .get("boxes")
                .and_then(|v| v.as_array())
                .ok_or_else(|| node.fail("AML_PREFAB", format!("{} needs boxes.", component.id)))?;
            for (i, entry) in boxes.iter().enumerate() {
                self.claim(node)?;
                let part = BoxPart::deserialize(entry)
                    .map_err(|e| node.fail("AML_PREFAB", format!("{}/{i}: {e}", component.id)))?;
                if part.size.iter().any(|v| *v <= 0.) {
                    return Err(node.fail(
                        "AML_PREFAB",
                        format!("{}/{i} requires positive dimensions.", component.id),
                    ));
                }
                if !visible && mutable {
                    continue;
                }
                let mut b = child(node, "box", format!("{}/{}/{i}", node.id, component.id));
                for (k, v) in ["width", "depth", "height"].into_iter().zip(part.size) {
                    b.attributes.insert(k.into(), Value::Number(v));
                }
                let position = (0..3)
                    .map(|a| part.center[a] - 0.5 * part.size[a])
                    .collect();
                b.attributes
                    .insert("position".into(), Value::Vector(position));
                b.attributes
                    .insert("visible".into(), Value::Boolean(visible));
                b.attributes
                    .insert("collidable".into(), Value::Boolean(!visible));
                if visible {
                    let color = part
                        .color
                        .as_deref()
                        .and_then(|s| s.strip_prefix('#'))
                        .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                        .ok_or_else(|| {
                            node.fail(
                                "AML_PREFAB",
                                format!("{}/{i} requires an sRGB hex color.", component.id),
                            )
                        })?
                        .to_ascii_lowercase();
                    let id = format!("studiospec-color-{color}");
                    self.declarations.entry(id.clone()).or_insert_with(|| {
                        let mut material = child(node, "material", id.clone());
                        material
                            .attributes
                            .insert("color".into(), Value::Text(format!("#{color}")));
                        material
                            .attributes
                            .insert("roughness".into(), Value::Number(0.75));
                        material
                    });
                    b.attributes.insert("material".into(), Value::Text(id));
                    if mutable {
                        b.attributes
                            .insert("baked-lighting".into(), Value::Text("probes".into()));
                    }
                }
                node.children.push(b);
            }
        }
        let mut children = BTreeSet::new();
        for sub in &object.children {
            if components.contains(&sub.id) || !children.insert(&sub.id) {
                return Err(node.fail(
                    "AML_PREFAB",
                    format!("Duplicate child or component ID {}.", sub.id),
                ));
            }
            let mut group = child(node, "group", format!("{}/{}", node.id, sub.id));
            self.object(owner, &mut group, sub, mutable)?;
            node.children.push(group);
        }
        Ok(())
    }

    fn visit(
        &mut self,
        node: &mut Node,
        prefabs: &mut BTreeMap<String, Prefab>,
        read: &superspec_types::asset::Reader<'_>,
    ) -> Result<(), Diagnostic> {
        if node.kind != "object" {
            for sub in &mut node.children {
                self.visit(sub, prefabs, read)?;
            }
            return Ok(());
        }
        let inline = node.text("prefab");
        if inline.is_some_and(|s| s.len() > 1024 * 1024) {
            return Err(node.fail("AML_PREFAB", "Inline prefab exceeds 1 MiB."));
        }
        let key = if let Some(source) = inline {
            format!("inline:{:x}", Sha256::digest(source.as_bytes()))
        } else {
            resolve(
                "",
                node.text("src").unwrap_or_default(),
                ImportBase::Project,
            )
            .filter(|key| key.ends_with(".prefab.json"))
            .ok_or_else(|| node.fail("AML_PREFAB", "Expected a .prefab.json source."))?
        };
        let fail = |message: String| node.fail("AML_PREFAB", format!("{key}: {message}"));
        let template = match self.templates.entry(key.clone()) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                let source = if let Some(inline) = inline {
                    std::borrow::Cow::Borrowed(inline)
                } else {
                    superspec_catalog::supplied_text(&key, || read(&key)).map_err(&fail)?
                };
                let bytes = source.as_bytes();
                if bytes.len() > 1024 * 1024 {
                    return Err(fail("Prefab exceeds 1 MiB.".into()));
                }
                let prefab: Prefab =
                    serde_json::from_slice(bytes).map_err(|e| fail(e.to_string()))?;
                if prefab.version != 1 || prefab.format != "studiospec-prefab" {
                    return Err(fail("Expected studiospec-prefab version 1.".into()));
                }
                entry.insert(prefab)
            }
        };
        let overrides: BTreeMap<String, serde_json::Map<String, serde_json::Value>> =
            serde_json::from_str(node.text("overrides").unwrap_or("{}"))
                .map_err(|error| fail(format!("Invalid component overrides: {error}")))?;
        let variant = if overrides.is_empty() {
            key.clone()
        } else {
            let hash = Sha256::digest(serde_json::to_vec(&overrides).expect("serializable JSON"));
            format!("{key}#{hash:x}")
        };
        let prefab = match prefabs.entry(variant.clone()) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => {
                let mut prefab = template.clone();
                for (path, patch) in overrides {
                    let mut segments = path.split('/');
                    let id = segments.next_back().unwrap_or_default();
                    let mut object = &mut prefab.root;
                    for part in segments {
                        object = object
                            .children
                            .iter_mut()
                            .find(|child| child.id == part)
                            .ok_or_else(|| fail(format!("Unknown component override {path}.")))?;
                    }
                    let component = object
                        .components
                        .iter_mut()
                        .find(|component| component.id == id)
                        .ok_or_else(|| fail(format!("Unknown component override {path}.")))?;
                    component.config.extend(patch);
                }
                entry.insert(prefab)
            }
        };
        node.kind = "group".into();
        node.attributes.remove("src");
        node.attributes.remove("prefab");
        node.attributes.remove("build");
        node.attributes.remove("overrides");
        node.attributes
            .insert("studiospec-prefab".into(), Value::Text(variant));
        let mut root = child(node, "group", format!("{}/__root", node.id));
        let owner = if key.starts_with("inline:") {
            ""
        } else {
            key.as_str()
        };
        self.object(owner, &mut root, &prefab.root, false)
            .map_err(|e| node.fail("AML_PREFAB", format!("{key}: {}", e.message)))?;
        if !node.children.is_empty() {
            construction::attach_interior(node, &mut root, &prefab.root)?;
        }
        apply_receivers(&mut root, node, false)?;
        node.children.push(root);
        Ok(())
    }
}

fn apply_receivers(node: &mut Node, placement: &Node, moving: bool) -> Result<(), Diagnostic> {
    let moving = moving || node.boolean("dynamic", false);
    if node.kind == "visual-item" || (node.kind == "box" && node.boolean("visible", true)) {
        if moving && placement.boolean("dedicated-lightmap", false) {
            return Err(placement.fail(
                "AML_LIGHTMAP",
                "A moving prefab part cannot receive a dedicated lightmap.",
            ));
        }
        for key in [
            "baked-lighting",
            "dedicated-lightmap",
            "lightmap-texels-per-meter",
        ] {
            if let Some(value) = placement.attributes.get(key) {
                if !moving {
                    node.attributes.insert(key.into(), value.clone());
                }
            }
        }
    }
    for child in &mut node.children {
        apply_receivers(child, placement, moving)?;
    }
    Ok(())
}

pub(crate) fn expand(
    document: &mut Document,
    read: &superspec_types::asset::Reader<'_>,
) -> Result<BTreeMap<String, Prefab>, Diagnostic> {
    expand_counted(document, read).map(|(prefabs, _)| prefabs)
}

/// [`expand`], and how much of the object expansion budget it claimed.
pub(crate) fn expand_counted(
    document: &mut Document,
    read: &superspec_types::asset::Reader<'_>,
) -> Result<(BTreeMap<String, Prefab>, usize), Diagnostic> {
    let mut prefabs = BTreeMap::new();
    let budget = crate::budgets::limits().expanded_elements;
    let mut expansion = Expansion {
        declarations: BTreeMap::new(),
        visual_lods: Vec::new(),
        templates: BTreeMap::new(),
        remaining: budget,
    };
    for node in document.elements.iter_mut().chain(
        document
            .declarations
            .values_mut()
            .filter(|n| n.kind == "definition"),
    ) {
        expansion.visit(node, &mut prefabs, read)?;
    }
    document.metadata.extend(expansion.visual_lods);
    for (id, declaration) in expansion.declarations {
        if document
            .declarations
            .insert(id.clone(), declaration)
            .is_some()
        {
            return Err(document.root.fail(
                "AML_PREFAB",
                format!("Generated declaration {id} conflicts with a declaration."),
            ));
        }
    }
    for prefab in prefabs.values_mut() {
        strip_baked_components(&mut prefab.root, false);
    }
    Ok((prefabs, budget - expansion.remaining))
}

// Published tiers already own the fixed meshes and canonical collision. The game needs
// per-object geometry descriptions only for parts that a runtime component can move.
fn strip_baked_components(object: &mut Object, parent_moves: bool) {
    let moves = parent_moves || object.components.iter().any(|c| !c.writes.is_empty());
    object.components.retain(|c| match c.kind.as_str() {
        foliage::KIND
        | "render.lod"
        | geometry_collision::KIND
        | superspec_model::prefab::CONSTRUCTION => false,
        "render.model" | "render.boxes" | "collision.boxes" | "collision.prism" => moves,
        _ => true,
    });
    for child in &mut object.children {
        strip_baked_components(child, moves);
    }
}
