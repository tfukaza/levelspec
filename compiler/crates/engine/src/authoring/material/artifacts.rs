//! Host-backed reuse and measurement of completed MaterialSpec map groups.

use super::{BakedImage, BakedReceiver, Group};
use crate::runtime::store::{ContentKey, Retention, Store};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::Instant,
};
use superspec_types::material::LiveOperation;

/// Optional native host storage for the opaque, completed artifacts of a material bake.
/// Hosts validate record integrity and version before returning data.
pub trait MaterialBakeCache: Send + Sync {
    fn load(&self, key: &[u8; 32]) -> Option<Vec<u8>>;
    fn store(&self, key: &[u8; 32], bytes: &[u8]);
}

#[derive(Clone, Debug, Default, Serialize)]
pub(super) struct GpuMapCount {
    pub(super) groups: u64,
    pub(super) texels: u64,
}

#[derive(Clone, Debug, Default, Serialize)]
struct DensityShortfalls {
    count: u64,
    samples: Vec<DensityShortfall>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DensityShortfall {
    entry: String,
    receiver: String,
    requested_texels_per_meter: f64,
    actual_texels_per_meter: f64,
    atlas_dimensions: [usize; 2],
    resolution: usize,
}

impl DensityShortfalls {
    fn is_empty(&self) -> bool {
        self.count == 0
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialBakeStats {
    pub(super) program_seconds: f64,
    pub(super) source_seconds: f64,
    pub(super) decode_seconds: f64,
    pub(super) layout_seconds: f64,
    pub(super) evaluation_seconds: f64,
    pub(super) gpu_groups: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    gpu_adapter: Option<String>,
    gpu_setup_seconds: f64,
    pub(super) gpu_map_texels: u64,
    pub(super) gpu_site_preparation_seconds: f64,
    pub(super) gpu_interpolated_sites: u64,
    pub(super) gpu_maps_by_group: std::collections::BTreeMap<&'static str, GpuMapCount>,
    pub(super) gpu_dispatches: u64,
    pub(super) gpu_normal_preparation_seconds: f64,
    pub(super) gpu_fallbacks: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) gpu_last_error: Option<String>,
    pub(super) gpu_compile_seconds: f64,
    pub(super) gpu_upload_seconds: f64,
    pub(super) gpu_dispatch_seconds: f64,
    pub(super) gpu_wait_seconds: f64,
    pub(super) gpu_readback_seconds: f64,
    pub(super) gpu_upload_bytes: u64,
    pub(super) gpu_source_uploads: u64,
    pub(super) gpu_source_upload_bytes: u64,
    pub(super) gpu_source_mip_dispatches: u64,
    pub(super) gpu_readback_bytes: u64,
    evaluation_by_entry: std::collections::BTreeMap<String, f64>,
    pub(super) encode_seconds: f64,
    pub(super) atlas_batch_seconds: f64,
    pub(super) batched_receivers: u64,
    pub(super) repeat_tiles_baked: u64,
    /// Tiles baked, by recipe and tile size in texels: where one recipe's tiles multiply.
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(super) repeat_tiles_by_recipe: std::collections::BTreeMap<String, u64>,
    /// Per recipe, each parameter (and the seed) with the distinct values its baked tiles
    /// took: the parameters that multiply a recipe's tiles.
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(super) repeat_tile_parameters: std::collections::BTreeMap<
        String,
        std::collections::BTreeMap<String, std::collections::BTreeSet<String>>,
    >,
    pub(super) repeating_receivers: u64,
    /// Repeating receivers with a curved patch whose tile coordinates were laid flat.
    pub(super) repeat_unfolded_receivers: u64,
    /// Receivers a repeating tile could not serve, by the first rule that declined them.
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(super) repeat_declined: std::collections::BTreeMap<&'static str, u64>,
    /// The same receivers by rule and recipe, which names the recipes to look at.
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub(super) repeat_declined_by_recipe: std::collections::BTreeMap<String, u64>,
    cache_read_seconds: f64,
    cache_write_seconds: f64,
    memory_hits: u64,
    disk_hits: u64,
    disk_misses: u64,
    groups_evaluated: u64,
    png_cache_hits: u64,
    #[serde(skip_serializing_if = "DensityShortfalls::is_empty")]
    density_shortfalls: DensityShortfalls,
}

impl MaterialBakeStats {
    /// Summarize atlas fitting that actually lowered the effective texture density.
    pub fn density_warning(&self) -> Option<String> {
        let DensityShortfalls { count, samples } = &self.density_shortfalls;
        let sample = samples.first()?;
        let unit = if *count == 1 { "layout" } else { "layouts" };
        let [width, height] = sample.atlas_dimensions;
        Some(format!(
            "Material bake fell short of the requested texture density on {count} receiver {unit}. \
             {} ({}) reached {:.2} of {:.2} texels/m in a {width} × {height} atlas (configured resolution {} px).",
            sample.receiver,
            sample.entry,
            sample.actual_texels_per_meter,
            sample.requested_texels_per_meter,
            sample.resolution,
        ))
    }
}

#[derive(Clone, Default)]
pub(crate) struct BakeRun {
    recording: Option<Arc<Run>>,
    // The catalog compiler and Studio item compiler use independent runtimes. Both can bind the
    // same completed tile without sharing a revision or cancelling each other's geometry work.
    repeats: Arc<Mutex<Store<super::repeated::TileMaterial>>>,
    batch_job: bool,
    pub(crate) cpu_only: bool,
    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    gpu_enabled: bool,
    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    device: Arc<std::sync::OnceLock<Result<Arc<superspec_material_compute::Device>, String>>>,
}

struct Run {
    stats: Mutex<MaterialBakeStats>,
    cache: Option<Arc<dyn MaterialBakeCache>>,
    pngs: Mutex<Store<BakedImage>>,
}

const ENCODED_PNGS: Retention = Retention {
    name: "encoded-material-pngs",
    bytes: 64 * 1024 * 1024,
    entries: 4096,
};
const REPEAT_TILES: Retention = Retention {
    name: "repeating-material-tiles",
    bytes: 64 * 1024 * 1024,
    entries: 256,
};

impl BakeRun {
    pub(super) fn repeat_tile(
        &self,
        key: ContentKey,
        produce: impl FnOnce() -> Result<(super::repeated::TileMaterial, usize), String>,
    ) -> Result<Arc<super::repeated::TileMaterial>, String> {
        let mut tiles = self
            .repeats
            .lock()
            .map_err(|_| "Shared repeat tile cache is unavailable.")?;
        if let Some(tile) = tiles.get(REPEAT_TILES, &key) {
            return Ok(tile);
        }
        let (tile, bytes) = produce()?;
        let tile = Arc::new(tile);
        tiles.insert(REPEAT_TILES, key, tile.clone(), bytes, false);
        Ok(tile)
    }
    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    pub(super) fn finished_gpu_map(&self, group: Group, pixels: usize) {
        self.record(|stats| {
            stats.gpu_groups += 1;
            stats.gpu_map_texels += pixels as u64;
            let maps = stats.gpu_maps_by_group.entry(group.name()).or_default();
            maps.groups += 1;
            maps.texels += pixels as u64;
        });
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn measure(&mut self, cache: Option<Arc<dyn MaterialBakeCache>>) {
        self.recording = Some(Arc::new(Run {
            stats: Mutex::default(),
            cache,
            pngs: Mutex::default(),
        }));
    }

    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    pub(super) fn gpu_enabled(&self) -> bool {
        self.gpu_enabled
    }

    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    pub(super) fn gpu_device(&self) -> Option<&superspec_material_compute::Device> {
        if !self.gpu_enabled {
            return None;
        }
        self.device.get()?.as_deref().ok()
    }

    /// Only a published map graph with scoped terminal keys may dispatch approximate work.
    pub(super) fn select_gpu(&mut self) -> Option<String> {
        if self.cpu_only {
            return None;
        }
        #[cfg(all(
            feature = "authoring",
            target_os = "windows",
            target_env = "msvc",
            target_arch = "x86_64"
        ))]
        if std::env::var("SUPERSPEC_MATERIAL_BACKEND").as_deref() != Ok("cpu") {
            let device = self.device.get_or_init(|| {
                let start = Instant::now();
                let result = superspec_material_compute::device();
                self.record(|stats| stats.gpu_setup_seconds += start.elapsed().as_secs_f64());
                result
            });
            self.record(|stats| match device {
                Ok(device) if stats.gpu_adapter.is_none() => {
                    stats.gpu_adapter = Some(device.identity().to_owned())
                }
                Err(error) if stats.gpu_last_error.is_none() => {
                    stats.gpu_last_error = Some(error.clone())
                }
                _ => {}
            });
            let device = device.as_ref().ok()?;
            self.gpu_enabled = true;
            return Some(super::gpu::fingerprint(device));
        }
        None
    }

    pub(crate) fn stats(&self) -> MaterialBakeStats {
        self.recording
            .as_ref()
            .map_or_else(MaterialBakeStats::default, |run| {
                run.stats.lock().expect("material bake stats").clone()
            })
    }

    pub(super) fn record(&self, record: impl FnOnce(&mut MaterialBakeStats)) {
        if let Some(run) = &self.recording {
            record(&mut run.stats.lock().expect("material bake stats"));
        }
    }

    pub(super) fn record_density_shortfall(
        &self,
        entry: &str,
        receiver: &str,
        requested_texels_per_meter: f64,
        actual_texels_per_meter: f64,
        atlas_dimensions: [usize; 2],
        resolution: usize,
    ) {
        let fraction = actual_texels_per_meter / requested_texels_per_meter;
        if !fraction.is_finite() || fraction >= 1. - 1e-6 {
            return;
        }
        self.record(|stats| {
            const MAX_SAMPLES: usize = 8;
            let summary = &mut stats.density_shortfalls;
            summary.count += 1;
            // Keep the receivers that lost the largest share of their requested density.
            let index = summary.samples.partition_point(|sample| {
                sample.actual_texels_per_meter / sample.requested_texels_per_meter <= fraction
            });
            if index < MAX_SAMPLES {
                if summary.samples.len() == MAX_SAMPLES {
                    summary.samples.pop();
                }
                summary.samples.insert(
                    index,
                    DensityShortfall {
                        entry: entry.to_owned(),
                        receiver: receiver.to_owned(),
                        requested_texels_per_meter,
                        actual_texels_per_meter,
                        atlas_dimensions,
                        resolution,
                    },
                );
            }
        });
    }

    pub(super) fn can_reuse(&self) -> bool {
        self.recording
            .as_ref()
            .is_some_and(|run| run.cache.is_some())
    }

    pub(super) fn encoding_key(
        &self,
        [width, height]: [usize; 2],
        rgba: &[u8],
        compact: bool,
    ) -> Option<ContentKey> {
        self.recording.as_ref()?;
        use sha2::{Digest, Sha256};
        let mut digest = Sha256::new();
        digest.update((width as u64).to_le_bytes());
        digest.update((height as u64).to_le_bytes());
        digest.update([u8::from(compact)]);
        digest.update(rgba);
        Some(digest.finalize().into())
    }

    pub(super) fn encoded_png(&self, key: &ContentKey) -> Option<Arc<BakedImage>> {
        let image = self
            .recording
            .as_ref()?
            .pngs
            .lock()
            .expect("encoded PNG cache")
            .get(ENCODED_PNGS, key)?;
        self.record(|stats| stats.png_cache_hits += 1);
        Some(image)
    }

    pub(super) fn retain_png(&self, key: ContentKey, image: BakedImage) {
        if let Some(run) = &self.recording {
            let bytes = image.resource.bytes.len();
            run.pngs.lock().expect("encoded PNG cache").insert(
                ENCODED_PNGS,
                key,
                Arc::new(image),
                bytes,
                false,
            );
        }
    }

    pub(crate) fn clear_pngs(&self) {
        if let Ok(mut tiles) = self.repeats.lock() {
            *tiles = Store::default();
        }
        if let Some(run) = &self.recording {
            *run.pngs.lock().expect("encoded PNG cache") = Store::default();
        }
    }

    pub(super) fn time(&self, select: fn(&mut MaterialBakeStats) -> &mut f64) -> Timer<'_> {
        Timer(
            self.recording
                .as_ref()
                .filter(|_| !self.batch_job)
                .map(|_| (self, Instant::now(), select)),
        )
    }

    pub(super) fn evaluation<'a>(&'a self, entry: &'a str) -> Evaluation<'a> {
        Evaluation(
            self.recording
                .as_ref()
                .filter(|_| !self.batch_job)
                .map(|_| (self, entry, Instant::now())),
        )
    }

    /// The batch owner records elapsed time once for concurrent evaluation and encoding.
    pub(super) fn batch_job(&self) -> Self {
        Self {
            batch_job: true,
            ..self.clone()
        }
    }

    pub(super) fn load(
        &self,
        key: &ContentKey,
        cpu: Option<&ContentKey>,
        group: Group,
    ) -> Option<BakedReceiver> {
        let cache = self.recording.as_ref()?.cache.as_ref()?;
        let _timer = self.time(|stats| &mut stats.cache_read_seconds);
        let mut baked = cache.load(key).and_then(|bytes| decode(&bytes, group));
        if let Some(cpu) = cpu {
            match &mut baked {
                Some(
                    BakedReceiver::Properties(image)
                    | BakedReceiver::Color { image, .. }
                    | BakedReceiver::Normal(image)
                    | BakedReceiver::Emissive(Some((_, image))),
                ) => image.gpu_produced = true,
                Some(BakedReceiver::Live { images, .. }) => images
                    .iter_mut()
                    .for_each(|image| image.gpu_produced = true),
                None => baked = cache.load(cpu).and_then(|bytes| decode(&bytes, group)),
                _ => {}
            }
        }
        self.record(|stats| {
            if baked.is_some() {
                stats.disk_hits += 1;
            } else {
                stats.disk_misses += 1;
            }
        });
        baked
    }

    pub(super) fn store(&self, key: &ContentKey, baked: &BakedReceiver) {
        if let Some(cache) = self.recording.as_ref().and_then(|run| run.cache.as_ref()) {
            let _timer = self.time(|stats| &mut stats.cache_write_seconds);
            if let Some(bytes) = encode(baked) {
                cache.store(key, &bytes);
            }
        }
    }
}

pub(super) struct Timer<'a>(Option<(&'a BakeRun, Instant, fn(&mut MaterialBakeStats) -> &mut f64)>);

pub(super) struct Evaluation<'a>(Option<(&'a BakeRun, &'a str, Instant)>);

impl Drop for Evaluation<'_> {
    fn drop(&mut self) {
        if let Some((run, entry, start)) = self.0 {
            let elapsed = start.elapsed().as_secs_f64();
            run.record(|stats| {
                stats.evaluation_seconds += elapsed;
                *stats
                    .evaluation_by_entry
                    .entry(entry.to_owned())
                    .or_default() += elapsed;
            });
        }
    }
}

impl Drop for Timer<'_> {
    fn drop(&mut self) {
        if let Some((run, start, select)) = self.0 {
            let seconds = start.elapsed().as_secs_f64();
            run.record(|stats| *select(stats) += seconds);
        }
    }
}

impl MaterialBakeStats {
    pub(super) fn reuse_memory(&mut self) {
        self.memory_hits += 1;
    }
    pub(super) fn evaluated(&mut self, groups: usize) {
        self.groups_evaluated += groups as u64;
    }
}

#[derive(Deserialize, Serialize)]
enum Map {
    Color { blend: bool },
    Normal,
    Properties,
    Emissive(Option<f64>),
    Live(Vec<LiveOperation>),
}

fn encode(baked: &BakedReceiver) -> Option<Vec<u8>> {
    let map = match baked {
        BakedReceiver::Color { blend, .. } => Map::Color { blend: *blend },
        BakedReceiver::Normal(_) => Map::Normal,
        BakedReceiver::Properties(_) => Map::Properties,
        BakedReceiver::Emissive(value) => {
            Map::Emissive(value.as_ref().map(|(strength, _)| *strength))
        }
        BakedReceiver::Live { operations, .. } => Map::Live(operations.clone()),
        _ => return None,
    };
    let images = baked.images();
    let lengths: Vec<_> = images
        .iter()
        .map(|image| image.resource.bytes.len())
        .collect();
    let header = serde_json::to_vec(&(map, lengths)).ok()?;
    let header_len = u32::try_from(header.len()).ok()?;
    let mut bytes = Vec::with_capacity(
        4 + header.len() + images.iter().map(|i| i.resource.bytes.len()).sum::<usize>(),
    );
    bytes.extend(header_len.to_le_bytes());
    bytes.extend(header);
    for image in images {
        bytes.extend_from_slice(&image.resource.bytes);
    }
    Some(bytes)
}

fn decode(mut bytes: &[u8], group: Group) -> Option<BakedReceiver> {
    let (header_len, rest) = bytes.split_first_chunk::<4>()?;
    let (header, images) = rest.split_at_checked(u32::from_le_bytes(*header_len) as usize)?;
    bytes = images;
    let (map, lengths): (Map, Vec<usize>) = serde_json::from_slice(header).ok()?;
    let mut images = Vec::with_capacity(lengths.len());
    for length in lengths {
        let (png, rest) = bytes.split_at_checked(length)?;
        bytes = rest;
        let info = superspec_codec::image::info(png).ok()?;
        if info.mime != "image/png" {
            return None;
        }
        images.push(BakedImage::from_png(png.into(), info.pixels().ok()?));
    }
    if !bytes.is_empty() {
        return None;
    }
    match (group, map, images.len()) {
        (Group::Color, Map::Color { blend }, 1) => Some(BakedReceiver::Color {
            blend,
            image: images.pop()?,
        }),
        (Group::Normal, Map::Normal, 1) => Some(BakedReceiver::Normal(images.pop()?)),
        (Group::Properties, Map::Properties, 1) => Some(BakedReceiver::Properties(images.pop()?)),
        (Group::Emissive, Map::Emissive(None), 0) => Some(BakedReceiver::Emissive(None)),
        (Group::Emissive, Map::Emissive(Some(strength)), 1) if strength > 0. => {
            Some(BakedReceiver::Emissive(Some((strength, images.pop()?))))
        }
        (Group::Live, Map::Live(operations), _) => Some(BakedReceiver::Live { images, operations }),
        _ => None,
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[cfg(all(
        feature = "authoring",
        target_os = "windows",
        target_env = "msvc",
        target_arch = "x86_64"
    ))]
    #[test]
    fn ordinary_sdk_publication_selects_its_device_without_measurement() {
        use crate::authoring::{
            Profile, Session,
            material::tests::{no_assets, request},
        };
        if let Err(error) = superspec_material_compute::device() {
            assert!(
                std::env::var_os("SUPERSPEC_TEST_MATERIAL_GPU").is_none(),
                "{error}"
            );
            return;
        }
        let mut session = Session::default();
        let mut material = request(serde_json::json!({}), 23, 256);
        material.profile = Profile::Preview;
        session.build(&material, 1, &no_assets, &|| false).unwrap();
        assert!(session.material_bake.device.get().is_none());
        material.profile = Profile::Production;
        session.build(&material, 2, &no_assets, &|| false).unwrap();
        assert!(session.material_bake.recording.is_none());
        let device = session
            .material_bake
            .device
            .get()
            .unwrap()
            .as_ref()
            .unwrap()
            .clone();
        // A fresh seed must evaluate real work after the host begins measuring.
        // Keeping the session device avoids opening a second adapter for the same graph.
        session.measure_material_bake(None);
        material.seed += 1;
        session.build(&material, 3, &no_assets, &|| false).unwrap();
        assert!(session.material_bake_stats().gpu_groups > 0);
        assert!(Arc::ptr_eq(
            &device,
            session
                .material_bake
                .device
                .get()
                .unwrap()
                .as_ref()
                .unwrap()
        ));
        let mut cpu = Session::default();
        cpu.set_material_bake_cpu_only(true);
        cpu.measure_material_bake(None);
        cpu.build(&material, 1, &no_assets, &|| false).unwrap();
        assert!(cpu.material_bake.device.get().is_none());
        assert_eq!(cpu.material_bake_stats().gpu_groups, 0);
    }

    #[derive(Default)]
    struct MemoryCache(Mutex<BTreeMap<ContentKey, Vec<u8>>>);
    impl MaterialBakeCache for MemoryCache {
        fn load(&self, key: &ContentKey) -> Option<Vec<u8>> {
            self.0.lock().unwrap().get(key).cloned()
        }
        fn store(&self, key: &ContentKey, bytes: &[u8]) {
            self.0.lock().unwrap().insert(*key, bytes.to_vec());
        }
    }

    #[test]
    fn published_maps_prefer_the_selected_gpu_and_recover_from_legacy_cpu_records() {
        let cache = Arc::new(MemoryCache::default());
        let mut run = BakeRun::default();
        run.measure(Some(cache.clone()));
        let (cpu, gpu, other_gpu) = ([1; 32], [2; 32], [3; 32]);
        let map = |blue| {
            let png = superspec_codec::image::encode(&superspec_codec::image::Image {
                width: 1,
                height: 1,
                rgba: vec![255, 0, blue, 255],
                mime: "image/png",
            })
            .unwrap();
            BakedReceiver::Properties(BakedImage::from_png(png.into(), 1))
        };
        let load = |key: &ContentKey, legacy| {
            let BakedReceiver::Properties(image) =
                run.load(key, legacy, Group::Properties).unwrap()
            else {
                unreachable!()
            };
            (
                superspec_codec::image::decode(&image.resource.bytes)
                    .unwrap()
                    .rgba[2],
                image.gpu_produced,
            )
        };
        run.store(&cpu, &map(64));
        assert_eq!(load(&gpu, Some(&cpu)), (64, false));
        run.store(&gpu, &map(65));
        assert_eq!(load(&gpu, Some(&cpu)), (65, true));
        assert_eq!(load(&other_gpu, Some(&cpu)), (64, false));
        assert_eq!(load(&cpu, None), (64, false));
        cache.store(&gpu, &[0]);
        assert_eq!(load(&gpu, Some(&cpu)), (64, false));
    }
}
