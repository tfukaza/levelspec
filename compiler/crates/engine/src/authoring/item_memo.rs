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
use superspec_model::instances::Model;

/// Outputs of earlier builds leave once the outputs retained exceed this; those of the
/// build in progress stay, since the next edit asks for every one of them again.
const BUDGET: usize = 256 * 1024 * 1024;

#[derive(Default)]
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
    /// The scene piece each placement of a kept output contributed to the last world build.
    placed: HashMap<(u64, String), Placed>,
    /// The scene piece of each foliage placement, with the plant model and pose it was made of.
    plants: HashMap<String, (Arc<Model>, Vec<u64>, Placed)>,
    bytes: usize,
    /// The assets read by each request being built, innermost last.
    reading: Vec<BTreeSet<String>>,
}

/// The bytes a name last returned. A version names one content, so an entry holds versions
/// in place of the bytes it read.
struct Asset {
    bytes: Option<Arc<[u8]>>,
    version: u64,
    checked: u64,
}

/// One placement's part of a world scene, as built from a kept output.
#[derive(Clone)]
pub(crate) struct Placed {
    pub(crate) scene: superspec_model::Scene,
    /// The lighting receiver the placement gave its host.
    pub(crate) receiver: Option<superspec_types::bake::BakeReceiver>,
    /// Where the placement was authored when the scene was built.
    pub(crate) source: superspec_types::diagnostic::SourceLocation,
    used: u64,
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
        // A placement no build asked for since the one before last has left the world.
        let build = self.build;
        self.placed.retain(|_, placed| placed.used + 1 >= build);
        self.plants
            .retain(|_, (_, _, placed)| placed.used + 1 >= build);
        self.build += 1;
        self.reading.clear();
    }

    /// Forgets every output built under other session settings.
    pub(crate) fn settings(&mut self, settings: String) {
        if self.settings != settings {
            self.entries.clear();
            self.placed.clear();
            self.plants.clear();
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
            let entries = self.entries.get_mut(&bucket)?;
            self.bytes -= entries.swap_remove(index).bytes;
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
        let build = self.build;
        let placed = self.placed.get_mut(&(stamp, placement.to_owned()))?;
        placed.used = build;
        Some(placed.clone())
    }

    pub(crate) fn keep_placed(
        &mut self,
        stamp: u64,
        placement: &str,
        scene: superspec_model::Scene,
        receiver: Option<superspec_types::bake::BakeReceiver>,
        source: superspec_types::diagnostic::SourceLocation,
    ) {
        self.placed.insert(
            (stamp, placement.to_owned()),
            Placed {
                scene,
                receiver,
                source,
                used: self.build,
            },
        );
    }

    /// The scene an earlier build made of the foliage placement `owner`, when it placed the
    /// same plant model in the same `pose`.
    pub(crate) fn plant(&mut self, owner: &str, model: &Arc<Model>, pose: &[u64]) -> Option<Placed> {
        if self.build == 0 {
            return None;
        }
        let build = self.build;
        let (kept, known, placed) = self.plants.get_mut(owner)?;
        if !Arc::ptr_eq(kept, model) || known != pose {
            return None;
        }
        placed.used = build;
        Some(placed.clone())
    }

    pub(crate) fn keep_plant(
        &mut self,
        owner: &str,
        model: Arc<Model>,
        pose: Vec<u64>,
        scene: superspec_model::Scene,
        receiver: Option<superspec_types::bake::BakeReceiver>,
        source: superspec_types::diagnostic::SourceLocation,
    ) {
        if self.build == 0 {
            return;
        }
        let placed = Placed {
            scene,
            receiver,
            source,
            used: self.build,
        };
        self.plants.insert(owner.to_owned(), (model, pose, placed));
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
            self.entries.get_mut(&bucket).unwrap().swap_remove(index);
            self.bytes -= freed;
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
        *self = Self::default();
    }
}
