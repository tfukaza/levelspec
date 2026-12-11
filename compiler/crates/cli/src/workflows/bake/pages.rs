//! Page storage shared by cold bakes, cache hits and publication.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use superspec_engine::lighting::baker::{EncodedPage, PageStore};
use superspec_model::LightmapPage;
use superspec_types::baked_resources::{COMPACT_LIGHTMAP_TEXEL_BYTES, COMPACT_TRANSPORT_BYTES};

#[derive(Clone, Copy, Deserialize, Serialize)]
pub(super) struct PageHeader {
    pub layout: LightmapPage,
    pub complete: bool,
}

impl PageHeader {
    fn texels(self) -> Option<u64> {
        let LightmapPage { width, height, .. } = self.layout;
        ((1..=4096).contains(&width) && (1..=4096).contains(&height))
            .then(|| u64::from(width) * u64::from(height))
    }
}

#[derive(Clone, Copy)]
pub(super) struct Span {
    offset: u64,
    pub len: u64,
}

#[derive(Clone, Copy)]
pub(super) struct Page {
    pub head: PageHeader,
    pub bytes: Span,
}

impl Page {
    pub fn planes(self) -> [Span; 2] {
        let shadow = self.bytes.len / COMPACT_LIGHTMAP_TEXEL_BYTES as u64;
        let transport = shadow * COMPACT_TRANSPORT_BYTES as u64;
        [
            Span {
                offset: self.bytes.offset,
                len: transport,
            },
            Span {
                offset: self.bytes.offset + transport,
                len: shadow,
            },
        ]
    }
}

pub(super) struct Pages {
    file: File,
    pub entries: Vec<Page>,
    end: u64,
}

impl Pages {
    pub fn scratch(directory: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(directory)
            .map_err(|e| format!("Cannot create {}: {e}", directory.display()))?;
        let file = tempfile::tempfile_in(directory).map_err(|e| {
            format!(
                "Cannot open lightmap scratch storage in {}: {e}",
                directory.display()
            )
        })?;
        Ok(Self {
            file,
            entries: vec![],
            end: 0,
        })
    }

    pub fn cached(
        file: File,
        heads: Vec<PageHeader>,
        mut offset: u64,
        file_len: u64,
    ) -> Option<Self> {
        let mut entries = Vec::with_capacity(heads.len());
        for head in heads {
            let bytes = Span {
                offset,
                len: head.texels()? * COMPACT_LIGHTMAP_TEXEL_BYTES as u64,
            };
            offset = offset.checked_add(bytes.len)?;
            if offset > file_len {
                return None;
            }
            entries.push(Page { head, bytes });
        }
        Some(Self {
            file,
            entries,
            end: offset,
        })
    }

    pub fn end(&self) -> u64 {
        self.end
    }

    pub fn read(&mut self, span: Span) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(span.len as usize)
            .map_err(io::Error::other)?;
        self.copy(span, &mut bytes)?;
        Ok(bytes)
    }

    pub fn append(&mut self, planes: &[&[u8]]) -> io::Result<Span> {
        let span = Span {
            offset: self.end,
            len: planes.iter().map(|plane| plane.len() as u64).sum(),
        };
        self.file.seek(SeekFrom::Start(span.offset))?;
        for plane in planes {
            self.file.write_all(plane)?;
        }
        self.end = self
            .end
            .checked_add(span.len)
            .ok_or_else(|| io::Error::other("Lightmap file offset overflow."))?;
        Ok(span)
    }

    pub fn copy(&mut self, bytes: Span, into: &mut impl Write) -> io::Result<()> {
        self.file.seek(SeekFrom::Start(bytes.offset))?;
        if copy_cancellable((&mut self.file).take(bytes.len), into)? != bytes.len {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "Incomplete lightmap data",
            ));
        }
        Ok(())
    }

    pub fn page_digest(&mut self, bytes: Span) -> io::Result<String> {
        let mut digest = Sha256::new();
        self.copy(bytes, &mut digest)?;
        Ok(format!("{:x}", digest.finalize()))
    }

    pub fn publish(&mut self, files: Vec<(PathBuf, Source)>) -> Result<Vec<PathBuf>, String> {
        crate::files::publish_from(files, &super::cancelled, |source, output| match source {
            Source::Memory(bytes) => output.write_all(&bytes),
            Source::Page(bytes) => self.copy(bytes, output),
        })
    }
}

pub(super) enum Source {
    Memory(Vec<u8>),
    Page(Span),
}

pub(super) fn copy_cancellable(input: impl Read, output: &mut impl Write) -> io::Result<u64> {
    struct Cancellable<T>(T);

    impl<T: Read> Read for Cancellable<T> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            if super::cancelled() {
                return Err(io::Error::other("Lighting bake cancelled."));
            }
            self.0.read(buffer)
        }
    }

    io::copy(&mut Cancellable(input), output)
}

impl PageStore for Pages {
    fn push(&mut self, page: EncodedPage) -> Result<(), String> {
        let EncodedPage {
            layout,
            complete,
            transport,
            shadow,
        } = page;
        let head = PageHeader { layout, complete };
        let texels = head.texels().ok_or("Invalid lightmap page dimensions.")?;
        if texels * COMPACT_TRANSPORT_BYTES as u64 != transport.len() as u64
            || texels != shadow.len() as u64
        {
            return Err("Invalid encoded lightmap page size.".into());
        }
        let bytes = Span {
            offset: self.end,
            len: texels * COMPACT_LIGHTMAP_TEXEL_BYTES as u64,
        };
        self.file
            .seek(SeekFrom::Start(self.end))
            .and_then(|_| self.file.write_all(&transport))
            .and_then(|_| self.file.write_all(&shadow))
            .map_err(|e| format!("Cannot store lightmap page {}: {e}", self.entries.len()))?;
        self.end = self
            .end
            .checked_add(bytes.len)
            .ok_or("Lightmap file offset overflow.")?;
        self.entries.push(Page { head, bytes });
        Ok(())
    }

    fn patch(
        &mut self,
        id: usize,
        texels: &[(usize, [u8; COMPACT_LIGHTMAP_TEXEL_BYTES])],
    ) -> Result<(), String> {
        let page = self.entries[id];
        let [transport, _] = page.planes();
        let len = page.bytes.len as usize;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(len)
            .map_err(|e| format!("Cannot allocate a seam buffer for lightmap page {id}: {e}"))?;
        bytes.resize(len, 0);
        let update = (|| -> io::Result<()> {
            self.file.seek(SeekFrom::Start(page.bytes.offset))?;
            self.file.read_exact(&mut bytes)?;
            for (index, texel) in texels {
                let offset = index * COMPACT_TRANSPORT_BYTES;
                bytes[offset..offset + COMPACT_TRANSPORT_BYTES]
                    .copy_from_slice(&texel[..COMPACT_TRANSPORT_BYTES]);
                bytes[transport.len as usize + index] = texel[COMPACT_TRANSPORT_BYTES];
            }
            self.file.seek(SeekFrom::Start(page.bytes.offset))?;
            self.file.write_all(&bytes)
        })();
        update.map_err(|e| format!("Cannot reconcile lightmap page {id}: {e}"))
    }
}
