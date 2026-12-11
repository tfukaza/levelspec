//! Disk adapter for style-independent encoded lighting.
use super::pages::{PageHeader, Pages, copy_cancellable};
use super::{Results, baked};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};
use superspec_types::{
    bake::{Capture, ProbeGrid, ProbeRegion},
    lighting::ProbeEncoding,
};

/// Version 2 deflates everything after the checksum.
const VERSION: &[u8] = b"SSBAKEV2";
/// Transport entries a cache directory keeps before the least recently used are removed.
pub(super) const DEFAULT_CAPACITY: u64 = 2 << 30;

#[derive(Serialize, Deserialize)]
struct Header {
    pages: Vec<PageHeader>,
    sun: [f64; 3],
    grid: Option<ProbeGrid>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    probe_regions: Vec<ProbeRegion>,
    probe_encoding: ProbeEncoding,
    captures: Vec<Capture>,
    report: serde_json::Value,
}

pub(super) struct Payload {
    header: Header,
    probes: Option<Vec<u8>>,
    probe_regions: Vec<(ProbeRegion, Vec<u8>)>,
    reflections: Vec<(Capture, Vec<u8>)>,
}

impl Payload {
    pub(super) fn from_bake(results: Results) -> Self {
        let header = Header {
            pages: vec![],
            sun: results.sun,
            grid: results.probes.as_ref().map(|(grid, _)| *grid),
            probe_regions: results
                .probe_regions
                .iter()
                .map(|(region, _)| region.clone())
                .collect(),
            probe_encoding: super::probe_encoding(results.local_probes),
            captures: results
                .reflections
                .iter()
                .map(|(capture, _)| capture.clone())
                .collect(),
            report: results.report,
        };
        Self {
            header,
            probes: results.probes.map(|(_, bytes)| bytes),
            probe_regions: results.probe_regions,
            reflections: results.reflections,
        }
    }

    pub(super) fn baked(&self) -> baked::Baked<'_> {
        baked::Baked {
            pages: vec![],
            probes: self
                .header
                .grid
                .zip(self.probes.as_deref())
                .map(|(grid, bytes)| baked::Probes {
                    grid,
                    bytes,
                    encoding: self.header.probe_encoding,
                }),
            probe_regions: &self.probe_regions,
            reflections: &self.reflections,
        }
    }

    pub(super) fn sun(&self) -> [f64; 3] {
        self.header.sun
    }

    pub(super) fn report(&self) -> serde_json::Value {
        self.header.report.clone()
    }

    pub(super) fn read(file: &Path) -> Option<(Self, Pages)> {
        let mut input = File::open(file).ok()?;
        let mut version = [0; VERSION.len()];
        input.read_exact(&mut version).ok()?;
        if version != VERSION {
            return None;
        }
        let mut expected = [0; 32];
        input.read_exact(&mut expected).ok()?;
        // Pages are read by offset, so the body is inflated beside the entry for this bake.
        let mut inflated = tempfile::tempfile_in(file.parent()?).ok()?;
        let mut stored = Hashed {
            input: &mut input,
            hash: Sha256::new(),
        };
        copy_cancellable(
            flate2::read::DeflateDecoder::new(&mut stored),
            &mut inflated,
        )
        .ok()?;
        // The checksum covers the stored bytes to their end.
        copy_cancellable(&mut stored, &mut io::sink()).ok()?;
        if stored.hash.finalize().as_slice() != expected {
            return None;
        }
        // A hit keeps the entry from the next pruning.
        let _ = File::options()
            .write(true)
            .open(file)
            .and_then(|entry| entry.set_modified(std::time::SystemTime::now()));
        let mut input = inflated;
        let file_len = input.stream_position().ok()?;
        input.seek(SeekFrom::Start(0)).ok()?;
        let mut length = [0; 4];
        input.read_exact(&mut length).ok()?;
        let length = u64::from(u32::from_le_bytes(length));
        let start = input.stream_position().ok()?.checked_add(length)?;
        if start > file_len {
            return None;
        }
        let mut header: Header =
            serde_json::from_reader(io::BufReader::new((&mut input).take(length))).ok()?;
        let pages = Pages::cached(
            input.try_clone().ok()?,
            std::mem::take(&mut header.pages),
            start,
            file_len,
        )?;
        input.seek(SeekFrom::Start(pages.end())).ok()?;
        let mut remaining = file_len - pages.end();
        let mut take = |count: usize| {
            remaining = remaining.checked_sub(count as u64)?;
            let mut bytes = vec![0; count];
            input.read_exact(&mut bytes).ok()?;
            Some(bytes)
        };
        let probes = if let Some(grid) = header.grid {
            grid.check().ok()?;
            let stride = header.probe_encoding.bytes();
            Some(take(grid.count() * stride)?)
        } else {
            None
        };
        let mut probe_regions = Vec::new();
        for region in &header.probe_regions {
            region.grid.check().ok()?;
            probe_regions.push((
                region.clone(),
                take(region.grid.count() * ProbeEncoding::SkyBounceRgba16f.bytes())?,
            ));
        }
        let mut reflections = Vec::new();
        for capture in &header.captures {
            if !(2..=256).contains(&capture.width) || capture.height != capture.width / 2 {
                return None;
            }
            reflections.push((capture.clone(), take(capture.width * capture.height * 3)?));
        }
        if remaining != 0 {
            return None;
        }
        Some((
            Self {
                header,
                probes,
                probe_regions,
                reflections,
            },
            pages,
        ))
    }

    pub(super) fn write(&mut self, file: &Path, pages: &mut Pages) -> Result<(), String> {
        self.header.pages = pages.entries.iter().map(|page| page.head).collect();
        let header = serde_json::to_vec(&self.header).map_err(|e| e.to_string())?;
        self.header.pages.clear();
        let length = u32::try_from(header.len())
            .map_err(|_| "Lighting cache metadata exceeds its file format.")?;
        let mut persist = || -> io::Result<()> {
            let parent = file.parent().ok_or(io::ErrorKind::InvalidInput)?;
            let mut temp = tempfile::NamedTempFile::new_in(parent)?;
            let output = temp.as_file_mut();
            output.write_all(VERSION)?;
            output.write_all(&[0; 32])?;
            let mut body = flate2::write::DeflateEncoder::new(
                Checksummed {
                    output,
                    hash: Sha256::new(),
                },
                flate2::Compression::fast(),
            );
            body.write_all(&length.to_le_bytes())?;
            body.write_all(&header)?;
            for index in 0..pages.entries.len() {
                pages.copy(pages.entries[index].bytes, &mut body)?;
            }
            if let Some(probes) = &self.probes {
                body.write_all(probes)?;
            }
            for (_, bytes) in &self.probe_regions {
                body.write_all(bytes)?;
            }
            for (_, image) in &self.reflections {
                body.write_all(image)?;
            }
            let body = body.finish()?;
            let checksum = body.hash.finalize();
            body.output.seek(SeekFrom::Start(VERSION.len() as u64))?;
            body.output.write_all(&checksum)?;
            if super::cancelled() {
                return Err(io::Error::other("Lighting bake cancelled."));
            }
            temp.persist(file)?;
            Ok(())
        };
        persist().map_err(|e| format!("Cannot write {}: {e}", file.display()))
    }
}

/// Removes the least recently used transport entries of `directory` until they fit `capacity`.
/// `keep` is the entry this bake reads or wrote.
pub(super) fn prune(directory: &Path, capacity: u64, keep: &Path) {
    let Ok(listing) = std::fs::read_dir(directory) else {
        return;
    };
    let mut entries: Vec<_> = listing
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let meta = path.metadata().ok()?;
            (path.extension()? == "transport" && meta.is_file()).then_some((
                meta.modified().ok()?,
                meta.len(),
                path,
            ))
        })
        .collect();
    entries.sort();
    let mut total: u64 = entries.iter().map(|(_, len, _)| len).sum();
    for (_, len, path) in entries {
        if total <= capacity {
            break;
        }
        if path != keep && std::fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
}

struct Hashed<'a> {
    input: &'a mut File,
    hash: Sha256,
}

impl Read for Hashed<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let count = self.input.read(buffer)?;
        self.hash.update(&buffer[..count]);
        Ok(count)
    }
}

struct Checksummed<'a> {
    output: &'a mut File,
    hash: Sha256,
}

impl Write for Checksummed<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let count = self.output.write(bytes)?;
        self.hash.update(&bytes[..count]);
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.output.flush()
    }
}
