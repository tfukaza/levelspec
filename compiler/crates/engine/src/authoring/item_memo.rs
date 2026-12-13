//! Whole outputs of Draft item requests, kept across the builds of one world session.
//!
//! A world build asks for the same item again on every edit. The geometry store spares its mesh
//! construction, but the request is still parsed and prepared to learn its geometry key. An
//! unchanged request whose asset reads return the same bytes is answered here instead.
use super::{Output, Request};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    hash::{DefaultHasher, Hash, Hasher},
    sync::Arc,
};
use superspec_model::{Scene, instances::Model};

use crate::treespec::grass::{DensityMask, GrassSite};

/// Outputs of earlier builds leave once the outputs retained exceed this; those of the
/// build in progress stay, since the next edit asks for every one of them again.
#[cfg(not(target_arch = "wasm32"))]
const BUDGET: usize = 256 * 1024 * 1024;
#[cfg(target_arch = "wasm32")]
const BUDGET: usize = 64 * 1024 * 1024;

/// The bytes of scene pieces and grass models kept by default. A piece leaves, least recently
/// used first, once the pieces retained exceed it; those of the build in progress stay.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) const PIECE_BUDGET: usize = 256 * 1024 * 1024;
#[cfg(target_arch = "wasm32")]
pub(crate) const PIECE_BUDGET: usize = 64 * 1024 * 1024;

/// What the memo answered since its session started, and what it holds now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemStats {
    /// Grass placements answered with the model built for the same site and definition.
    pub grass_hits: u64,
    pub grass_misses: u64,
    /// Foliage placements drawn on their own, answered with their earlier scene piece.
    pub plant_hits: u64,
    pub plant_misses: u64,
    /// Row groups of one species, answered with their earlier scene piece.
    pub row_hits: u64,
    pub row_misses: u64,
    /// Catalog item placements answered with their earlier scene piece.
    pub placed_hits: u64,
    pub placed_misses: u64,
    /// Estimated bytes of kept pieces copied into the scenes being built.
    pub appended_bytes: u64,
    /// Pieces that left to keep the retained pieces within their budget.
    pub evicted: u64,
    /// Pieces and grass models held now, and their estimated bytes.
    pub pieces: u64,
    pub piece_bytes: u64,
}

impl ItemStats {
    /// The counters of two memos together.
    pub fn plus(self, other: Self) -> Self {
        Self {
            grass_hits: self.grass_hits + other.grass_hits,
            grass_misses: self.grass_misses + other.grass_misses,
            plant_hits: self.plant_hits + other.plant_hits,
            plant_misses: self.plant_misses + other.plant_misses,
            row_hits: self.row_hits + other.row_hits,
            row_misses: self.row_misses + other.row_misses,
            placed_hits: self.placed_hits + other.placed_hits,
            placed_misses: self.placed_misses + other.placed_misses,
            appended_bytes: self.appended_bytes + other.appended_bytes,
            evicted: self.evicted + other.evicted,
            pieces: self.pieces + other.pieces,
            piece_bytes: self.piece_bytes + other.piece_bytes,
        }
    }
}

pub(crate) struct ItemMemo {
    /// Counts world builds. Nothing is kept before the first: other hosts do not promise that
    /// an asset keeps its bytes between requests.
    build: u64,
    assets: BTreeMap<String, Asset>,
    versions: u64,
    entries: HashMap<u64, Vec<Entry>>,
    serials: u64,
    /// The session settings the kept outputs were built under.
    settings: String,
    /// Meshes of kept outputs by content, so placements of one item share one copy.
    meshes: HashMap<u64, Vec<std::sync::Weak<superspec_model::instances::LocalMesh>>>,
    /// Scene pieces of placements and grass models, kept for later builds within `budget`.
    pieces: HashMap<PieceKey, Piece>,
    /// The estimated bytes the pieces keep alive: their own, and each allocation they share once.
    piece_bytes: usize,
    /// Allocations pieces share (meshes, images), by address: how many pieces hold each, and
    /// its bytes. A piece holds what it counts here, so an address names one allocation.
    held: HashMap<usize, (usize, usize)>,
    /// Pieces the build in progress used, which are never dropped.
    pinned: usize,
    budget: usize,
    bytes: usize,
    /// The assets read by each request being built, innermost last.
    reading: Vec<BTreeSet<String>>,
    stats: ItemStats,
}

impl Default for ItemMemo {
    fn default() -> Self {
        Self {
            build: 0,
            assets: BTreeMap::new(),
            versions: 0,
            entries: HashMap::new(),
            serials: 0,
            settings: String::new(),
            meshes: HashMap::new(),
            pieces: HashMap::new(),
            piece_bytes: 0,
            held: HashMap::new(),
            pinned: 0,
            budget: PIECE_BUDGET,
            bytes: 0,
            reading: Vec::new(),
            stats: ItemStats::default(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum PieceKey {
    /// One placement of the kept output a serial names.
    Placed(u64, String),
    /// A foliage placement, or the first row of a row group, by its owner.
    Plant(String),
    /// The grass model of a foliage placement, by its owner.
    Grass(String),
}

enum Kept {
    Placed(Placed),
    /// The plant model and pose the piece was made of.
    Plant(Arc<Model>, Vec<u64>, Placed),
    Grass(Box<Grass>),
}

struct Piece {
    kept: Kept,
    /// What the piece keeps alive.
    footprint: Footprint,
    /// The last build that used the piece. Pieces of the build in progress are never dropped.
    used: u64,
}

/// What a grass model is a function of: its source name and definition, and the site.
struct Grass {
    key: String,
    definition: String,
    site: GrassSite,
    model: Arc<Model>,
}

/// Whether two sites are the same bit for bit, so that a model built for one serves the other.
fn same_site(a: &GrassSite, b: &GrassSite) -> bool {
    fn same(a: &[f64], b: &[f64]) -> bool {
        a.len() == b.len() && a.iter().zip(b).all(|(a, b)| a.to_bits() == b.to_bits())
    }
    a.ground.indices == b.ground.indices
        && same(
            a.ground.positions.as_flattened(),
            b.ground.positions.as_flattened(),
        )
        && match (&a.mask, &b.mask) {
            (DensityMask::Uniform, DensityMask::Uniform) => true,
            (DensityMask::Polygon { points: a }, DensityMask::Polygon { points: b }) => {
                same(a.as_flattened(), b.as_flattened())
            }
            (
                DensityMask::Field {
                    origin,
                    cell,
                    columns,
                    rows,
                    values,
                },
                DensityMask::Field {
                    origin: origin_b,
                    cell: cell_b,
                    columns: columns_b,
                    rows: rows_b,
                    values: values_b,
                },
            ) => {
                same(origin, origin_b)
                    && cell.to_bits() == cell_b.to_bits()
                    && (columns, rows) == (columns_b, rows_b)
                    && same(values, values_b)
            }
            _ => false,
        }
}

/// The estimated bytes a piece keeps alive: its own, and allocations other pieces may hold too.
#[derive(Default)]
struct Footprint {
    own: usize,
    /// Address and bytes of each shared allocation, once.
    shared: Vec<(usize, usize)>,
}

impl Footprint {
    fn scene(mut self, scene: &Scene) -> Self {
        self.own += scene_bytes(scene);
        self.shared
            .extend(scene.local_placements.values().map(|placement| {
                (
                    Arc::as_ptr(&placement.mesh).addr(),
                    mesh_bytes(&placement.mesh),
                )
            }));
        self
    }

    fn model(mut self, model: &Model) -> Self {
        self.own += 1024
            + model.instances.len() * 512
            + model
                .batches
                .iter()
                .map(|batch| 512 + batch.placements.len() * 80)
                .sum::<usize>()
            + model.tree_transport.len() * 256;
        self.shared.extend(
            model
                .meshes
                .values()
                .map(|mesh| (Arc::as_ptr(mesh).addr(), mesh_bytes(mesh))),
        );
        self.shared.extend(
            model
                .images
                .values()
                .map(|image| (image.bytes.as_ptr().addr(), image.bytes.len())),
        );
        self
    }

    fn own(mut self, bytes: usize) -> Self {
        self.own += bytes;
        self
    }
}

/// An estimate of the bytes a scene piece holds and copies when it is appended, besides the
/// local meshes it shares.
pub(crate) fn scene_bytes(scene: &Scene) -> usize {
    let counts = scene.batches.counts();
    4 * (scene.positions.len()
        + scene.normals.len()
        + scene.uvs.len()
        + scene.colors.len()
        + scene.indices.len())
        + scene.asset_bytes.len()
        + 4 * (counts.vertices * 11
            + counts.indices
            + counts.instances * 10
            + counts.values * 4
            + counts.tints * 3
            + counts.attributes)
        + 256
            * (1 + scene.manifest.meshes.len()
                + scene.manifest.batches.len()
                + scene.local_placements.len()
                + scene.tree_transport.len())
}

/// The bytes a name last returned. A version names one content, so an entry holds versions
/// in place of the bytes it read.
struct Asset {
    bytes: Option<Arc<[u8]>>,
    version: u64,
    checked: u64,
}

/// One placement's part of a world scene, as built from a kept output. The scene is shared
/// with the memo: a build appends it without copying it out first.
#[derive(Clone)]
pub(crate) struct Placed {
    pub(crate) scene: Arc<Scene>,
    /// The lighting receiver the placement gave its host.
    pub(crate) receiver: Option<superspec_types::bake::BakeReceiver>,
    /// Where the placement was authored when the scene was built.
    pub(crate) source: superspec_types::diagnostic::SourceLocation,
}

struct Entry {
    /// Names this output for as long as it is kept, and no other output afterwards.
    serial: u64,
    key: Vec<u8>,
    reads: Vec<(String, u64)>,
    model: Model,
    metadata: serde_json::Value,
    bytes: usize,
    used: u64,
}

fn bucket(key: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    key.hash(&mut hasher);
    hasher.finish()
}

fn mesh_bytes(mesh: &superspec_model::instances::LocalMesh) -> usize {
    mesh.positions.len() * 88
        + mesh.tangents.len() * 32
        + mesh.indices.len() * 4
        + mesh
            .vertex_attributes
            .values()
            .map(|input| input.values.len() * 4)
            .sum::<usize>()
}

struct HashWriter<'a>(&'a mut sha2::Sha256);
impl std::io::Write for HashWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        sha2::Digest::update(self.0, bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl ItemMemo {
    /// Starts a world build: every asset is compared once more, on its first use.
    pub(crate) fn begin(&mut self, settings: String) {
        self.settings(settings);
        self.build += 1;
        self.pinned = 0;
        self.reading.clear();
        self.evict();
    }

    /// The counters since the session started, and the pieces held now.
    pub(crate) fn stats(&self) -> ItemStats {
        ItemStats {
            pieces: self.pieces.len() as u64,
            piece_bytes: self.piece_bytes as u64,
            ..self.stats
        }
    }

    /// Keeps at most `bytes` of scene pieces and grass models, beyond those of the build in
    /// progress.
    pub(crate) fn set_piece_budget(&mut self, bytes: usize) {
        self.budget = bytes;
        self.evict();
    }

    /// Drops the least recently used pieces no build in progress uses until the rest fit.
    fn evict(&mut self) {
        // Pieces the build in progress used stay, so with no other the scan finds nothing.
        if self.piece_bytes <= self.budget || self.pinned == self.pieces.len() {
            return;
        }
        let build = self.build;
        let mut unpinned: Vec<(u64, PieceKey)> = self
            .pieces
            .iter()
            .filter(|(_, piece)| piece.used < build)
            .map(|(key, piece)| (piece.used, key.clone()))
            .collect();
        unpinned.sort_unstable_by_key(|(used, _)| std::cmp::Reverse(*used));
        while self.piece_bytes > self.budget {
            let Some((_, key)) = unpinned.pop() else {
                break;
            };
            if self.remove(&key) {
                self.stats.evicted += 1;
            }
        }
    }

    /// Counts what a piece keeps alive: its own bytes, and each shared allocation no other
    /// piece holds yet.
    fn hold(&mut self, footprint: &mut Footprint) {
        footprint.shared.sort_unstable();
        footprint.shared.dedup();
        self.piece_bytes += footprint.own;
        for &(address, bytes) in &footprint.shared {
            let (count, _) = self.held.entry(address).or_insert((0, bytes));
            *count += 1;
            if *count == 1 {
                self.piece_bytes += bytes;
            }
        }
    }

    fn release(&mut self, footprint: &Footprint) {
        self.piece_bytes -= footprint.own;
        for (address, _) in &footprint.shared {
            if let Some((count, bytes)) = self.held.get_mut(address) {
                *count -= 1;
                if *count == 0 {
                    self.piece_bytes -= *bytes;
                    self.held.remove(address);
                }
            }
        }
    }

    fn remove(&mut self, key: &PieceKey) -> bool {
        let Some(piece) = self.pieces.remove(key) else {
            return false;
        };
        if piece.used == self.build {
            self.pinned -= 1;
        }
        self.release(&piece.footprint);
        true
    }

    /// Drops the pieces of the kept output `serial` names, which has left.
    fn remove_placed(&mut self, serial: u64) {
        let keys: Vec<PieceKey> = self
            .pieces
            .keys()
            .filter(|key| matches!(key, PieceKey::Placed(kept, _) if *kept == serial))
            .cloned()
            .collect();
        for key in keys {
            self.remove(&key);
        }
    }

    fn insert(&mut self, key: PieceKey, kept: Kept, mut footprint: Footprint) {
        // The new piece is held before the one it replaces is released, so what both hold
        // stays counted once.
        self.hold(&mut footprint);
        let piece = Piece {
            kept,
            footprint,
            used: self.build,
        };
        match self.pieces.insert(key, piece) {
            Some(old) => {
                if old.used != self.build {
                    self.pinned += 1;
                }
                self.release(&old.footprint);
            }
            None => self.pinned += 1,
        }
        self.evict();
    }

    /// Marks a piece used by the build in progress and counts the bytes its append copies.
    fn hit(&mut self, key: &PieceKey) -> Option<&Kept> {
        let piece = self.pieces.get_mut(key)?;
        if piece.used != self.build {
            piece.used = self.build;
            self.pinned += 1;
        }
        if let Kept::Placed(placed) | Kept::Plant(_, _, placed) = &piece.kept {
            self.stats.appended_bytes += scene_bytes(&placed.scene) as u64;
        }
        Some(&piece.kept)
    }

    /// Forgets every output built under other session settings.
    pub(crate) fn settings(&mut self, settings: String) {
        if self.settings != settings {
            self.entries.clear();
            self.pieces.clear();
            self.piece_bytes = 0;
            self.held.clear();
            self.pinned = 0;
            self.bytes = 0;
            self.settings = settings;
        }
    }

    /// The identity of a request this memo answers, covering every field its output reads.
    pub(crate) fn key(&self, request: &Request) -> Option<Vec<u8>> {
        if self.build == 0
            || request.kind != "geometry-draft"
            || !request.page_contexts.is_empty()
            || !request.part_edges.is_empty()
        {
            return None;
        }
        use sha2::Digest;
        let mut hash = sha2::Sha256::new();
        serde_json::to_writer(HashWriter(&mut hash), request).ok()?;
        hash.update([u8::from(request.fit_texel_density)]);
        Some(hash.finalize().to_vec())
    }

    /// Whether `name` has yet to be compared in this build. The caller then reads it
    /// without holding the memo, since the read may be recorded by an enclosing request.
    pub(crate) fn unchecked(&self, name: &str) -> bool {
        self.assets
            .get(name)
            .is_none_or(|asset| asset.checked != self.build)
    }

    /// Records what `name` returns in this build.
    pub(crate) fn observe(&mut self, name: &str, now: Option<Arc<[u8]>>) {
        let known = self.assets.get(name);
        let same = known.is_some_and(|asset| match (&asset.bytes, &now) {
            (None, None) => true,
            (Some(before), Some(now)) => Arc::ptr_eq(before, now) || before[..] == now[..],
            _ => false,
        });
        let version = match known {
            Some(asset) if same => asset.version,
            _ => {
                self.versions += 1;
                self.versions
            }
        };
        self.assets.insert(
            name.to_owned(),
            Asset {
                bytes: now,
                version,
                checked: self.build,
            },
        );
    }

    fn version(&self, name: &str) -> Option<u64> {
        self.assets
            .get(name)
            .filter(|asset| asset.checked == self.build)
            .map(|asset| asset.version)
    }

    fn position(&self, key: &[u8]) -> Option<(u64, usize)> {
        let bucket = bucket(key);
        let index = self
            .entries
            .get(&bucket)?
            .iter()
            .position(|e| e.key == key)?;
        Some((bucket, index))
    }

    /// The assets a kept output read, for the caller to observe before [`Self::find`].
    pub(crate) fn reads(&self, key: &[u8]) -> Option<Vec<String>> {
        let (bucket, index) = self.position(key)?;
        Some(
            self.entries[&bucket][index]
                .reads
                .iter()
                .map(|(name, _)| name.clone())
                .collect(),
        )
    }

    pub(crate) fn find(&mut self, key: &[u8]) -> Option<Output> {
        let (bucket, index) = self.current(key)?;
        let entry = &self.entries[&bucket][index];
        Some(Output {
            model: entry.model.clone(),
            metadata: entry.metadata.clone(),
        })
    }

    /// Names the kept output of `key` once its reads are known to be current, as
    /// [`Self::find`] does without copying the output.
    pub(crate) fn touch(&mut self, key: &[u8]) -> Option<u64> {
        let (bucket, index) = self.current(key)?;
        Some(self.entries[&bucket][index].serial)
    }

    fn current(&mut self, key: &[u8]) -> Option<(u64, usize)> {
        let (bucket, index) = self.position(key)?;
        let entry = &self.entries[&bucket][index];
        if entry
            .reads
            .iter()
            .any(|(name, version)| self.version(name) != Some(*version))
        {
            let gone = self.entries.get_mut(&bucket)?.swap_remove(index);
            self.bytes -= gone.bytes;
            self.remove_placed(gone.serial);
            return None;
        }
        // A request built around this one depends on the same reads.
        if let Some(outer) = self.reading.last_mut() {
            outer.extend(entry.reads.iter().map(|(name, _)| name.clone()));
        }
        self.entries.get_mut(&bucket)?[index].used = self.build;
        Some((bucket, index))
    }

    /// Names the kept output that answered `request` in this build, for [`Self::placed`].
    pub(crate) fn stamp(&self, request: &Request) -> Option<u64> {
        let (bucket, index) = self.position(&self.key(request)?)?;
        let entry = &self.entries[&bucket][index];
        (entry.used == self.build).then_some(entry.serial)
    }

    /// The scene an earlier build made of one placement of the output `stamp` names.
    pub(crate) fn placed(&mut self, stamp: u64, placement: &str) -> Option<Placed> {
        let found = match self.hit(&PieceKey::Placed(stamp, placement.to_owned())) {
            Some(Kept::Placed(placed)) => Some(placed.clone()),
            _ => None,
        };
        self.placed_found(found.is_some());
        found
    }

    /// Counts a catalog placement answered from a kept piece, or built again.
    pub(crate) fn placed_found(&mut self, found: bool) {
        if found {
            self.stats.placed_hits += 1;
        } else {
            self.stats.placed_misses += 1;
        }
    }

    pub(crate) fn keep_placed(
        &mut self,
        stamp: u64,
        placement: &str,
        scene: Arc<Scene>,
        receiver: Option<superspec_types::bake::BakeReceiver>,
        source: superspec_types::diagnostic::SourceLocation,
    ) {
        let bytes = Footprint::default().scene(&scene);
        self.insert(
            PieceKey::Placed(stamp, placement.to_owned()),
            Kept::Placed(Placed {
                scene,
                receiver,
                source,
            }),
            bytes,
        );
    }

    /// The scene an earlier build made of the foliage placement `owner`, when it placed the
    /// same plant model in the same `pose`. `rows` says the piece is a row group's.
    pub(crate) fn plant(
        &mut self,
        owner: &str,
        model: &Arc<Model>,
        pose: &[u64],
        rows: bool,
    ) -> Option<Placed> {
        let key = PieceKey::Plant(owner.to_owned());
        let same = self.build > 0
            && matches!(
                self.pieces.get(&key).map(|piece| &piece.kept),
                Some(Kept::Plant(kept, known, _)) if Arc::ptr_eq(kept, model) && known == pose
            );
        let found = match same.then(|| self.hit(&key)).flatten() {
            Some(Kept::Plant(_, _, placed)) => Some(placed.clone()),
            _ => None,
        };
        let (hits, misses) = if rows {
            (&mut self.stats.row_hits, &mut self.stats.row_misses)
        } else {
            (&mut self.stats.plant_hits, &mut self.stats.plant_misses)
        };
        *if found.is_some() { hits } else { misses } += 1;
        found
    }

    pub(crate) fn keep_plant(
        &mut self,
        owner: &str,
        model: Arc<Model>,
        pose: Vec<u64>,
        scene: Arc<Scene>,
        receiver: Option<superspec_types::bake::BakeReceiver>,
        source: superspec_types::diagnostic::SourceLocation,
    ) {
        if self.build == 0 {
            return;
        }
        // The piece keeps its plant model alive as well as its scene.
        let bytes = Footprint::default()
            .scene(&scene)
            .model(&model)
            .own(pose.len() * 8);
        let placed = Placed {
            scene,
            receiver,
            source,
        };
        self.insert(
            PieceKey::Plant(owner.to_owned()),
            Kept::Plant(model, pose, placed),
            bytes,
        );
    }

    /// The grass model an earlier build made for the foliage placement `owner` from the same
    /// source `key`, `definition` and `site`, compared bit for bit.
    pub(crate) fn grass(
        &mut self,
        owner: &str,
        key: &str,
        definition: &str,
        site: &GrassSite,
    ) -> Option<Arc<Model>> {
        let index = PieceKey::Grass(owner.to_owned());
        let same = self.build > 0
            && matches!(
                self.pieces.get(&index).map(|piece| &piece.kept),
                Some(Kept::Grass(grass))
                    if grass.key == key && grass.definition == definition && same_site(&grass.site, site)
            );
        let found = match same.then(|| self.hit(&index)).flatten() {
            Some(Kept::Grass(grass)) => Some(grass.model.clone()),
            _ => None,
        };
        if found.is_some() {
            self.stats.grass_hits += 1;
        } else {
            self.stats.grass_misses += 1;
        }
        found
    }

    pub(crate) fn keep_grass(
        &mut self,
        owner: &str,
        key: &str,
        definition: &str,
        site: GrassSite,
        model: Arc<Model>,
    ) {
        if self.build == 0 {
            return;
        }
        let bytes = Footprint::default().model(&model).own(
            definition.len() + site.ground.positions.len() * 24 + site.ground.indices.len() * 4,
        );
        self.insert(
            PieceKey::Grass(owner.to_owned()),
            Kept::Grass(Box::new(Grass {
                key: key.to_owned(),
                definition: definition.to_owned(),
                site,
                model,
            })),
            bytes,
        );
    }

    pub(crate) fn start_reading(&mut self) {
        self.reading.push(BTreeSet::new());
    }

    pub(crate) fn read(&mut self, name: &str) {
        if let Some(reads) = self.reading.last_mut()
            && !reads.contains(name)
        {
            reads.insert(name.to_owned());
        }
    }

    /// Ends the innermost request, returning the assets it read.
    pub(crate) fn finish_reading(&mut self) -> BTreeSet<String> {
        let reads = self.reading.pop().unwrap_or_default();
        if let Some(outer) = self.reading.last_mut() {
            outer.extend(reads.iter().cloned());
        }
        reads
    }

    /// The kept mesh with the content of `mesh`, which becomes that mesh when there is none.
    fn shared(
        &mut self,
        mesh: &Arc<superspec_model::instances::LocalMesh>,
    ) -> (Arc<superspec_model::instances::LocalMesh>, bool) {
        let mut hasher = DefaultHasher::new();
        mesh.indices.hash(&mut hasher);
        for stream in [
            mesh.positions.as_flattened(),
            mesh.normals.as_flattened(),
            mesh.uvs.as_flattened(),
        ] {
            stream.len().hash(&mut hasher);
            for value in stream {
                value.to_bits().hash(&mut hasher);
            }
        }
        let known = self.meshes.entry(hasher.finish()).or_default();
        known.retain(|kept| kept.strong_count() > 0);
        if let Some(kept) = known
            .iter()
            .filter_map(std::sync::Weak::upgrade)
            .find(|kept| Arc::ptr_eq(kept, mesh) || **kept == **mesh)
        {
            return (kept, false);
        }
        known.push(Arc::downgrade(mesh));
        (mesh.clone(), true)
    }

    /// Keeps an output with the observed versions of the assets it read.
    pub(crate) fn keep(&mut self, key: Vec<u8>, reads: BTreeSet<String>, output: &Output) {
        let mut model = output.model.clone();
        let mut bytes = key.len() + 1024 + model.instances.len() * 512;
        bytes += model
            .images
            .values()
            .map(|image| image.bytes.len())
            .sum::<usize>();
        for mesh in model.meshes.values_mut() {
            let (shared, new) = self.shared(mesh);
            if new {
                bytes += mesh_bytes(&shared);
            }
            *mesh = shared;
        }
        let Some(reads) = reads
            .into_iter()
            .map(|name| self.version(&name).map(|version| (name, version)))
            .collect::<Option<Vec<_>>>()
            .filter(|_| bytes <= BUDGET)
        else {
            return;
        };
        let build = self.build;
        while self.bytes + bytes > BUDGET {
            let Some((bucket, index, freed)) = self
                .entries
                .iter()
                .flat_map(|(bucket, entries)| {
                    entries
                        .iter()
                        .enumerate()
                        .map(move |(index, entry)| (*bucket, index, entry))
                })
                .filter(|(_, _, entry)| entry.used < build)
                .min_by_key(|(_, _, entry)| entry.used)
                .map(|(bucket, index, entry)| (bucket, index, entry.bytes))
            else {
                break;
            };
            let gone = self.entries.get_mut(&bucket).unwrap().swap_remove(index);
            self.bytes -= freed;
            self.remove_placed(gone.serial);
        }
        self.bytes += bytes;
        self.serials += 1;
        self.entries.entry(bucket(&key)).or_default().push(Entry {
            serial: self.serials,
            key,
            reads,
            model,
            metadata: output.metadata.clone(),
            bytes,
            used: build,
        });
    }

    pub(crate) fn clear(&mut self) {
        let (budget, stats) = (self.budget, self.stats);
        *self = Self {
            budget,
            stats,
            ..Self::default()
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::treespec::grass::GroundMesh;
    use superspec_types::diagnostic::SourceLocation;

    fn site(corner: f64) -> GrassSite {
        GrassSite {
            ground: GroundMesh {
                positions: vec![[0., 0., 0.], [corner, 0., 0.], [corner, 2., 0.]],
                indices: vec![0, 1, 2],
            },
            mask: DensityMask::Polygon {
                points: vec![[0., 0.], [corner, 0.], [corner, 2.]],
            },
        }
    }

    fn piece(vertices: usize) -> Arc<Scene> {
        let mut scene = Scene::empty(1, "item-memo-test");
        scene.positions = vec![0.; vertices * 3];
        Arc::new(scene)
    }

    fn keep(memo: &mut ItemMemo, owner: &str, model: &Arc<Model>, vertices: usize) {
        let at = SourceLocation {
            line: 1,
            column: 1,
            offset: 0,
            end: None,
        };
        memo.keep_plant(owner, model.clone(), vec![1], piece(vertices), None, at);
    }

    #[test]
    fn a_grass_site_one_ulp_away_is_built_again() {
        let mut memo = ItemMemo::default();
        memo.begin(String::new());
        let model = Arc::new(Model::default());
        assert!(
            memo.grass("lawn", "a.grass.json", "{}", &site(3.))
                .is_none()
        );
        memo.keep_grass("lawn", "a.grass.json", "{}", site(3.), model.clone());
        memo.begin(String::new());
        let found = memo.grass("lawn", "a.grass.json", "{}", &site(3.)).unwrap();
        assert!(Arc::ptr_eq(&found, &model));
        assert!(
            memo.grass("lawn", "a.grass.json", "{}", &site(3f64.next_up()))
                .is_none()
        );
        assert!(
            memo.grass("lawn", "a.grass.json", "{ }", &site(3.))
                .is_none()
        );
        assert!(
            memo.grass("lawn", "b.grass.json", "{}", &site(3.))
                .is_none()
        );
        assert!(
            memo.grass("verge", "a.grass.json", "{}", &site(3.))
                .is_none()
        );
        let mut signed = site(3.);
        signed.ground.positions[0][2] = -0.;
        assert!(memo.grass("lawn", "a.grass.json", "{}", &signed).is_none());
        let stats = memo.stats();
        assert!(stats.grass_hits >= 1 && stats.grass_misses >= 5);
    }

    #[test]
    fn eviction_keeps_the_pieces_of_the_build_in_progress() {
        let mut memo = ItemMemo::default();
        let model = Arc::new(Model::default());
        memo.begin(String::new());
        keep(&mut memo, "a", &model, 100);
        memo.begin(String::new());
        keep(&mut memo, "b", &model, 100);
        memo.begin(String::new());
        assert!(memo.plant("a", &model, &[1], false).is_some());
        // Over budget: b leaves, and a stays because this build used it.
        memo.set_piece_budget(1);
        assert!(memo.plant("b", &model, &[1], false).is_none(), "b left.");
        assert!(memo.plant("a", &model, &[1], false).is_some());
        // A piece kept while every other is pinned leaves nothing to drop.
        keep(&mut memo, "c", &model, 100);
        keep(&mut memo, "d", &model, 100);
        assert_eq!(memo.stats().pieces, 3, "a, c and d are this build's.");
        let evicted = memo.stats().evicted;
        // The next build starts with none pinned, so the budget applies at once.
        memo.begin(String::new());
        assert_eq!(memo.stats().pieces, 0);
        assert_eq!(memo.stats().piece_bytes, 0);
        assert_eq!(memo.stats().evicted, evicted + 3);
    }

    #[test]
    fn pieces_count_a_shared_model_once() {
        let mut memo = ItemMemo::default();
        let model = Arc::new(Model {
            meshes: [(
                "leaf".to_owned(),
                Arc::new(superspec_model::instances::LocalMesh {
                    positions: vec![[0.; 3]; 1000],
                    normals: vec![],
                    uvs: vec![],
                    colors: vec![],
                    indices: vec![],
                    tangents: vec![],
                    vertex_attributes: Default::default(),
                }),
            )]
            .into(),
            ..Default::default()
        });
        memo.begin(String::new());
        keep(&mut memo, "a", &model, 1);
        let one = memo.stats().piece_bytes;
        assert!(one > 1000 * 88, "The piece keeps its model's mesh alive.");
        keep(&mut memo, "b", &model, 1);
        let two = memo.stats().piece_bytes;
        assert!(two < 2 * one, "The second piece shares the mesh.");
        // Replacing a piece keeps the mesh counted once; removing both frees it.
        keep(&mut memo, "a", &model, 1);
        assert_eq!(memo.stats().piece_bytes, two);
        memo.begin(String::new());
        memo.set_piece_budget(0);
        assert_eq!(memo.stats().piece_bytes, 0);
    }

    #[test]
    fn a_kept_output_takes_its_placed_pieces_when_it_leaves() {
        let mut memo = ItemMemo::default();
        memo.begin(String::new());
        memo.observe("item.json", Some(Arc::from(&b"one"[..])));
        let output = Output {
            model: Model::default(),
            metadata: serde_json::Value::Null,
        };
        memo.keep(
            b"key".to_vec(),
            BTreeSet::from(["item.json".to_owned()]),
            &output,
        );
        let serial = memo.touch(b"key").unwrap();
        let at = SourceLocation {
            line: 1,
            column: 1,
            offset: 0,
            end: None,
        };
        memo.keep_placed(serial, "p", piece(10), None, at.clone());
        memo.keep_placed(serial + 1, "p", piece(10), None, at);
        memo.begin(String::new());
        memo.observe("item.json", Some(Arc::from(&b"two"[..])));
        assert!(memo.touch(b"key").is_none(), "The output read other bytes.");
        assert!(memo.placed(serial, "p").is_none());
        assert!(
            memo.placed(serial + 1, "p").is_some(),
            "Another output's piece stays."
        );
    }

    #[test]
    fn unused_pieces_stay_within_the_budget() {
        let mut memo = ItemMemo::default();
        let model = Arc::new(Model::default());
        memo.begin(String::new());
        keep(&mut memo, "a", &model, 100);
        for _ in 0..4 {
            memo.begin(String::new());
            keep(&mut memo, "other", &model, 100);
        }
        memo.begin(String::new());
        assert!(memo.plant("a", &model, &[1], false).is_some());
        assert!(
            memo.plant("a", &model, &[2], false).is_none(),
            "Another pose misses."
        );
        assert!(
            memo.plant("a", &Arc::new(Model::default()), &[1], false)
                .is_none(),
            "Another model misses."
        );
        // A smaller budget drops what this build has not used, oldest first.
        memo.begin(String::new());
        memo.set_piece_budget(0);
        assert_eq!(memo.stats().pieces, 0);
    }
}
