//! Last accepted AML preview, shared by the native editor and the Wasm worker.
use crate::worldspec::retained::Draft;
use crate::{Manifest, Scene, Session};
use sha2::{Digest, Sha256};
use std::{cell::RefCell, collections::BTreeMap};
use superspec_aml::{
    extensions::Element,
    source::{AmlSource, SourceLimits, parse_source},
};
use superspec_model::updates::{PreviewBase, chunks, compact, encode_preview};
use superspec_types::diagnostic::{Diagnostic, SourceLocation};

struct Accepted {
    source: String,
    inputs: BTreeMap<String, Input>,
    /// The whole scene, or for a chunked update the tail its chunks were sent beside.
    scene: Scene,
    draft_materials: bool,
    compact: bool,
    metadata_base: Option<Manifest>,
    /// What the client holds of a chunked update's chunks and sections. The parts themselves
    /// stay only with the Draft store, which moves a kept part's sources in place.
    chunks: Option<chunks::Base>,
}

impl Accepted {
    fn manifest_at(&self, revision: Option<u32>) -> Option<&Manifest> {
        if Some(self.scene.manifest.revision) == revision {
            Some(&self.scene.manifest)
        } else {
            self.metadata_base
                .as_ref()
                .filter(|base| Some(base.revision) == revision)
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Input {
    Supplied([u8; 32]),
    Bundled,
    Unverified,
}

impl Input {
    fn read(name: &str, result: &Result<Vec<u8>, String>) -> Self {
        match result {
            Ok(bytes) => Self::Supplied(Sha256::digest(bytes).into()),
            Err(_) if superspec_catalog::text(name).is_some() => Self::Bundled,
            Err(_) => Self::Unverified,
        }
    }
}

#[derive(Default)]
pub struct Preview {
    accepted: Option<Accepted>,
    previous: Option<Accepted>,
    /// Opted in per request by a client that retains and can patch its batch channels.
    pub batch_spans: bool,
    /// Independent client capability to restore exact prior foliage masses by batch ID.
    pub foliage_mass_refs: bool,
    /// Keep the authored geometry and base fills while deferring procedural material baking.
    pub draft_materials: bool,
    /// Editor transport supporting retained local meshes and sparse descriptors.
    pub compact: bool,
    /// Sends a compact Draft scene whole (one flat scene per update) instead of as chunks of its
    /// kept parts, for clients without chunked updates and for comparing the two.
    pub flat_draft: bool,
    /// Sends a chunked Draft update before its whole-scene passes (findings and the architecture
    /// context) have run; [`Preview::settle`] then runs them and returns the settle update. Only
    /// an update against a chunked base waits: one that stands alone is settled before it is sent.
    pub defer: bool,
    /// Receives the name of each compact Draft build phase as it starts, for host timing.
    pub observe: Option<std::sync::Arc<dyn Fn(&str) + Send + Sync>>,
    /// Set by a host that knows when an asset changes: a name returns the same bytes for as
    /// long as it keeps its version here, so those bytes are digested once per version.
    pub asset_versions: BTreeMap<String, u64>,
    digests: Digests,
}

type Digests = std::sync::Mutex<std::collections::HashMap<String, (u64, Input)>>;

fn input(
    versions: &BTreeMap<String, u64>,
    digests: &Digests,
    name: &str,
    result: &Result<Vec<u8>, String>,
) -> Input {
    let Some(&version) = versions.get(name).filter(|_| result.is_ok()) else {
        return Input::read(name, result);
    };
    let mut digests = digests
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((_, input)) = digests.get(name).filter(|(known, _)| *known == version) {
        return *input;
    }
    let input = Input::read(name, result);
    digests.insert(name.to_owned(), (version, input));
    input
}

impl Preview {
    pub fn revision(&self) -> Option<u32> {
        self.accepted.as_ref().map(|a| a.scene.manifest.revision)
    }

    /// A mismatched baseline produces a self-contained update. Rejected drafts do not replace it.
    pub fn update(
        &mut self,
        session: &Session,
        source: &str,
        revision: u32,
        base_revision: Option<u32>,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<Vec<u8>, Diagnostic> {
        if let Some(previous) = self.accepted.as_mut()
            && previous.draft_materials == self.draft_materials
            && previous.compact == self.compact
            && (!self.compact || base_revision.is_none() || previous.manifest_at(base_revision).is_some())
            // A chunked scene's sources live in its parts: only an unchanged source is retained here.
            && (previous.chunks.is_none()
                || previous.source == source && base_revision == Some(previous.scene.manifest.revision))
            && let Some(mut manifest) =
                metadata_edit(&previous.source, source, &previous.scene.manifest)
            && previous.inputs.iter().all(|(name, input)| {
                *input != Input::Unverified
                    && self::input(&self.asset_versions, &self.digests, name, &assets(name))
                        == *input
            })
            && !cancelled()
        {
            let base = previous.scene.manifest.revision;
            manifest.revision = revision;
            let old = std::mem::replace(&mut previous.scene.manifest, manifest);
            previous.source = source.to_owned();
            if let Some(held) = previous.chunks.as_mut() {
                let packet = chunks::encode_retained(&mut previous.scene, held, &old);
                held.retain_at(revision);
                previous.metadata_base = Some(old);
                self.previous = None;
                return Ok(packet);
            }
            if self.compact {
                if Some(base) == base_revision {
                    previous.metadata_base = Some(old);
                } else if base_revision.is_none() {
                    previous.metadata_base = None;
                }
                self.previous = None;
                let retained = previous
                    .metadata_base
                    .as_ref()
                    .filter(|m| Some(m.revision) == base_revision);
                return Ok(compact::encode(&mut previous.scene, None, retained));
            }
            return Ok(if base_revision == Some(base) {
                encode_preview(
                    &mut previous.scene,
                    PreviewBase::Retained(base),
                    self.batch_spans,
                    self.foliage_mass_refs,
                )
            } else {
                superspec_model::updates::encode(&previous.scene, None)
            });
        }
        let inputs = RefCell::new(BTreeMap::new());
        let read = |name: &str| {
            let bytes = assets(name);
            let digest = input(&self.asset_versions, &self.digests, name, &bytes);
            let mut reads = inputs.borrow_mut();
            let entry = reads.entry(name.to_owned()).or_insert(digest);
            if *entry != digest {
                // A changing dependency cannot certify reuse of this compilation.
                *entry = Input::Unverified;
            }
            bytes
        };
        let held = || self.accepted.iter().chain(&self.previous);
        // A chunked update is encoded against a chunked base at the client's revision only.
        let chunked_base = || {
            held().filter(|a| a.compact).find_map(|a| {
                a.chunks
                    .as_ref()
                    .filter(|chunks| {
                        Some(chunks.revision()) == base_revision
                            && a.scene.manifest.revision == chunks.revision()
                    })
                    .map(|chunks| (&a.scene, chunks))
            })
        };
        let defer = self.defer && !self.flat_draft && chunked_base().is_some();
        let observe = self.observe.clone();
        let observe = |phase: &str| {
            if let Some(observe) = &observe {
                observe(phase);
            }
        };
        let draft = if self.draft_materials && self.compact {
            session
                .compile_draft_parts(source, revision, &read, cancelled, defer, &observe)
                .map(|draft| {
                    if self.flat_draft {
                        Draft::Whole(draft.into_scene())
                    } else {
                        draft
                    }
                })?
        } else if self.draft_materials {
            Draft::Whole(session.compile_draft(source, revision, &read, cancelled)?)
        } else {
            Draft::Whole(session.compile_cancellable(source, revision, &read, true, cancelled)?)
        };
        if cancelled() {
            return Err(Diagnostic {
                severity: "error",
                code: "CANCELLED",
                message: "Compilation cancelled.".into(),
                objects: vec![],
                source: SourceLocation {
                    line: 1,
                    column: 1,
                    offset: 0,
                    end: None,
                },
                spatial: None,
            });
        }
        let (packet, scene, chunked) = if let Draft::Parts {
            mut tail,
            parts,
            settling,
        } = draft
        {
            let base = chunked_base();
            let list: Vec<chunks::Part<'_>> = parts
                .iter()
                .map(|(key, serial, scene)| chunks::Part {
                    key,
                    serial: *serial,
                    scene,
                })
                .collect();
            let (packet, held, tail) = match base {
                Some(base) if settling => chunks::encode_settling(tail, &list, base),
                base => {
                    if settling {
                        // Without the client's base there is nothing to keep showing.
                        let serials: Vec<u64> =
                            parts.iter().map(|(_, serial, _)| *serial).collect();
                        let settled = session
                            .settle_draft(&serials, cancelled, &observe)?
                            .expect("the build just deferred its passes");
                        tail.manifest.diagnostics = settled.diagnostics;
                        tail.manifest.reviews = settled.reviews;
                        tail.manifest.architecture = settled.architecture;
                    }
                    chunks::encode(tail, &list, base)
                }
            };
            (packet, tail, Some(held))
        } else {
            let mut scene = draft.into_scene();
            let base = held()
                .filter(|a| a.compact == self.compact && a.chunks.is_none())
                .find_map(|a| {
                    a.manifest_at(base_revision)
                        .map(|manifest| (&a.scene, manifest))
                });
            let packet = self.encode_whole(&mut scene, base);
            (packet, scene, None)
        };
        let accepted = Accepted {
            source: source.to_owned(),
            inputs: inputs.into_inner(),
            scene,
            draft_materials: self.draft_materials,
            compact: self.compact,
            metadata_base: None,
            chunks: chunked,
        };
        let holds_base =
            |a: &Accepted| a.compact == self.compact && a.manifest_at(base_revision).is_some();
        if self.accepted.as_ref().is_some_and(holds_base) {
            self.previous = self.accepted.take();
        } else if self.previous.as_ref().is_none_or(|a| !holds_base(a)) {
            self.previous = None;
        }
        self.accepted = Some(accepted);
        Ok(packet)
    }

    /// Runs the whole-scene passes the last accepted update left for later and returns the
    /// settle update of its revision: its findings and context, with every chunk and the tail
    /// kept. None when that update is settled already. When the store no longer holds that
    /// build's passes (a later build started, was cancelled, and the client is back on this
    /// one), the accepted source is built again without deferring, from kept parts where they
    /// are current, and settled from that. A cancelled settle can be asked for again.
    pub fn settle(
        &mut self,
        session: &Session,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
        cancelled: &(dyn Fn() -> bool + Sync),
    ) -> Result<Option<Vec<u8>>, Diagnostic> {
        let Some(accepted) = self
            .accepted
            .as_mut()
            .filter(|accepted| accepted.chunks.as_ref().is_some_and(chunks::Base::settling))
        else {
            return Ok(None);
        };
        let base = accepted.chunks.as_mut().expect("a settling base");
        let observe = self.observe.clone();
        let observe = |phase: &str| {
            if let Some(observe) = &observe {
                observe(phase);
            }
        };
        let serials: Vec<u64> = base.serials().collect();
        let settled = match session.settle_draft(&serials, cancelled, &observe)? {
            Some(settled) => settled,
            None => {
                let draft = session.compile_draft_parts(
                    &accepted.source,
                    base.revision(),
                    assets,
                    cancelled,
                    false,
                    &observe,
                )?;
                if cancelled() {
                    return Err(Diagnostic {
                        severity: "error",
                        code: "CANCELLED",
                        message: "Compilation cancelled.".into(),
                        objects: vec![],
                        source: SourceLocation {
                            line: 1,
                            column: 1,
                            offset: 0,
                            end: None,
                        },
                        spatial: None,
                    });
                }
                let manifest = match draft {
                    Draft::Parts { tail, .. } => tail.manifest,
                    Draft::Whole(scene) => scene.manifest,
                };
                chunks::Settled {
                    diagnostics: manifest.diagnostics,
                    reviews: manifest.reviews,
                    architecture: manifest.architecture,
                }
            }
        };
        Ok(Some(chunks::encode_settled(base, settled)))
    }

    /// Whether the last accepted update waits for [`Preview::settle`].
    pub fn settling(&self) -> bool {
        self.accepted
            .as_ref()
            .and_then(|accepted| accepted.chunks.as_ref())
            .is_some_and(chunks::Base::settling)
    }

    /// The update of a scene built whole, against the client's base when it holds one.
    fn encode_whole(&self, scene: &mut Scene, base: Option<(&Scene, &Manifest)>) -> Vec<u8> {
        if self.compact {
            compact::encode(scene, base, None)
        } else {
            encode_preview(
                scene,
                PreviewBase::Compare(
                    base.filter(|(scene, manifest)| scene.manifest.revision == manifest.revision)
                        .map(|(scene, _)| scene),
                ),
                self.batch_spans,
                self.foliage_mass_refs,
            )
        }
    }
}

/// Compare admitted XML trees before lowering. For the shipped profile only the root title
/// and ID are displayed metadata. Any other attribute or topology change takes the normal path.
fn metadata_edit(before: &str, after: &str, manifest: &Manifest) -> Option<Manifest> {
    if before == after {
        return Some(manifest.clone());
    }
    let new = parse_source(after, SourceLimits::default()).ok()?;
    let old = parse_source(before, SourceLimits::default()).ok()?;
    let mut ranges = BTreeMap::new();
    if !match_nodes((&old, old.root()), (&new, new.root()), true, &mut ranges) {
        return None;
    }
    let id = new.root().attribute("id")?;
    let mut next = manifest.clone();
    next.id = id.to_owned();
    next.name = new.root().attribute("name").unwrap_or(id).to_owned();
    next.visit_sources_mut(|location| {
        // Generated records can have a synthetic origin without an authored range.
        if location.end.is_none() && (location.line, location.column, location.offset) == (1, 1, 0)
        {
            return Ok(());
        }
        let (old, new) = ranges.get(&location.offset).ok_or(())?;
        if old != location {
            return Err(());
        }
        *location = new.clone();
        Ok(())
    })
    .ok()?;
    Some(next)
}

/// Proves discovery is unchanged for display metadata and isolated, nonphysical box translations.
/// Other edits get fresh discovery, including changes to anything a catalog or fitted kit can reference.
pub fn same_library_inputs(before: &str, after: &str) -> bool {
    if before == after {
        return true;
    }
    let (Ok(before), Ok(after)) = (
        parse_source(before, SourceLimits::default()),
        parse_source(after, SourceLimits::default()),
    ) else {
        return false;
    };
    let mut translated = Vec::new();
    if !same_dependency_nodes(before.root(), after.root(), 0, &mut translated) {
        return false;
    }
    let mut nodes = vec![before.root()];
    while let Some(node) = nodes.pop() {
        if node.attributes().any(|attr| {
            attr.name() != "id" && translated.iter().any(|id| attr.value().contains(id))
        }) {
            return false;
        }
        nodes.extend(node.children().filter(Element::is_element));
    }
    true
}

fn same_dependency_nodes<'a>(
    before: Element<'a, 'a>,
    after: Element<'_, '_>,
    depth: usize,
    translated: &mut Vec<&'a str>,
) -> bool {
    if before.tag_name() != after.tag_name() {
        return false;
    }
    let simple_box = depth == 1
        && before.tag_name().name() == "box"
        && before.attribute("collidable") == Some("false")
        && !before.children().any(|node| node.is_element())
        && before.attributes().all(|attr| {
            matches!(
                attr.name(),
                "id" | "position" | "width" | "depth" | "height" | "material" | "collidable"
            )
        });
    let keep = |name: &str| !(depth == 0 && name == "name" || simple_box && name == "position");
    if !before
        .attributes()
        .filter(|attr| keep(attr.name()))
        .map(|attr| (attr.namespace(), attr.name(), attr.value()))
        .eq(after
            .attributes()
            .filter(|attr| keep(attr.name()))
            .map(|attr| (attr.namespace(), attr.name(), attr.value())))
        || !before
            .children()
            .filter_map(|node| node.is_text().then(|| node.text()).flatten())
            .filter(|text| !text.trim().is_empty())
            .eq(after
                .children()
                .filter_map(|node| node.is_text().then(|| node.text()).flatten())
                .filter(|text| !text.trim().is_empty()))
    {
        return false;
    }
    if simple_box && before.attribute("position") != after.attribute("position") {
        let Some(id) = before.attribute("id") else {
            return false;
        };
        translated.push(id);
    }
    let mut next = after.children().filter(Element::is_element);
    before.children().filter(Element::is_element).all(|child| {
        next.next()
            .is_some_and(|next| same_dependency_nodes(child, next, depth + 1, translated))
    }) && next.next().is_none()
}

fn match_nodes(
    (old, a): (&AmlSource<'_>, Element<'_, '_>),
    (new, b): (&AmlSource<'_>, Element<'_, '_>),
    root: bool,
    ranges: &mut BTreeMap<usize, (SourceLocation, SourceLocation)>,
) -> bool {
    let keep = |key: &str| !(root && matches!(key, "name" | "id"));
    if a.tag_name().name() != b.tag_name().name()
        || !a
            .attributes()
            .filter(|v| keep(v.name()))
            .map(|v| (v.name(), v.value()))
            .eq(b
                .attributes()
                .filter(|v| keep(v.name()))
                .map(|v| (v.name(), v.value())))
    {
        return false;
    }
    let source = old.location(a);
    ranges.insert(source.offset, (source, new.location(b)));
    let mut children = b.children().filter(Element::is_element);
    for child in a.children().filter(Element::is_element) {
        let Some(other) = children.next() else {
            return false;
        };
        if !match_nodes((old, child), (new, other), false, ranges) {
            return false;
        }
    }
    children.next().is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use superspec_codec::image::{Image, encode};

    fn header(bytes: &[u8]) -> Value {
        let length = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        serde_json::from_slice(&bytes[8..8 + length]).unwrap()
    }

    #[test]
    fn only_proven_metadata_and_isolated_preview_box_moves_reuse_discovery() {
        let aml = r#"<architecture version="1" id="x" name="Study"><box id="stand" position="0 0 0" width="2" collidable="false"/></architecture>"#;
        assert!(same_library_inputs(aml, &aml.replace("Study", "New title")));
        let moved = aml.replace("0 0 0", "2 0 0");
        assert!(same_library_inputs(aml, &moved));
        assert!(!same_library_inputs(aml, &moved.replace("false", "true")));
        assert!(!same_library_inputs(
            aml,
            &moved.replace("width=\"2\"", "width=\"3\"")
        ));
        let referenced = |source: &str| {
            source.replace(
                "</architecture>",
                r#"<opening id="a" host="stand"/></architecture>"#,
            )
        };
        assert!(!same_library_inputs(&referenced(aml), &referenced(&moved)));
    }

    #[test]
    fn bundled_catalog_fallback_can_be_retained_and_a_companion_override_invalidates_it() {
        let key = "@standard/concrete/circular-pillar.geometry.json";
        let source = format!(
            r#"<architecture version="1" id="study"><visual-item id="post" src="{key}"/></architecture>"#
        );
        let bundled = superspec_catalog::text(key).unwrap();
        let mut preview = Preview {
            draft_materials: true,
            compact: true,
            ..Preview::default()
        };
        let session = Session::default();
        let missing = |_: &str| Err("not supplied".to_owned());
        let initial = preview
            .update(&session, &source, 1, None, &missing, &|| false)
            .unwrap();
        let same = preview
            .update(&session, &source, 2, Some(1), &missing, &|| false)
            .unwrap();
        assert_eq!(&initial[..4], &compact::MAGIC);
        assert_eq!(header(&same)["retainedScene"], true);
        assert!(same.len() < initial.len());
        let supplied = |name: &str| {
            if name == key {
                Ok(bundled.as_bytes().to_vec())
            } else {
                missing(name)
            }
        };
        let replacement = bundled.replace("0.42", "0.62");
        assert_eq!(replacement.len(), bundled.len());
        assert_ne!(replacement, bundled);
        let replaced = |name: &str| {
            if name == key {
                Ok(replacement.as_bytes().to_vec())
            } else {
                missing(name)
            }
        };
        let bounds = |scene: &Scene| {
            scene
                .manifest
                .meshes
                .iter()
                .filter(|mesh| mesh.object_id == "post" && mesh.visible)
                .map(|mesh| mesh.bounds[1][0])
                .reduce(f64::max)
                .unwrap()
        };
        let original_bound = bounds(&preview.accepted.as_ref().unwrap().scene);
        for (revision, asset) in [
            (3, &supplied as &dyn Fn(&str) -> Result<Vec<u8>, String>),
            (4, &replaced),
            (5, &missing),
        ] {
            let next = preview
                .update(
                    &session,
                    &source,
                    revision,
                    Some(revision - 1),
                    asset,
                    &|| false,
                )
                .unwrap();
            assert_eq!(header(&next)["retainedScene"], false);
            let compiled = Session::default()
                .compile_draft(&source, revision, asset, &|| false)
                .unwrap();
            let actual = bounds(&preview.accepted.as_ref().unwrap().scene);
            assert_eq!(actual, bounds(&compiled));
            if revision == 4 {
                assert!(actual > original_bound + 0.1);
            } else {
                assert_eq!(actual, original_bound);
            }
        }
    }

    #[test]
    fn switching_material_preview_keeps_collision_and_refreshes_the_accepted_scene() {
        let source = r##"<architecture version="1" id="preview" theme="standard-painterly">
            <material id="deck" role="wall-concrete" color="#b4b4b4" recipe-preview-resolution="16"/>
            <box id="pad" width="1" depth="1" height="0.25" material="deck"/>
        </architecture>"##;
        let load = |name: &str| {
            let asset = superspec_catalog::asset(name).ok_or_else(|| format!("Missing {name}"))?;
            let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
            std::fs::read(root.join(asset.source)).map_err(|error| format!("{name}: {error}"))
        };
        let collision = |scene: &Scene| {
            scene
                .manifest
                .colliders
                .iter()
                .map(|id| {
                    let mesh = scene
                        .manifest
                        .meshes
                        .iter()
                        .find(|mesh| &mesh.id == id)
                        .unwrap();
                    let points = scene.indices
                        [mesh.index_start..mesh.index_start + mesh.index_count]
                        .iter()
                        .map(|index| {
                            let vertex = (mesh.vertex_start + *index as usize) * 3;
                            scene.positions[vertex..vertex + 3].to_vec()
                        })
                        .collect::<Vec<_>>();
                    (id.clone(), mesh.source.clone(), points)
                })
                .collect::<Vec<_>>()
        };
        let session = Session::default();
        let mut preview = Preview {
            draft_materials: true,
            ..Preview::default()
        };
        preview
            .update(&session, source, 1, None, &load, &|| false)
            .unwrap();
        let draft = &preview.accepted.as_ref().unwrap().scene;
        assert_eq!(draft.manifest.asset_byte_count, 0);
        let canonical = collision(draft);
        assert!(!canonical.is_empty());
        preview.draft_materials = false;
        preview
            .update(&session, source, 2, Some(1), &load, &|| false)
            .unwrap();
        let finished = &preview.accepted.as_ref().unwrap().scene;
        assert!(finished.manifest.asset_byte_count > 0);
        assert_eq!(collision(finished), canonical);
        preview.draft_materials = true;
        preview
            .update(&session, source, 3, Some(2), &load, &|| false)
            .unwrap();
        let draft = &preview.accepted.as_ref().unwrap().scene;
        assert_eq!(draft.manifest.asset_byte_count, 0);
        assert_eq!(collision(draft), canonical);
    }

    #[test]
    fn draft_keeps_catalog_glass_translucent_without_baking_maps() {
        use superspec_types::material::AlphaMode;
        let source = r#"<architecture version="1" id="glass-preview">
            <box id="base" width="1" depth="1" height="0.25"/>
            <visual-item id="gallery" src="@standard/window/courtyard-window.geometry.json" parameters='{"bayCount":1}'/>
        </architecture>"#;
        let load = |name: &str| Err(format!("Draft unexpectedly requested {name}"));
        let session = Session::default();
        let mut preview = Preview {
            draft_materials: true,
            ..Preview::default()
        };
        preview
            .update(&session, source, 1, None, &load, &|| false)
            .unwrap();
        let draft = &preview.accepted.as_ref().unwrap().scene;
        assert_eq!(draft.manifest.asset_byte_count, 0);
        let colliders = draft
            .manifest
            .meshes
            .iter()
            .filter(|mesh| draft.manifest.colliders.contains(&mesh.id))
            .map(|mesh| mesh.object_id.as_str())
            .collect::<Vec<_>>();
        assert_eq!(colliders, ["base"]);
        let glazing = draft
            .manifest
            .meshes
            .iter()
            .find(|mesh| mesh.id.contains("/glazing/"))
            .unwrap();
        let material = draft
            .manifest
            .materials
            .iter()
            .find(|material| glazing.material.as_deref() == Some(material.id.as_str()))
            .unwrap();
        assert_eq!(material.alpha_mode, Some(AlphaMode::Blend));
        assert_eq!(material.double_sided, Some(true));
        assert!((material.opacity.unwrap() - 0.16).abs() < 1e-9);
    }

    #[test]
    fn lava_lamp_placements_choose_stable_wax_and_respect_explicit_options() {
        let lamps = (0..24)
            .map(|index| format!(r#"<visual-item id="lamp-{index}" src="@standard/tokyo-y2k/furniture/lava-lamp.geometry.json" position="{index} 0 0"/>"#))
            .collect::<String>();
        let fixed = |id, phase| {
            format!(
                r#"<visual-item id="{id}" src="@standard/tokyo-y2k/furniture/lava-lamp.geometry.json" parameters='{{"palette":"ruby","motion":"twin","phase":"{phase}"}}'/>"#
            )
        };
        let source = format!(
            r#"<architecture version="1" id="wax-spawn">{lamps}{}{}</architecture>"#,
            fixed("first", "start"),
            fixed("staggered", "half")
        );
        let session = Session::default();
        let load = |id: &str| match id {
            "@standard/tokyo-y2k/furniture/lava-lamp-body.glb" => Ok(include_bytes!(
                "../studiospec/assets/tokyo-y2k/furniture/lava-lamp-body.glb"
            )
            .to_vec()),
            "@standard/tokyo-y2k/furniture/lava-lamp-distance.glb" => Ok(include_bytes!(
                "../studiospec/assets/tokyo-y2k/furniture/lava-lamp-distance.glb"
            )
            .to_vec()),
            _ => Err(format!("Unexpected asset {id}")),
        };
        let wax = |source: &str, revision| {
            let scene = session
                .compile_draft(source, revision, &load, &|| false)
                .unwrap();
            scene
                .manifest
                .meshes
                .iter()
                .filter_map(|mesh| {
                    let material = scene.manifest.materials.iter().find(|material| {
                        // The wax is the lamp's emissive, textured material.
                        material.emissive_factor.is_some()
                            && material.texture.is_some()
                            && mesh.material.as_deref() == Some(material.id.as_str())
                    })?;
                    let uv = scene.uvs[mesh.vertex_start as usize * 2 + 1];
                    Some((
                        mesh.object_id.clone(),
                        (
                            material.emissive_factor.unwrap(),
                            material.texture.clone().unwrap(),
                            uv,
                        ),
                    ))
                })
                .collect::<std::collections::BTreeMap<_, _>>()
        };
        let initial = wax(&source, 1);
        assert_eq!(initial.len(), 26);
        assert_eq!(
            initial
                .values()
                .map(|value| &value.1)
                .collect::<std::collections::BTreeSet<_>>()
                .len(),
            3
        );
        assert!(
            initial
                .values()
                .map(|value| value.0.map(f64::to_bits))
                .collect::<std::collections::BTreeSet<_>>()
                .len()
                > 8
        );
        assert_eq!(
            initial
                .values()
                .map(|value| value.2.to_bits())
                .collect::<std::collections::BTreeSet<_>>()
                .len(),
            4
        );
        assert_eq!(
            initial,
            wax(
                &source.replace("position=\"0 0 0\"", "position=\"31 0 0\""),
                2
            )
        );
        assert_eq!(initial["first"].0, initial["staggered"].0);
        assert_eq!(initial["first"].1, initial["staggered"].1);
        assert!(((initial["first"].2 - initial["staggered"].2).abs() - 0.5).abs() < 1e-5);
    }

    #[test]
    fn retained_catalog_items_match_fresh_after_move_resize_and_revision_restart() {
        let session = Session::default();
        // Catalog images by their short name, and every other catalog asset by its key.
        let load = |id: &str| {
            let image =
                superspec_catalog::image_name(id).map(|file| format!("@standard/images/{file}"));
            let asset = superspec_catalog::asset(image.as_deref().unwrap_or(id))
                .ok_or_else(|| id.to_string())?;
            std::fs::read(
                std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("src")
                    .join(asset.source),
            )
            .map_err(|e| e.to_string())
        };
        for (revision, x, width) in [(7, 0, 1), (8, 2, 1), (9, 2, 2), (2, 4, 1)] {
            let aml = format!(
                r#"<architecture version="1" id="study"><visual-item id="post" src="@standard/concrete/circular-pillar.geometry.json" position="{x} 0 0" parameters='{{ "radius": {width} }}'/></architecture>"#
            );
            let retained = session.compile(&aml, revision, &load).unwrap();
            assert_eq!(
                retained.packet(),
                crate::compile_with_assets(&aml, revision, &load)
                    .unwrap()
                    .packet()
            );
        }
    }

    #[test]
    fn formatting_rename_and_recovery_match_independent_compilation() {
        let original = r#"<architecture version="1" id="one"><material id="m" texture="grain.png"/><group id="g"><box id="box" material="m" width="2" depth="1" height="1"/></group></architecture>"#;
        let edited = original
            .replace(r#"id="one""#, r#"name="香港 🌿" id="different""#)
            .replace("<group", "\r\n<!-- 🌿 -->\n  <group");
        let session = Session::default();
        let mut preview = Preview::default();
        let png = |red| {
            encode(&Image {
                width: 1,
                height: 1,
                rgba: vec![red, 24, 36, 255],
                mime: "image/png",
            })
            .unwrap()
        };
        let load = |_: &str| Ok(png(12));
        preview
            .update(&session, original, 1, None, &load, &|| false)
            .unwrap();
        assert!(
            preview
                .update(&session, "<", 2, Some(1), &load, &|| false)
                .is_err()
        );
        assert!(
            preview
                .update(
                    &session,
                    &edited,
                    3,
                    Some(1),
                    &|_| Err("missing".into()),
                    &|| false
                )
                .is_err()
        );
        assert_eq!(preview.revision(), Some(1));
        let update = preview
            .update(&session, &edited, 4, Some(1), &load, &|| false)
            .unwrap();
        assert_eq!(header(&update)["retainedScene"], true);
        assert_eq!(
            preview.accepted.as_ref().unwrap().scene.packet(),
            crate::compile_with_assets(&edited, 4, &load)
                .unwrap()
                .packet()
        );
        let recolored = |_: &str| Ok(png(54));
        let update = preview
            .update(&session, &edited, 5, Some(4), &recolored, &|| false)
            .unwrap();
        assert!(header(&update).get("retainedScene").is_none());
        assert_eq!(
            preview.accepted.as_ref().unwrap().scene.packet(),
            crate::compile_with_assets(&edited, 5, &recolored)
                .unwrap()
                .packet()
        );
        let moved = edited.replace(r#"width="2""#, r#"width="1""#);
        let update = preview
            .update(&session, &moved, 6, Some(5), &recolored, &|| false)
            .unwrap();
        assert!(header(&update).get("retainedScene").is_none());
        let replacement = preview
            .update(&session, &moved, 7, Some(1), &recolored, &|| false)
            .unwrap();
        assert!(header(&replacement)["baseRevision"].is_null());
    }
}
