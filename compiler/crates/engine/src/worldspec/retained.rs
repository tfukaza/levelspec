//! The retained Draft scene.
//!
//! A top-level element that nothing else names, and that names nothing else, is a part of its
//! own: its build reads its subtree, the declarations and the assets it asks for. Everything
//! else is one more part, built as a whole. An edit rebuilds the parts whose inputs changed,
//! moves the source ranges of the others, and joins all of them into the scene a host receives.
//! What is true only of the joined scene (the architectural review, identity clashes, budgets)
//! is decided on the joined scene; where that cannot be done the document is built whole.
//!
//! The parts stay the authority after joining: the joined scene is a tail (materials, images,
//! batches, context and findings) beside the parts' own geometry, which is not copied. A host
//! sends each part as a chunk ([`superspec_model::updates::chunks`]) and flattens only when it
//! needs one scene ([`Draft::into_scene`]).
//!
//! The whole-scene passes (the joined architecture context and the review that reads it) can
//! wait: a build asked to defer them leaves the tail's findings and context out
//! ([`Draft::Parts`] `settling`) and keeps what they need ([`Pending`]) until [`settle`]
//! runs them, or the next build drops it. Everything that can fail the joined scene is still
//! decided in the build, so a settle only reports findings.
use super::shipped::{compile_target, selected_theme};
use crate::{
    Scene, Session,
    assets::image_admission::ImageInfo,
    construction::{
        build::{self, PhysicalLayer},
        standard::office_asset,
    },
    source::PreparedDocument,
    studiospec::assembly::{self, Part, Visual},
};
use std::{
    cell::RefCell,
    collections::{BTreeMap, HashMap, HashSet},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use superspec_aml::architecture::{Document, Node, Value};
use superspec_model::{
    Mesh,
    architecture::{Context, Object},
    review::Finding,
    updates::chunks::Settled,
};
use superspec_types::diagnostic::{Diagnostic, SourceLocation};

/// Elements whose build reads the scene around them by position, not by name: with one of
/// these anywhere, no element is known to stand alone.
const SCENE_READERS: &[&str] = &[
    "building",
    "water",
    "clearance",
    "shared-edge",
    "enclosure",
    "retaining-wall",
    "terrain",
    "grade",
    "zone",
    "room",
    "volume",
];
/// Metadata that reads only the elements it names.
const NAMING_METADATA: &[&str] = &[
    "marker",
    "player",
    "light",
    "sky",
    "reference",
    "review-suppression",
    "route",
    "link",
    "no-spawn-los",
    "assembly-lod",
];

/// A compact Draft scene: built whole, or kept as parts beside the tail that joins them.
pub(crate) enum Draft {
    Whole(Scene),
    /// The tail holds everything but the parts' geometry and the records of their meshes
    /// ([`superspec_model::composition::join_without_geometry`]). Each part has its key (the
    /// element's identity, or [`REST`] for the remainder), the serial of its build, and its
    /// scene, in scene order: the remainder, then each independent element in document order.
    Parts {
        tail: Scene,
        parts: Vec<(String, u64, Arc<Scene>)>,
        /// The tail's findings and context are left out until [`settle`] supplies them.
        settling: bool,
    },
}

/// The key of the part that holds everything that does not stand alone. An element that stands
/// alone has an identity, which is never empty.
pub(crate) const REST: &str = "";

impl Draft {
    /// The scene as one: the tail with each part's geometry appended in order, which is what
    /// joining the parts whole gives.
    pub(crate) fn into_scene(self) -> Scene {
        match self {
            Self::Whole(scene) => scene,
            Self::Parts {
                mut tail,
                parts,
                settling,
            } => {
                assert!(!settling, "a settling scene is flattened only once settled");
                for (_, _, part) in &parts {
                    superspec_model::composition::append_part_geometry(&mut tail, part);
                }
                tail
            }
        }
    }
}

/// Names every part build of every session, so a host's record of a part never matches a build
/// it did not receive.
static SERIALS: AtomicU64 = AtomicU64::new(0);

/// The parts of the last scene built, with what each was built from.
#[derive(Default)]
pub(crate) struct Store {
    settings: String,
    root: Option<Node>,
    declarations: BTreeMap<String, Node>,
    rest: Option<Kept>,
    chunks: HashMap<String, Kept>,
    assets: Assets,
    reviewed: Option<Reviewed>,
    /// What the whole-scene passes of the last build need, when it deferred them.
    pending: Option<Pending>,
}

/// The whole-scene passes a build deferred: its document, which elements stood alone, and its
/// parts in scene order (the rest first) with their physical layers and builds.
struct Pending {
    revision: u32,
    document: Document,
    alone: Vec<bool>,
    parts: Vec<(Arc<Scene>, PhysicalLayer, u64)>,
}

struct Kept {
    elements: Vec<Node>,
    metadata: Vec<Node>,
    /// The assets the build asked for, with the version each returned.
    reads: Vec<(String, u64)>,
    /// Shared with the host while it encodes the update; held only here otherwise.
    scene: Arc<Scene>,
    layer: PhysicalLayer,
    /// Names this build of the part and no other.
    serial: u64,
}

/// The review of the joined physical layers of the parts named by `parts`.
struct Reviewed {
    parts: Vec<u64>,
    findings: Vec<Finding>,
    diagnostics: Vec<Diagnostic>,
}

/// What each asset name last returned. A version names one answer.
#[derive(Default)]
struct Assets {
    known: HashMap<String, (Result<Vec<u8>, String>, u64)>,
    /// Names asked for in the build in progress. The host is asked once per build and name.
    checked: HashSet<String>,
    versions: u64,
}

impl Assets {
    fn read(
        &mut self,
        name: &str,
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    ) -> &(Result<Vec<u8>, String>, u64) {
        if self.checked.insert(name.to_owned()) {
            let now = assets(name);
            if self.known.get(name).is_none_or(|(known, _)| *known != now) {
                self.versions += 1;
                self.known.insert(name.to_owned(), (now, self.versions));
            }
        }
        &self.known[name]
    }
}

/// Equal but for where they were written.
fn same(a: &Node, b: &Node) -> bool {
    a.kind == b.kind
        && a.id == b.id
        && a.attributes == b.attributes
        && a.children.len() == b.children.len()
        && a.children.iter().zip(&b.children).all(|(a, b)| same(a, b))
}

fn same_all(a: &[Node], b: &[Node]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b))
}

/// Where each node of `old` was written, and where the node it became in `new` is.
fn moves(old: &Node, new: &Node, pairs: &mut Vec<(SourceLocation, SourceLocation)>) {
    pairs.push((old.source.clone(), new.source.clone()));
    for (old, new) in old.children.iter().zip(&new.children) {
        moves(old, new, pairs);
    }
}

fn bare(root: &Node) -> Node {
    Node {
        kind: root.kind.clone(),
        id: root.id.clone(),
        source: root.source.clone(),
        attributes: root.attributes.clone(),
        children: vec![],
    }
}

/// The root as the parts' builds read it. Its title is only the scene's displayed metadata (as
/// the preview's metadata edit holds), which the tail takes from the document itself. Its
/// identity stays: a build reads it (a floor's profiles are resolved under it).
fn keyed_root(root: &Node) -> Node {
    let mut root = bare(root);
    root.attributes.remove("name");
    root
}

/// The identities an attribute value may name. An identity may hold `/` and `:`, which also
/// join identities into paths and scoped names, so every run of a word's segments is one: the
/// word itself, and each stretch of it that starts and ends at such a joint.
fn names(value: &str, mut each: impl FnMut(&str)) {
    for word in value.split(|c: char| c.is_whitespace() || ",;\"'{}[]()=".contains(c)) {
        let joints: Vec<usize> = word.match_indices(['/', ':']).map(|(at, _)| at).collect();
        let starts = std::iter::once(0).chain(joints.iter().map(|at| at + 1));
        for start in starts {
            let ends = joints.iter().copied().chain([word.len()]);
            for end in ends.filter(|end| *end > start) {
                each(&word[start..end]);
            }
        }
    }
}

fn visit<'a>(node: &'a Node, each: &mut impl FnMut(&'a Node)) {
    each(node);
    for child in &node.children {
        visit(child, each);
    }
}

/// Which top-level elements stand alone: a plaza floor or a plant that no other node names,
/// and that names no other element.
fn independent(document: &Document) -> Vec<bool> {
    let none = vec![false; document.elements.len()];
    let candidate = |node: &Node| {
        matches!(node.kind.as_str(), "floor" | "foliage")
            && node.children.is_empty()
            && !node.id.is_empty()
    };
    if !document.elements.iter().any(candidate)
        || document
            .metadata
            .iter()
            .any(|node| !NAMING_METADATA.contains(&node.kind.as_str()))
    {
        return none;
    }
    let mut readers = false;
    let mut elements = HashSet::new();
    let mut named = HashMap::<&str, usize>::new();
    let count = |node: &'_ Node, named: &mut HashMap<&str, usize>| {
        for value in node.attributes.values() {
            if let Value::Text(text) = value {
                names(text, |name| {
                    if let Some(count) = named.get_mut(name) {
                        *count += 1;
                    }
                });
            }
        }
    };
    for node in document.elements.iter().filter(|node| candidate(node)) {
        named.insert(&node.id, 0);
    }
    for node in &document.elements {
        visit(node, &mut |node| {
            readers |= SCENE_READERS.contains(&node.kind.as_str())
                || node.attributes.contains_key("subtheme")
                || node.kind == "wall" && node.boolean("span-floors", false);
            elements.insert(node.id.as_str());
        });
    }
    for node in document.declarations.values() {
        visit(node, &mut |node| {
            readers |= SCENE_READERS.contains(&node.kind.as_str())
                || node.attributes.contains_key("subtheme")
                || node.kind == "wall" && node.boolean("span-floors", false);
        });
    }
    if readers {
        return none;
    }
    for node in document
        .elements
        .iter()
        .chain(document.declarations.values())
        .chain(&document.metadata)
    {
        visit(node, &mut |node| count(node, &mut named));
    }
    count(&document.root, &mut named);
    document
        .elements
        .iter()
        .map(|node| {
            if !candidate(node) {
                return false;
            }
            // A candidate has no children, so what it names is in its own attributes.
            let mut own = 0;
            let mut others = false;
            for value in node.attributes.values() {
                if let Value::Text(text) = value {
                    names(text, |name| {
                        own += usize::from(name == node.id);
                        others |= name != node.id && elements.contains(name);
                    });
                }
            }
            !others && named[node.id.as_str()] == own
        })
        .collect()
}

/// What a build reads besides its document.
pub(crate) struct Inputs<'a> {
    pub(crate) revision: u32,
    pub(crate) assets: &'a dyn Fn(&str) -> Result<Vec<u8>, String>,
    pub(crate) validate_image: &'a dyn Fn(&[u8]) -> Result<ImageInfo, String>,
    pub(crate) catalog: &'a Mutex<Session>,
    pub(crate) material_profile: crate::authoring::Profile,
    pub(crate) cancelled: &'a (dyn Fn() -> bool + Sync),
    pub(crate) observe: &'a dyn Fn(&str),
    /// Leave the whole-scene passes to [`settle`].
    pub(crate) defer: bool,
}

/// Compiles a compact Draft scene from the parts `session` keeps of the last one.
pub(super) fn compile(
    session: &Session,
    settings: String,
    source: &str,
    inputs: &Inputs<'_>,
) -> Result<Draft, Diagnostic> {
    let whole = || {
        compile_target(
            &[],
            source,
            inputs.revision,
            inputs.assets,
            Visual::DraftLocal,
            inputs.validate_image,
            Some(inputs.catalog),
            inputs.material_profile,
            inputs.cancelled,
            false,
            inputs.observe,
        )
        .map(Draft::Whole)
    };
    (inputs.observe)("parse-resolve");
    let document = crate::source::prepare(source, superspec_profiles::default_registry())?.document;
    session.producer_states.with(
        || Mutex::new(Store::default()),
        |store| {
            let mut store = store
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let alone = independent(&document);
            if !alone.contains(&true) {
                store.forget();
                return whole();
            }
            match store.build(&settings, document, &alone, inputs)? {
                Some(draft) => Ok(draft),
                None => whole(),
            }
        },
    )
}

impl Kept {
    /// Moves the source ranges of an unchanged part to where its nodes are now written.
    /// `shared` holds the moves of the root and of every declaration. False when the part
    /// names a range that is none of its nodes', which leaves it unusable.
    fn relocate(
        &mut self,
        shared: &[(SourceLocation, SourceLocation)],
        elements: &[&Node],
        metadata: &[Node],
    ) -> Option<bool> {
        let mut pairs = Vec::new();
        for (old, new) in self.elements.iter().zip(elements) {
            moves(old, new, &mut pairs);
        }
        for (old, new) in self.metadata.iter().zip(metadata) {
            moves(old, new, &mut pairs);
        }
        if shared.iter().chain(&pairs).all(|(old, new)| old == new) {
            return Some(false);
        }
        let known: HashMap<usize, &(SourceLocation, SourceLocation)> = shared
            .iter()
            .chain(&pairs)
            .map(|pair| (pair.0.offset, pair))
            .collect();
        Arc::make_mut(&mut self.scene)
            .manifest
            .visit_sources_mut(|location| {
                // Generated records can have a synthetic origin without an authored range.
                if location.end.is_none()
                    && (location.line, location.column, location.offset) == (1, 1, 0)
                {
                    return Ok(());
                }
                match known.get(&location.offset) {
                    Some((old, new)) if old == location => {
                        location.clone_from(new);
                        Ok(())
                    }
                    _ => Err(()),
                }
            })
            .ok()?;
        self.elements = elements.iter().map(|node| (*node).clone()).collect();
        self.metadata = metadata.to_vec();
        Some(true)
    }
}

impl Store {
    fn forget(&mut self) {
        self.rest = None;
        self.chunks.clear();
        self.reviewed = None;
        self.root = None;
        self.pending = None;
    }

    /// The scene of the document from its parts, or None when it has to be built whole.
    fn build(
        &mut self,
        settings: &str,
        document: Document,
        alone: &[bool],
        inputs: &Inputs<'_>,
    ) -> Result<Option<Draft>, Diagnostic> {
        (inputs.observe)("chunk-keys");
        // The deferred passes of the last build share its parts; dropping them first lets a
        // kept part move its sources in place.
        self.pending = None;
        let document = &document;
        let root = keyed_root(&document.root);
        let mut shared = Vec::new();
        let declared = |known: &BTreeMap<String, Node>| {
            known.len() == document.declarations.len()
                && known
                    .iter()
                    .zip(&document.declarations)
                    .all(|((a, old), (b, new))| a == b && same(old, new))
        };
        if self.settings == settings
            && self.root.as_ref().is_some_and(|old| same(old, &root))
            && declared(&self.declarations)
        {
            moves(self.root.as_ref().expect("compared"), &root, &mut shared);
            for (old, new) in self
                .declarations
                .values()
                .zip(document.declarations.values())
            {
                moves(old, new, &mut shared);
            }
        } else {
            self.forget();
            self.settings = settings.to_owned();
        }
        self.root = Some(root);
        self.declarations.clone_from(&document.declarations);
        self.assets.checked.clear();
        let chunks: Vec<&Node> = document
            .elements
            .iter()
            .zip(alone)
            .filter(|(_, alone)| **alone)
            .map(|(node, _)| node)
            .collect();
        let rest: Vec<&Node> = document
            .elements
            .iter()
            .zip(alone)
            .filter(|(_, alone)| !**alone)
            .map(|(node, _)| node)
            .collect();
        // Every part kept is either still current, and moved to this document's ranges, or gone.
        let mut moved = false;
        let mut old = std::mem::take(&mut self.chunks);
        for node in &chunks {
            if let Some(mut kept) = old.remove(&node.id)
                && same(&kept.elements[0], node)
                && self.current(&kept.reads, inputs.assets)
                && let Some(shifted) = kept.relocate(&shared, std::slice::from_ref(node), &[])
            {
                moved |= shifted;
                self.chunks.insert(node.id.clone(), kept);
            }
        }
        drop(old);
        if let Some(mut kept) = self.rest.take()
            && kept.elements.len() == rest.len()
            && kept
                .elements
                .iter()
                .zip(&rest)
                .all(|(old, new)| same(old, new))
            && same_all(&kept.metadata, &document.metadata)
            && self.current(&kept.reads, inputs.assets)
            && let Some(shifted) = kept.relocate(&shared, &rest, &document.metadata)
        {
            moved |= shifted;
            self.rest = Some(kept);
        }
        if moved {
            self.reviewed = None;
        }
        for node in &chunks {
            if self.chunks.contains_key(&node.id) {
                continue;
            }
            let Some((kept, part)) = self.part(document, &[node], false, inputs)? else {
                return Ok(None);
            };
            // Lighting is the rest's. No plaza or plant makes lights today; one that did
            // could not stand alone.
            if part.lights {
                return Ok(None);
            }
            self.chunks.insert(node.id.clone(), kept);
        }
        if self.rest.is_none() {
            let Some((kept, _)) = self.part(document, &rest, true, inputs)? else {
                return Ok(None);
            };
            self.rest = Some(kept);
        }
        // Every asset a kept part read was asked for in this build; the others have no reader.
        let Assets { known, checked, .. } = &mut self.assets;
        known.retain(|name, _| checked.contains(name));
        (inputs.observe)("chunk-composition");
        let Ok(mut scene) = self.join(document, alone, inputs.revision, inputs.observe) else {
            return Ok(None);
        };
        let ordered: Vec<(&str, &Kept)> =
            std::iter::once((REST, self.rest.as_ref().expect("joined")))
                .chain(
                    document
                        .elements
                        .iter()
                        .zip(alone)
                        .filter(|(_, alone)| **alone)
                        .map(|(node, _)| (node.id.as_str(), &self.chunks[&node.id])),
                )
                .collect();
        // An invalid review acknowledgment fails the document whether or not it is reviewed now.
        if crate::review::acknowledgments(
            ordered
                .iter()
                .filter_map(|(_, part)| part.scene.manifest.architecture.as_ref())
                .flat_map(|context| &context.metadata),
        )
        .is_err()
        {
            return Ok(None);
        }
        let parts = ordered
            .iter()
            .map(|(key, part)| ((*key).to_owned(), part.serial, part.scene.clone()))
            .collect();
        let pending = Pending {
            revision: inputs.revision,
            document: document.clone(),
            alone: alone.to_vec(),
            parts: ordered
                .iter()
                .map(|(_, part)| (part.scene.clone(), part.layer, part.serial))
                .collect(),
        };
        drop(ordered);
        // A scene that did not succeed carries its diagnostics in one piece, settled.
        let settling = inputs.defer && scene.manifest.success;
        if settling {
            self.pending = Some(pending);
        } else {
            match pending.run(&mut self.reviewed, inputs.cancelled, inputs.observe) {
                Ok(settled) => fill(&mut scene, settled),
                Err(error) if error.code == "CANCELLED" => return Err(error),
                Err(_) => return Ok(None),
            }
        }
        (inputs.observe)("complete");
        let draft = Draft::Parts {
            tail: scene,
            parts,
            settling,
        };
        Ok(Some(match draft {
            Draft::Parts { ref tail, .. } if !tail.manifest.success => {
                Draft::Whole(draft.into_scene())
            }
            draft => draft,
        }))
    }

    /// Runs the whole-scene passes the last build deferred, if its parts are `serials` (in scene
    /// order): None when another build has started since, or the parts are not these.
    fn settle(
        &mut self,
        serials: &[u64],
        cancelled: &(dyn Fn() -> bool + Sync),
        observe: &dyn Fn(&str),
    ) -> Result<Option<Settled>, Diagnostic> {
        // The passes of another build stay for that build's own settle.
        let ours = self.pending.as_ref().is_some_and(|pending| {
            pending
                .parts
                .iter()
                .map(|(_, _, serial)| *serial)
                .eq(serials.iter().copied())
        });
        let Some(pending) = self.pending.take_if(|_| ours) else {
            return Ok(None);
        };
        match pending.run(&mut self.reviewed, cancelled, observe) {
            Ok(settled) => Ok(Some(settled)),
            Err(error) => {
                // A cancelled settle can run again while no other build has started.
                if error.code == "CANCELLED" {
                    self.pending = Some(pending);
                }
                Err(error)
            }
        }
    }

    /// Whether every asset a part read still returns what it returned then. Asking again
    /// also tells the host that this build depends on the asset.
    fn current(
        &mut self,
        reads: &[(String, u64)],
        assets: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    ) -> bool {
        // Every read is asked for, so the host's record of this build's inputs is complete.
        reads.iter().fold(true, |current, (name, version)| {
            (self.assets.read(name, assets).1 == *version) & current
        })
    }

    /// Builds one part: the given elements with every declaration, and for the rest of the
    /// document its metadata too. None when the part fails, which the whole build reports.
    fn part(
        &mut self,
        document: &Document,
        elements: &[&Node],
        rest: bool,
        inputs: &Inputs<'_>,
    ) -> Result<Option<(Kept, Part)>, Diagnostic> {
        let mut root = bare(&document.root);
        if rest {
            // The rest keeps the root's view of every node that is not a part of its own.
            let own: HashSet<&str> = elements.iter().map(|node| node.id.as_str()).collect();
            let apart: HashSet<&str> = document
                .elements
                .iter()
                .map(|node| node.id.as_str())
                .filter(|id| !own.contains(id))
                .collect();
            root.children = document
                .root
                .children
                .iter()
                .filter(|node| !apart.contains(node.id.as_str()))
                .cloned()
                .collect();
        }
        let metadata = if rest {
            document.metadata.clone()
        } else {
            vec![]
        };
        let prepared = PreparedDocument {
            document: Document {
                root,
                declarations: document.declarations.clone(),
                elements: elements.iter().map(|node| (*node).clone()).collect(),
                metadata: metadata.clone(),
            },
        };
        let reads = RefCell::new(BTreeMap::<String, u64>::new());
        let table = RefCell::new(&mut self.assets);
        let read = |name: &str| {
            let mut table = table.borrow_mut();
            let (now, version) = table.read(name, inputs.assets);
            reads.borrow_mut().insert(name.to_owned(), *version);
            now.clone()
        };
        // A catalog output kept from an earlier part of this build is answered without asking
        // for its assets again; the memo names them, and this part depends on them as well.
        let memo = inputs
            .catalog
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .item_memo
            .clone();
        let open = || {
            memo.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
        };
        open().start_reading();
        let mut part = Part::default();
        let built = selected_theme(&prepared.document.root).and_then(|mut theme| {
            let office = office_asset(&prepared.document.root);
            assembly::compile_prepared(
                &[],
                prepared,
                inputs.revision,
                &read,
                Visual::DraftLocal,
                inputs.validate_image,
                inputs.cancelled,
                false,
                inputs.observe,
                &mut theme,
                Some(office),
                Some(inputs.catalog),
                inputs.material_profile,
                Some(&mut part),
            )
        });
        let through = open().finish_reading();
        let scene = match built {
            Ok(scene) => scene,
            Err(error) if error.code == "CANCELLED" => return Err(error),
            Err(_) => return Ok(None),
        };
        let mut reads = reads.into_inner();
        for name in through {
            let version = self.assets.read(&name, inputs.assets).1;
            reads.insert(name, version);
        }
        Ok(Some((
            Kept {
                elements: elements.iter().map(|node| (*node).clone()).collect(),
                metadata,
                reads: reads.into_iter().collect(),
                scene: Arc::new(scene),
                layer: part.layer,
                serial: SERIALS.fetch_add(1, Ordering::Relaxed) + 1,
            },
            part,
        )))
    }

    /// Joins the parts into the tail of the whole document's scene: everything but their
    /// geometry, with the rest first and then each independent element in document order.
    /// Source context is in document order throughout.
    fn join(
        &self,
        document: &Document,
        alone: &[bool],
        revision: u32,
        observe: &dyn Fn(&str),
    ) -> Result<Scene, String> {
        let rest = self.rest.as_ref().ok_or("No scene remainder.")?;
        let chunks: Vec<&Kept> = document
            .elements
            .iter()
            .zip(alone)
            .filter(|(_, alone)| **alone)
            .map(|(node, _)| self.chunks.get(&node.id).ok_or("A scene part is missing."))
            .collect::<Result<_, _>>()?;
        let parts: Vec<&Kept> = std::iter::once(rest)
            .chain(chunks.iter().copied())
            .collect();
        within_budgets(&parts.iter().map(|part| part.layer).collect::<Vec<_>>())?;
        let scenes: Vec<&Scene> = parts.iter().map(|part| &*part.scene).collect();
        let base = &rest.scene.manifest;
        let mut scene =
            superspec_model::composition::join_without_geometry(revision, base.compiler, &scenes)?;
        observe("chunk-sections");
        within_composed_allowance(&scenes, &scene)?;
        if scene.image_pixels() > crate::MAX_SCENE_IMAGE_PIXELS as u64 {
            return Err("The parts exceed the image budget of the whole scene.".into());
        }
        let manifest = &mut scene.manifest;
        // The parts' builds do not read the title (see `keyed_root`), so both come from the document.
        manifest.id.clone_from(&document.root.id);
        manifest.name = document.root.string("name", &document.root.id);
        manifest.success = parts.iter().all(|part| part.scene.manifest.success);
        manifest.geometry_validation = base.geometry_validation;
        manifest.navigation_validation = base.navigation_validation;
        manifest.validation.clone_from(&base.validation);
        manifest.lighting.clone_from(&base.lighting);
        manifest.style.clone_from(&base.style);
        let mut contexts = Vec::with_capacity(parts.len());
        for part in &parts {
            let from = &part.scene.manifest;
            manifest
                .diagnostics
                .extend(from.diagnostics.iter().cloned());
            manifest.sign_plans.extend(from.sign_plans.iter().cloned());
            manifest
                .ground_plans
                .extend(from.ground_plans.iter().cloned());
            manifest.openings.extend(from.openings.iter().cloned());
            manifest.render_visibility.extend(
                from.render_visibility
                    .iter()
                    .map(|(id, tier)| (id.clone(), *tier)),
            );
            if let Some(world) = &from.game_objects {
                let joined =
                    manifest
                        .game_objects
                        .get_or_insert_with(|| superspec_model::prefab::World {
                            format: world.format,
                            version: world.version,
                            prefabs: BTreeMap::new(),
                            placements: vec![],
                        });
                joined
                    .prefabs
                    .extend(world.prefabs.iter().map(|(k, v)| (k.clone(), v.clone())));
                joined.placements.extend(world.placements.iter().cloned());
            }
            contexts.push(from.architecture.as_ref().ok_or("A part has no context.")?);
        }
        // The context itself is joined by the whole-scene passes; its order decides here what
        // could fail the joined scene, and where the game objects go.
        let layout = layout(document, alone, &contexts)?;
        let position: HashMap<&str, usize> = layout
            .objects
            .iter()
            .enumerate()
            .filter(|(_, object)| !object.id.is_empty())
            .map(|(index, object)| (object.id.as_str(), index))
            .collect();
        if position.len() != layout.objects.iter().filter(|o| !o.id.is_empty()).count()
            || layout
                .declarations
                .keys()
                .copied()
                .chain(document.metadata.iter().map(|node| node.id.as_str()))
                .any(|id| position.contains_key(id))
        {
            return Err("Parts repeat a source identity.".into());
        }
        if let Some(world) = &mut manifest.game_objects {
            world.placements.sort_by_key(|placement| {
                position
                    .get(placement.id.as_str())
                    .copied()
                    .unwrap_or(usize::MAX)
            });
        }
        Ok(scene)
    }
}

/// Whether parts built apart fit together in the budgets a whole build shares between all of its
/// elements ([`crate::budgets`]). Each sum is exactly what the whole build counts, or more, and
/// is checked as the whole build checks it, so the parts never pass where the whole would fail.
/// A refusal builds the document whole, which reports the true diagnostic.
fn within_budgets(layers: &[PhysicalLayer]) -> Result<(), &'static str> {
    let limits = crate::budgets::limits();
    let sum = |count: fn(&PhysicalLayer) -> usize| {
        layers.iter().map(count).fold(0usize, usize::saturating_add)
    };
    // The physical layer is checked before each triangle it takes: while lowering, and again
    // as the rendered structure is appended, when it holds the most.
    let positions = [sum(|l| l.lowered_positions), sum(|l| l.vertices * 3)];
    let indices = [sum(|l| l.lowered_indices), sum(|l| l.indices)];
    if positions
        .iter()
        .any(|count| count.saturating_add(9) > limits.physical_positions)
        || indices
            .iter()
            .any(|count| count.saturating_add(3) > limits.physical_indices)
    {
        return Err("The parts exceed the physical geometry budget of the whole scene.");
    }
    if sum(|l| l.generated_triangles) > limits.generated_triangles {
        return Err("The parts exceed the triangle budget of the whole scene.");
    }
    if sum(|l| l.elements) > limits.expanded_elements {
        return Err("The parts exceed the element budget of the whole scene.");
    }
    // A triangle that looks for coplanar candidates looks among every authored triangle of the
    // scene. Another part's never splits it (a candidate splits only inside a shared boolean,
    // which is one element's), but each costs work.
    let authored = sum(|l| l.authored);
    let painting = layers.iter().fold(sum(|l| l.paint_work), |work, layer| {
        work.saturating_add(
            layer
                .paint_searches
                .saturating_mul(authored - layer.authored),
        )
    });
    if painting > limits.paint_work {
        return Err("The parts exceed the face painting budget of the whole scene.");
    }
    Ok(())
}

/// Whether a whole build could compose what the parts hold. `join_without_geometry` measures
/// the joined scene, where a batch mesh the parts share is stored once. A whole build checks the
/// allowance as it appends each piece: what it holds so far, which is never more than the joined
/// scene, plus the piece as it stands, before its shared meshes are found. A piece is part of one
/// part, so the largest part's batches bound it, and the parts are joined only within that margin.
fn within_composed_allowance(parts: &[&Scene], joined: &Scene) -> Result<(), &'static str> {
    use superspec_types::limits::{MAX_WORLD_INDICES, MAX_WORLD_VERTICES};
    let held = joined.batches.counts();
    let plain = |count: fn(&Scene) -> usize| parts.iter().map(|part| count(part)).sum::<usize>();
    let largest = |count: fn(&Scene) -> usize| parts.iter().map(|part| count(part)).max();
    let vertices = plain(|part| part.positions.len() / 3)
        + held.vertices
        + largest(|part| part.batches.counts().vertices).unwrap_or(0);
    let indices = plain(|part| part.indices.len())
        + held.indices
        + largest(|part| part.batches.counts().indices).unwrap_or(0);
    if vertices > MAX_WORLD_VERTICES || indices > MAX_WORLD_INDICES {
        return Err("The parts come within a piece of the composed scene's geometry allowance.");
    }
    Ok(())
}

/// Puts the whole-scene passes' findings and context into a scene joined without them.
fn fill(scene: &mut Scene, settled: Settled) {
    scene.manifest.diagnostics = settled.diagnostics;
    scene.manifest.reviews = settled.reviews;
    scene.manifest.architecture = settled.architecture;
}

impl Pending {
    /// The whole-scene passes: the joined context, and the review of the joined physical layers
    /// as a whole build reviews its own. Findings are kept while no part's layer changes.
    fn run(
        &self,
        reviewed: &mut Option<Reviewed>,
        cancelled: &(dyn Fn() -> bool + Sync),
        observe: &dyn Fn(&str),
    ) -> Result<Settled, Diagnostic> {
        // A newer edit may already wait: it settles instead.
        if cancelled() {
            return Err(self
                .document
                .root
                .fail("CANCELLED", "Compilation cancelled."));
        }
        observe("architecture-context");
        let contexts: Vec<&Context> = self
            .parts
            .iter()
            .map(|(scene, ..)| scene.manifest.architecture.as_ref())
            .collect::<Option<_>>()
            .ok_or_else(|| {
                self.document
                    .root
                    .fail("AML_INTERNAL", "A part has no context.")
            })?;
        let context = layout(&self.document, &self.alone, &contexts)
            .map_err(|message| self.document.root.fail("AML_INTERNAL", message))?
            .context(&contexts);
        let mut diagnostics: Vec<Diagnostic> = self
            .parts
            .iter()
            .flat_map(|(scene, ..)| scene.manifest.diagnostics.iter().cloned())
            .collect();
        let mut serials: Vec<u64> = self.parts.iter().map(|(.., serial)| *serial).collect();
        serials.sort_unstable();
        if let Some(kept) = reviewed.as_ref().filter(|r| r.parts == serials) {
            diagnostics.extend(kept.diagnostics.iter().cloned());
            return Ok(Settled {
                diagnostics,
                reviews: kept.findings.clone(),
                architecture: Some(context),
            });
        }
        observe("architectural-review");
        let (context, findings, found) = review(
            self.revision,
            &self.parts,
            context,
            &self.document.root,
            cancelled,
        )?;
        diagnostics.extend(found.iter().cloned());
        *reviewed = Some(Reviewed {
            parts: serials,
            findings: findings.clone(),
            diagnostics: found,
        });
        Ok(Settled {
            diagnostics,
            reviews: findings,
            architecture: Some(context),
        })
    }
}

/// Reviews the joined physical layers of `parts` as a whole build reviews its own: collision
/// meshes, then structure, each in source order. Returns the context and the findings.
fn review(
    revision: u32,
    parts: &[(Arc<Scene>, PhysicalLayer, u64)],
    context: Context,
    root: &Node,
    cancelled: &(dyn Fn() -> bool + Sync),
) -> Result<(Context, Vec<Finding>, Vec<Diagnostic>), Diagnostic> {
    let position: HashMap<&str, usize> = context
        .objects
        .iter()
        .enumerate()
        .map(|(index, object)| (object.id.as_str(), index))
        .collect();
    let mut order = Vec::new();
    for (index, (scene, layer, _)) in parts.iter().enumerate() {
        let manifest = &scene.manifest;
        let colliders: HashSet<&str> = manifest.colliders[..layer.colliders]
            .iter()
            .map(String::as_str)
            .collect();
        for (at, mesh) in manifest.meshes[..layer.meshes].iter().enumerate() {
            order.push((
                !colliders.contains(mesh.id.as_str()),
                position
                    .get(mesh.object_id.as_str())
                    .copied()
                    .unwrap_or(usize::MAX),
                index,
                at,
            ));
        }
    }
    order.sort_unstable();
    let mut view = Scene::empty(revision, parts[0].0.manifest.compiler);
    for (render, _, part, at) in order {
        let from = &parts[part].0;
        let mesh = &from.manifest.meshes[at];
        let vertices = mesh.vertex_start * 3..(mesh.vertex_start + mesh.vertex_count) * 3;
        if !render {
            view.manifest.colliders.push(mesh.id.clone());
        }
        view.manifest.meshes.push(Mesh {
            vertex_start: view.positions.len() / 3,
            index_start: view.indices.len(),
            ..mesh.clone()
        });
        view.positions.extend_from_slice(&from.positions[vertices]);
        view.indices.extend_from_slice(
            &from.indices[mesh.index_start..mesh.index_start + mesh.index_count],
        );
    }
    drop(position);
    view.manifest.vertex_count = view.positions.len() / 3;
    view.manifest.index_count = view.indices.len();
    view.manifest.architecture = Some(context);
    build::review(&mut view, root, cancelled)?;
    let context = view
        .manifest
        .architecture
        .take()
        .expect("reviewed with its context");
    Ok((context, view.manifest.reviews, view.manifest.diagnostics))
}

/// The order of the joined context: its objects in document order, as one resolution of the
/// whole document lists them, and each declaration once. Nothing is copied.
struct Layout<'a> {
    objects: Vec<&'a Object>,
    declarations: BTreeMap<&'a str, &'a Node>,
}

impl Layout<'_> {
    /// The source context of the whole document from its parts' (the rest's first).
    fn context(self, parts: &[&Context]) -> Context {
        let rest = parts[0];
        let position: HashMap<&str, usize> = self
            .objects
            .iter()
            .enumerate()
            .map(|(index, object)| (object.id.as_str(), index))
            .collect();
        let place = |id: &str| position.get(id).copied().unwrap_or(usize::MAX);
        let mut floors: Vec<_> = parts
            .iter()
            .flat_map(|part| part.floors.iter().cloned())
            .collect();
        floors.sort_by_key(|floor| place(&floor.id));
        let mut joined = Context {
            metadata: vec![],
            item_parameters: BTreeMap::new(),
            declarations: self.declarations.into_values().cloned().collect(),
            floors,
            water: rest.water.clone(),
            water_obstacles: rest.water_obstacles.clone(),
            connections: rest.connections.clone(),
            connection_obstructions: rest.connection_obstructions.clone(),
            volumes: vec![],
            objects: vec![],
        };
        for part in parts {
            joined.metadata.extend(part.metadata.iter().cloned());
            joined.volumes.extend(part.volumes.iter().cloned());
            joined.item_parameters.extend(
                part.item_parameters
                    .iter()
                    .map(|(id, values)| (id.clone(), values.clone())),
            );
        }
        drop(position);
        joined.objects = self.objects.into_iter().cloned().collect();
        joined
    }
}

/// The layout of the whole document's context from its parts' (the rest's first).
fn layout<'a>(
    document: &Document,
    alone: &[bool],
    parts: &[&'a Context],
) -> Result<Layout<'a>, String> {
    let (rest, chunks) = parts.split_first().ok_or("No scene remainder.")?;
    // The rest's objects are runs, one per top-level element in order. An object written
    // inside an element starts or continues that element's run; one written elsewhere (in a
    // definition its element instances, say) continues the run it follows.
    let written: Vec<_> = document
        .elements
        .iter()
        .zip(alone)
        .filter(|(_, alone)| !**alone)
        .map(|(node, _)| node.source.offset..node.source.end.unwrap_or(node.source.offset))
        .collect();
    let mut runs = vec![0..0; written.len()];
    let mut element = None;
    for (index, object) in rest.objects.iter().enumerate() {
        let at = object.source.offset;
        let found = written
            .partition_point(|range| range.start <= at)
            .checked_sub(1)
            .filter(|found| written[*found].contains(&at));
        if found.is_some_and(|found| element.is_some_and(|element| found < element)) {
            return Err("The scene remainder's objects are not in document order.".into());
        }
        element = found.or(element);
        let run = &mut runs[element.ok_or("An object of the scene remainder has no element.")?];
        if run.start == run.end {
            run.start = index;
        }
        run.end = index + 1;
    }
    let mut objects = Vec::with_capacity(parts.iter().map(|part| part.objects.len()).sum());
    let (mut runs, mut chunk) = (runs.into_iter(), chunks.iter());
    for alone in alone {
        if *alone {
            let part = chunk.next().ok_or("A scene part is missing.")?;
            objects.extend(part.objects.iter());
        } else {
            let run = runs.next().ok_or("A scene part is missing.")?;
            objects.extend(rest.objects[run].iter());
        }
    }
    // A declaration that several elements generate is the first element's in a whole build.
    let mut declarations = BTreeMap::<&str, &Node>::new();
    for node in parts.iter().flat_map(|part| &part.declarations) {
        match declarations.entry(node.id.as_str()) {
            std::collections::btree_map::Entry::Vacant(entry) => {
                entry.insert(node);
            }
            std::collections::btree_map::Entry::Occupied(mut entry) => {
                if !same(entry.get(), node) {
                    return Err(format!("Parts declare {} differently.", node.id));
                }
                if node.source.offset < entry.get().source.offset {
                    entry.insert(node);
                }
            }
        }
    }
    Ok(Layout {
        objects,
        declarations,
    })
}

/// Runs the whole-scene passes the session's last compact Draft build deferred, if its parts are
/// `serials` in scene order (what a host's chunked base names). None when there is nothing to
/// settle for those parts.
pub(super) fn settle(
    session: &Session,
    serials: &[u64],
    cancelled: &(dyn Fn() -> bool + Sync),
    observe: &dyn Fn(&str),
) -> Result<Option<Settled>, Diagnostic> {
    session.producer_states.with(
        || Mutex::new(Store::default()),
        |store| {
            store
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .settle(serials, cancelled, observe)
        },
    )
}

#[cfg(test)]
mod tests;
