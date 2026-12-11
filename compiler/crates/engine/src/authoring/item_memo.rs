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

struct Entry {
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

fn retained_bytes(model: &Model) -> usize {
    let meshes: usize = model
        .meshes
        .values()
        .map(|mesh| {
            mesh.positions.len() * 88
                + mesh.tangents.len() * 32
                + mesh.indices.len() * 4
                + mesh
                    .vertex_attributes
                    .values()
                    .map(|input| input.values.len() * 4)
                    .sum::<usize>()
        })
        .sum();
    let images: usize = model.images.values().map(|image| image.bytes.len()).sum();
    meshes + images + model.instances.len() * 512 + 1024
}

impl ItemMemo {
    /// Starts a world build: every asset is compared once more, on its first use.
    pub(crate) fn begin(&mut self) {
        self.build += 1;
        self.reading.clear();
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
        let mut key = serde_json::to_vec(request).ok()?;
        key.push(u8::from(request.fit_texel_density));
        Some(key)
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
        let index = self.entries.get(&bucket)?.iter().position(|e| e.key == key)?;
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
        let entry = &mut self.entries.get_mut(&bucket)?[index];
        entry.used = self.build;
        Some(Output {
            model: entry.model.clone(),
            metadata: entry.metadata.clone(),
        })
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

    /// Keeps an output with the observed versions of the assets it read.
    pub(crate) fn keep(&mut self, key: Vec<u8>, reads: BTreeSet<String>, output: &Output) {
        let bytes = retained_bytes(&output.model) + key.len();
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
        self.entries.entry(bucket(&key)).or_default().push(Entry {
            key,
            reads,
            model: output.model.clone(),
            metadata: output.metadata.clone(),
            bytes,
            used: build,
        });
    }

    pub(crate) fn clear(&mut self) {
        *self = Self::default();
    }
}
