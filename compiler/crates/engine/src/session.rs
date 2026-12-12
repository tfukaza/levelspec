//! Native/browser compilation orchestration and session-owned artifact lifetimes.
pub use crate::assets::image_admission::CacheStats;
use crate::assets::image_admission::{ImageCache, ImageInfo};
use crate::runtime::{dependencies::Runtime, producer_states::ProducerStates};
use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

pub(crate) enum Artifact {
    Source,
    Program(Arc<crate::materialspec::program::Program>),
    Inputs(Arc<crate::materialspec::program::Inputs>),
    /// A decoded source image, keyed by its encoded bytes so parameter edits reuse it.
    Image(Arc<crate::materialspec::program::Image>),
    Receiver(Arc<crate::authoring::receiver::Atlas>),
    Layout(Arc<crate::authoring::ChartRecords>),
    Material(Arc<crate::authoring::material::BakedReceiver>),
    RepeatedMaterial(Arc<crate::authoring::material::repeated::TileMaterial>),
    MaterialMip(String, superspec_model::instances::ImageResource),
    Item(Arc<crate::geometry_recipes::definition::GeneratedItem>),
    Plant(Arc<superspec_model::instances::Model>),
    /// The site-independent part of a grass definition; none for representations without one.
    GrassSpecies(Option<Arc<crate::treespec::scene::GrassLawnSpecies>>),
}

/// Bounded in-memory artifact reuse shared by native preview and the browser worker.
/// Entries never survive a compiler/decoder version change because the session owns them in memory.
pub struct Session {
    pub(crate) page_materials: bool,
    /// The period in meters of the tile a material's receivers share when its recipe states none.
    pub(crate) shared_tile_period: Option<f64>,
    pub(crate) world_limits: superspec_model::composition::Limits,
    pub(crate) world_material_profile: crate::authoring::Profile,
    pub(crate) material_bake: crate::authoring::material::artifacts::BakeRun,
    pub(crate) natives: Option<Arc<dyn crate::geometry_recipes::definition::NativeGenerators>>,
    pub(crate) programs: RefCell<Vec<crate::authoring::CachedProgram>>,
    pub(crate) program_bytes: Cell<usize>,
    pub(crate) authoring_revision: Cell<Option<u64>>,
    pub(crate) runtime: Arc<Runtime<Artifact>>,
    epoch: AtomicU64,
    images: RefCell<ImageCache>,
    pub(crate) producer_states: ProducerStates,
    /// Rows of material bakes evaluated by other sessions, when a host distributes them.
    pub(crate) distribution: RefCell<crate::authoring::material::Distribution>,
    /// Mip levels of decoded material images, shared by every material that samples them.
    pub(crate) mips: crate::materialspec::program::MipCache,
    /// The items a scene project placed last, by model identity, so that an edit regenerates
    /// only the parts whose geometry key changed.
    pub(crate) placed_items:
        RefCell<std::collections::BTreeMap<String, crate::authoring::PlacedItemState>>,
    /// Draft item outputs a world build's catalog session keeps between edits.
    pub(crate) item_memo: Arc<std::sync::Mutex<crate::authoring::item_memo::ItemMemo>>,
}
impl Session {
    /// Zero disables image-admission reuse; other producer partitions keep their independent limits.
    pub fn with_native_generators(
        encoded_byte_limit: usize,
        natives: Option<Arc<dyn crate::geometry_recipes::definition::NativeGenerators>>,
    ) -> Result<Self, String> {
        let images = ImageCache::new(encoded_byte_limit)?;
        let runtime = Arc::new(Runtime::new(128 * 1024 * 1024));
        Ok(Self {
            page_materials: true,
            shared_tile_period: None,
            world_limits: Default::default(),
            world_material_profile: crate::authoring::Profile::Preview,
            material_bake: Default::default(),
            natives,
            programs: RefCell::new(vec![]),
            program_bytes: Cell::new(0),
            authoring_revision: Cell::new(None),
            epoch: AtomicU64::new(0),
            producer_states: ProducerStates::default(),
            distribution: Default::default(),
            mips: Default::default(),
            placed_items: RefCell::new(Default::default()),
            item_memo: Default::default(),
            runtime,
            images: RefCell::new(images),
        })
    }
    /// Retained entries, retained bytes and producer calls, for this session's artifact
    /// store and then for the catalog session a world build keeps beside it.
    pub fn artifact_usage(&self) -> [(usize, usize, u64); 2] {
        let catalog = self
            .producer_states
            .peek(|catalog: &std::sync::Mutex<Session>| {
                catalog.lock().map(|session| session.runtime.usage()).ok()
            })
            .flatten()
            .unwrap_or_default();
        [self.runtime.usage(), catalog]
    }
    pub fn stats(&self) -> CacheStats {
        self.images.borrow().stats()
    }
    /// Enable spatial pages for high-density architectural finishes.
    pub fn set_material_paging(&mut self, enabled: bool) {
        self.page_materials = enabled;
    }
    /// Give every receiver of a material one repeating tile of this period in meters, in place of
    /// its own raster. Whatever a recipe paints from one receiver's edges, features, shape or
    /// position is left out of the tile.
    pub fn set_shared_material_tiles(&mut self, period: Option<f64>) {
        self.shared_tile_period = period.filter(|period| (0.01..=10_000.).contains(period));
    }
    /// Set the host memory allowance for composition, independently of delivered asset limits.
    pub fn set_retained_world_budget(&mut self, bytes: Option<usize>) {
        self.world_limits.retained_bytes = bytes.unwrap_or(usize::MAX);
    }
    /// Set the material bake budget for subsequent authored WorldSpec scenes.
    pub fn set_world_material_profile(&mut self, profile: crate::authoring::Profile) {
        self.world_material_profile = profile;
        if let Ok(mut memo) = self.item_memo.lock() {
            memo.settings(self.item_settings());
        }
    }
    /// Measure an authored bake and optionally reuse its encoded maps through a host cache.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn measure_material_bake(
        &mut self,
        cache: Option<Arc<dyn crate::authoring::MaterialBakeCache>>,
    ) {
        self.material_bake.measure(cache);
    }

    /// Use CPU reference arithmetic for this session's published material maps.
    /// By default native publication selects hardware automatically.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn set_material_bake_cpu_only(&mut self, cpu_only: bool) {
        self.material_bake.cpu_only = cpu_only;
    }

    pub fn material_bake_stats(&self) -> crate::authoring::MaterialBakeStats {
        self.material_bake.stats()
    }
    pub fn clear(&self) -> Result<(), String> {
        self.begin_build();
        let artifacts = self.runtime.clear();
        self.producer_states.clear();
        self.distribution.borrow_mut().reset();
        self.mips.clear();
        self.material_bake.clear_pngs();
        self.images.borrow_mut().clear();
        self.programs.borrow_mut().clear();
        self.placed_items.borrow_mut().clear();
        if let Ok(mut memo) = self.item_memo.lock() {
            memo.clear();
        }
        self.program_bytes.set(0);
        self.authoring_revision.set(None);
        artifacts.map_err(Into::into)
    }
    pub(crate) fn validate_image(&self, bytes: &[u8]) -> Result<ImageInfo, String> {
        self.images.borrow_mut().validate(bytes)
    }
    pub(crate) fn begin_build(&self) -> u64 {
        let epoch = self.epoch.fetch_add(1, Ordering::AcqRel) + 1;
        self.runtime.begin(epoch).expect("session epochs increase");
        epoch
    }
    /// Starts one world build in the session that serves its catalog requests. What the
    /// build uses stays retained until the next one starts, whatever the order of its requests.
    pub(crate) fn begin_world_build(&self) {
        self.runtime.keep_current();
        if let Ok(mut memo) = self.item_memo.lock() {
            memo.begin(self.item_settings());
        }
    }
    /// The settings an item build can read besides its request.
    pub(crate) fn item_settings(&self) -> String {
        format!(
            "{:?}",
            (
                self.page_materials,
                self.shared_tile_period,
                self.world_limits,
                self.world_material_profile,
            )
        )
    }
    pub(crate) fn build_epoch(&self) -> u64 {
        self.epoch.load(Ordering::Acquire)
    }
}
