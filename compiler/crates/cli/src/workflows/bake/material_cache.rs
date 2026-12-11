//! Disk storage for the portable material baker's encoded maps.

use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File, OpenOptions},
    io::{self, BufReader, BufWriter, Read, Seek, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime},
};
use superspec_engine::authoring::MaterialBakeCache;

const VERSION: &[u8] = b"SSMATV\x01";
const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
const DEFAULT_CACHE_BYTES: u64 = 1024 * 1024 * 1024;
const PACK_BYTES: u64 = 32 * 1024 * 1024;
const MAX_CACHE_RECORDS: usize = 262_144;
const PACK_RECORDS: usize = 16_384;
const RECORD_BYTES: u64 = 32 + 4 + 32;
const TEMP_PREFIX: &str = ".material-write-";
const TEMP_RANDOM_BYTES: usize = 6;
const TOUCH_INTERVAL: Duration = Duration::from_secs(60 * 60);
type Key = [u8; 32];

fn pack_stamp(name: &str) -> Option<u128> {
    let (stamp, suffix) = name
        .strip_prefix("pack-")?
        .strip_suffix(".maps")?
        .split_once('-')?;
    let suffix = suffix.strip_prefix(TEMP_PREFIX)?;
    if stamp.len() != 39
        || !stamp.bytes().all(|b| b.is_ascii_digit())
        || suffix.len() != TEMP_RANDOM_BYTES
        || !suffix.bytes().all(|b| b.is_ascii_alphanumeric())
    {
        return None;
    }
    stamp.parse().ok()
}

fn checksum(key: &Key, payload: &[u8]) -> Key {
    let mut digest = Sha256::new();
    digest.update(key);
    digest.update(payload);
    digest.finalize().into()
}

#[derive(Clone, Copy)]
struct Record {
    offset: u64,
    length: u32,
    checksum: Key,
}

impl Record {
    fn read(self, key: &Key, file: &mut File) -> Option<Vec<u8>> {
        file.seek(io::SeekFrom::Start(self.offset)).ok()?;
        let mut payload = vec![0; self.length as usize];
        file.read_exact(&mut payload).ok()?;
        (checksum(key, &payload) == self.checksum).then_some(payload)
    }
}

struct Pack {
    file: File,
    bytes: u64,
    used: SystemTime,
    count: usize,
}

impl Pack {
    fn open(path: &Path) -> io::Result<(Self, BTreeMap<Key, Record>)> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .or_else(|_| File::open(path))?;
        let metadata = file.metadata()?;
        let bytes = metadata.len();
        if bytes > DEFAULT_CACHE_BYTES {
            return Err(io::Error::other("Oversized material cache pack."));
        }
        let mut input = BufReader::with_capacity(256 * 1024, file);
        let mut version = [0; VERSION.len()];
        input.read_exact(&mut version)?;
        if version != VERSION {
            return Err(io::Error::other("Unknown material cache pack format."));
        }
        let mut records = BTreeMap::new();
        let mut offset = VERSION.len() as u64;
        let mut count = 0;
        for _ in 0..PACK_RECORDS {
            if offset + RECORD_BYTES > bytes {
                break;
            }
            let mut key = [0; 32];
            let mut length = [0; 4];
            let mut checksum = [0; 32];
            input.read_exact(&mut key)?;
            input.read_exact(&mut length)?;
            input.read_exact(&mut checksum)?;
            let length = u32::from_le_bytes(length);
            offset += RECORD_BYTES;
            if u64::from(length) > MAX_ENTRY_BYTES || offset + u64::from(length) > bytes {
                break;
            }
            records.insert(
                key,
                Record {
                    offset,
                    length,
                    checksum,
                },
            );
            input.seek_relative(i64::from(length))?;
            offset += u64::from(length);
            count += 1;
        }
        Ok((
            Self {
                file: input.into_inner(),
                bytes,
                used: metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                count,
            },
            records,
        ))
    }
}

struct Pending {
    temporary: tempfile::NamedTempFile,
    output: BufWriter<File>,
    bytes: u64,
    count: usize,
    records: BTreeMap<Key, Record>,
}

impl Pending {
    fn new(root: &Path) -> io::Result<Self> {
        let temporary = tempfile::Builder::new()
            .prefix(TEMP_PREFIX)
            .rand_bytes(TEMP_RANDOM_BYTES)
            .tempfile_in(root)?;
        let mut output = BufWriter::with_capacity(256 * 1024, temporary.reopen()?);
        output.write_all(VERSION)?;
        Ok(Self {
            temporary,
            output,
            bytes: VERSION.len() as u64,
            count: 0,
            records: BTreeMap::new(),
        })
    }

    fn write(&mut self, key: Key, payload: &[u8]) -> io::Result<()> {
        let length = payload.len() as u32;
        let record = Record {
            offset: self.bytes + RECORD_BYTES,
            length,
            checksum: checksum(&key, payload),
        };
        self.output.write_all(&key)?;
        self.output.write_all(&length.to_le_bytes())?;
        self.output.write_all(&record.checksum)?;
        self.output.write_all(payload)?;
        self.records.insert(key, record);
        self.bytes = record.offset + u64::from(length);
        self.count += 1;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Footprint {
    packs: usize,
    bytes: u64,
    records: usize,
    unique_keys: usize,
}

#[derive(Clone, Copy, Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Activity {
    indexed_reads: u64,
    unindexed_lookups: u64,
    failed_indexed_reads: u64,
    index_refreshes: u64,
    reused_indexes: u64,
    published_packs: u64,
    published_bytes: u64,
    evicted_packs: u64,
    evicted_bytes: u64,
    evicted_records: u64,
    uncached_oversized_records: u64,
    write_failures: u64,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Report {
    bake_revision: &'static str,
    capacity_bytes: u64,
    capacity_records: usize,
    opened: Footprint,
    finished: Footprint,
    activity: Activity,
}

#[derive(Default)]
struct Index {
    packs: BTreeMap<PathBuf, Pack>,
    records: BTreeMap<Key, (PathBuf, Record)>,
    bytes: u64,
    count: usize,
    last_stamp: u128,
    pending: Option<Pending>,
    activity: Activity,
}

impl Index {
    fn footprint(&self) -> Footprint {
        Footprint {
            packs: self.packs.len(),
            bytes: self.bytes,
            records: self.count,
            unique_keys: self.records.len(),
        }
    }

    fn add(&mut self, path: PathBuf, pack: Pack, records: BTreeMap<Key, Record>) {
        self.records.extend(
            records
                .into_iter()
                .map(|(key, record)| (key, (path.clone(), record))),
        );
        self.bytes += pack.bytes;
        self.count += pack.count;
        self.packs.insert(path, pack);
    }

    fn trim(&mut self, new_bytes: u64, new_records: usize, capacity: u64) -> io::Result<()> {
        while self.bytes.saturating_add(new_bytes) > capacity
            || self.count + new_records > MAX_CACHE_RECORDS
        {
            let path = self
                .packs
                .iter()
                .min_by_key(|(_, pack)| pack.used)
                .map(|(path, _)| path.clone())
                .ok_or_else(|| io::Error::other("Material cache allowance exceeded."))?;
            match fs::remove_file(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(error) => return Err(error),
            }
            let removed = self.packs.remove(&path).expect("indexed pack");
            self.activity.evicted_packs += 1;
            self.activity.evicted_bytes += removed.bytes;
            self.activity.evicted_records += removed.count as u64;
            self.bytes -= removed.bytes;
            self.count -= removed.count;
            self.records.retain(|_, (location, _)| *location != path);
        }
        Ok(())
    }
}

pub(super) struct Cache {
    root: PathBuf,
    index: Mutex<Index>,
    opened: Footprint,
    capacity: u64,
}

impl Cache {
    pub(super) fn open(root: &Path, capacity: Option<u64>) -> io::Result<Self> {
        fs::create_dir_all(root)?;
        let index = Self::scan(root)?;
        Ok(Self {
            root: root.into(),
            opened: index.footprint(),
            index: Mutex::new(index),
            capacity: capacity.unwrap_or(DEFAULT_CACHE_BYTES),
        })
    }

    fn pack_paths(root: &Path) -> io::Result<Vec<(u128, PathBuf)>> {
        let mut paths = Vec::new();
        for file in fs::read_dir(root)?.flatten() {
            if !file.file_type().is_ok_and(|kind| kind.is_file()) {
                continue;
            }
            let Ok(name) = file.file_name().into_string() else {
                continue;
            };
            if let Some(stamp) = pack_stamp(&name) {
                paths.push((stamp, file.path()));
            }
        }
        // A replacement in a later pack supersedes an older entry for the same key.
        paths.sort_unstable();
        Ok(paths)
    }

    fn scan(root: &Path) -> io::Result<Index> {
        Ok(Self::index_paths(Self::pack_paths(root)?))
    }

    fn index_paths(paths: Vec<(u128, PathBuf)>) -> Index {
        let mut index = Index::default();
        for (stamp, path) in paths {
            index.last_stamp = index.last_stamp.max(stamp);
            match Pack::open(&path) {
                Ok((pack, records)) => index.add(path, pack, records),
                Err(_) => {}
            }
        }
        index
    }

    fn refresh(&self, index: &mut Index) -> io::Result<()> {
        let paths = Self::pack_paths(&self.root)?;
        index.activity.index_refreshes += 1;
        // Committed packs have immutable, unique names. A reader can touch their mtime
        // to refresh the eviction order. Reload when a different writer changed the set.
        if paths.len() == index.packs.len()
            && paths.iter().all(|(_, path)| {
                let Some(pack) = index.packs.get_mut(path) else {
                    return false;
                };
                let Ok(metadata) = fs::metadata(path) else {
                    return false;
                };
                pack.used = pack
                    .used
                    .max(metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH));
                metadata.len() == pack.bytes
            })
        {
            index.activity.reused_indexes += 1;
            return Ok(());
        }
        let mut refreshed = Self::index_paths(paths);
        refreshed.last_stamp = refreshed.last_stamp.max(index.last_stamp);
        refreshed.activity = index.activity;
        *index = refreshed;
        Ok(())
    }

    fn key(&self, key: &Key) -> Key {
        let mut digest = Sha256::new();
        digest.update(VERSION);
        digest.update(env!("SUPERSPEC_MATERIAL_BAKE_REVISION"));
        digest.update(key);
        digest.finalize().into()
    }

    pub(super) fn finish(&self) -> Option<Report> {
        let mut index = self.index.lock().ok()?;
        if let Err(error) = self.publish(&mut index) {
            index.activity.write_failures += 1;
            eprintln!(
                "Could not save material bake cache {}: {error}",
                self.root.display()
            );
        }
        Some(Report {
            bake_revision: env!("SUPERSPEC_MATERIAL_BAKE_REVISION"),
            capacity_bytes: self.capacity,
            capacity_records: MAX_CACHE_RECORDS,
            opened: self.opened,
            finished: index.footprint(),
            activity: index.activity,
        })
    }

    fn publish(&self, index: &mut Index) -> io::Result<()> {
        let Some(Pending {
            temporary,
            mut output,
            bytes,
            count,
            records,
        }) = index.pending.take()
        else {
            return Ok(());
        };
        output.flush()?;
        drop(output);
        if records.is_empty() {
            return Ok(());
        }
        let lock = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.root.join("cache.lock"))?;
        lock.lock()?;
        self.refresh(index)?;
        index.trim(bytes, count, self.capacity)?;
        let used = SystemTime::now();
        let stamp = used
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
            .max(
                index
                    .last_stamp
                    .checked_add(1)
                    .ok_or_else(|| io::Error::other("Material cache timestamp exhausted."))?,
            );
        let suffix = temporary
            .path()
            .file_name()
            .expect("temporary name")
            .to_string_lossy();
        let path = self.root.join(format!("pack-{stamp:039}-{suffix}.maps"));
        let file = temporary.persist(&path)?;
        index.last_stamp = stamp;
        index.activity.published_packs += 1;
        index.activity.published_bytes += bytes;
        index.add(
            path,
            Pack {
                file,
                bytes,
                used,
                count,
            },
            records,
        );
        Ok(())
    }

    fn write(&self, index: &mut Index, key: Key, payload: &[u8]) -> io::Result<()> {
        let record_bytes = RECORD_BYTES + payload.len() as u64;
        if payload.len() as u64 > MAX_ENTRY_BYTES
            || record_bytes + VERSION.len() as u64 > self.capacity
        {
            index.activity.uncached_oversized_records += 1;
            return Ok(());
        }
        let pack_bytes = PACK_BYTES.min(self.capacity);
        if index.pending.as_ref().is_some_and(|pack| {
            pack.bytes + record_bytes > pack_bytes || pack.count == PACK_RECORDS
        }) {
            self.publish(index)?;
        }
        if index.pending.is_none() {
            index.pending = Some(Pending::new(&self.root)?);
        }
        let result = index
            .pending
            .as_mut()
            .expect("pending pack")
            .write(key, payload);
        if result.is_err() {
            index.pending = None;
        }
        result
    }
}

impl MaterialBakeCache for Cache {
    fn load(&self, key: &Key) -> Option<Vec<u8>> {
        let key = self.key(key);
        let mut index = self.index.lock().ok()?;
        let result = if let Some(pending) = &mut index.pending
            && let Some(record) = pending.records.get(&key)
        {
            pending
                .output
                .flush()
                .ok()
                .and_then(|_| record.read(&key, pending.temporary.as_file_mut()))
        } else if let Some((path, record)) = index.records.get(&key).cloned() {
            index.packs.get_mut(&path).and_then(|pack| {
                let result = record.read(&key, &mut pack.file)?;
                let now = SystemTime::now();
                if pack.used.elapsed().is_ok_and(|age| age >= TOUCH_INTERVAL) {
                    let _ = pack.file.set_modified(now);
                }
                pack.used = now;
                Some(result)
            })
        } else {
            index.activity.unindexed_lookups += 1;
            return None;
        };
        if result.is_some() {
            index.activity.indexed_reads += 1;
        } else {
            index.activity.failed_indexed_reads += 1;
        }
        result
    }

    fn store(&self, key: &Key, bytes: &[u8]) {
        if let Ok(mut index) = self.index.lock() {
            if let Err(error) = self.write(&mut index, self.key(key), bytes) {
                index.activity.write_failures += 1;
                eprintln!(
                    "Could not save material bake cache {}: {error}",
                    self.root.display()
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_reopen_and_records_are_bound_to_their_keys() {
        let root = tempfile::tempdir().unwrap();
        let orphan = root.path().join(format!("{TEMP_PREFIX}abandoned"));
        fs::write(&orphan, b"partial").unwrap();
        let invalid = root
            .path()
            .join(format!("pack-{:039}-{TEMP_PREFIX}bad123.maps", 42));
        fs::write(&invalid, b"bad header").unwrap();
        let a = [0; 32];
        let b = [1; 32];
        let cache = Cache::open(root.path(), None).unwrap();
        assert!(
            orphan.exists(),
            "A reader must not remove another writer's staging file."
        );
        cache.store(&a, b"one group");
        cache.store(&b, b"other map");
        assert_eq!(cache.load(&a).as_deref(), Some(b"one group".as_slice()));
        cache.finish();
        let concurrent = Cache::open(root.path(), None).unwrap();
        assert_eq!(
            concurrent.load(&a).as_deref(),
            Some(b"one group".as_slice())
        );
        concurrent.store(&[2; 32], b"concurrent");
        concurrent.finish();
        drop(cache);
        let cache = Cache::open(root.path(), None).unwrap();
        assert_eq!(cache.load(&b).as_deref(), Some(b"other map".as_slice()));
        let mut index = cache.index.lock().unwrap();
        let entry = index.records[&cache.key(&a)].clone();
        index.records.insert(cache.key(&b), entry);
        drop(index);
        assert_eq!(cache.load(&b), None);
    }

    #[test]
    fn unchanged_packs_reuse_their_index_and_concurrent_eviction_refreshes_it() {
        let root = tempfile::tempdir().unwrap();
        let capacity = VERSION.len() as u64 + RECORD_BYTES + 4;
        let a = Cache::open(root.path(), Some(capacity)).unwrap();
        a.store(&[1; 32], b"one");
        let first = a.finish().unwrap();
        assert_eq!(first.activity.reused_indexes, 1);
        let b = Cache::open(root.path(), Some(capacity)).unwrap();
        b.store(&[2; 32], b"two");
        let second = b.finish().unwrap();
        assert_eq!(second.activity.reused_indexes, 1);
        assert_eq!(second.activity.evicted_packs, 1);
        assert_eq!(second.activity.evicted_bytes, first.finished.bytes);
        a.store(&[3; 32], b"huge!");
        a.store(&[3; 32], b"last");
        let third = a.finish().unwrap();
        assert_eq!(third.activity.index_refreshes, 2);
        assert_eq!(third.activity.reused_indexes, 1);
        assert_eq!(third.activity.uncached_oversized_records, 1);
        assert_eq!(third.finished.unique_keys, 1);
        assert_eq!(a.load(&[1; 32]), None);
        assert_eq!(a.load(&[2; 32]), None);
        assert_eq!(a.load(&[3; 32]).as_deref(), Some(b"last".as_slice()));
        let reopened = Cache::open(root.path(), Some(capacity)).unwrap();
        assert_eq!(reopened.load(&[3; 32]), Some(b"last".to_vec()));
    }

    #[test]
    fn a_repair_sorts_after_existing_packs_when_the_clock_moves_back() {
        let root = tempfile::tempdir().unwrap();
        let key = [0; 32];
        let cache = Cache::open(root.path(), None).unwrap();
        cache.index.lock().unwrap().last_stamp = u128::MAX - 2;
        cache.store(&key, b"old");
        cache.finish();
        drop(cache);
        let cache = Cache::open(root.path(), None).unwrap();
        cache.store(&key, b"new");
        cache.finish();
        drop(cache);
        let cache = Cache::open(root.path(), None).unwrap();
        assert_eq!(cache.load(&key).as_deref(), Some(b"new".as_slice()));
    }
}
