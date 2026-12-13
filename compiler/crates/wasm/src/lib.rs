use std::collections::BTreeMap;
use superspec_engine::worldspec::shipped::library_dependencies_with;
use wasm_bindgen::prelude::*;
mod authoring;
mod recipe;
mod staged;
pub use authoring::Authoring;

fn library_assets_json(
    assets: superspec_model::library_assets::LibraryDependencies,
    detailed: Option<bool>,
) -> String {
    if detailed == Some(true) {
        serde_json::to_string(&assets)
    } else {
        serde_json::to_string(&assets.required)
    }
    .expect("finite asset identities")
}

fn admitted_packet(bytes: Vec<u8>) -> Result<Vec<u8>, JsValue> {
    superspec_model::packet::validate_prefix(&bytes, bytes.len())
        .map_err(|message| JsValue::from_str(&message))?;
    Ok(bytes)
}

#[cfg(all(target_arch = "wasm32", feature = "threads"))]
pub use wasm_bindgen_rayon::init_thread_pool;

// `--features alloc-stats` counts the heap for `memory_stats`.
#[cfg(feature = "alloc-stats")]
#[global_allocator]
static ALLOCATOR: levelspec_alloc_stats::Counting = levelspec_alloc_stats::Counting::SYSTEM;

/// The module's memory as JSON: `linear`, the bytes of linear memory (which never shrinks), and
/// with the `alloc-stats` feature `heap` and `peak`, the heap bytes held now and the most held
/// since the last call that passed `reset`. Without the feature those two are null.
#[wasm_bindgen]
pub fn memory_stats(reset: Option<bool>) -> String {
    #[cfg(target_arch = "wasm32")]
    let linear = core::arch::wasm32::memory_size(0) as u64 * 65536;
    #[cfg(not(target_arch = "wasm32"))]
    let linear = 0u64;
    #[cfg(feature = "alloc-stats")]
    let (heap, peak) = {
        let stats = levelspec_alloc_stats::stats();
        if reset == Some(true) {
            levelspec_alloc_stats::reset_peak();
        }
        (Some(stats.current), Some(stats.peak))
    };
    #[cfg(not(feature = "alloc-stats"))]
    let (heap, peak) = {
        let _ = reset;
        (None::<usize>, None::<usize>)
    };
    serde_json::json!({ "linear": linear, "heap": heap, "peak": peak }).to_string()
}

/// One coarse call; returned bytes are copied into a JS-owned transferable buffer.
#[wasm_bindgen]
pub fn compile_packet(source: &str, revision: u32) -> Vec<u8> {
    superspec_engine::compile_packet(source, revision)
}

/// Prepare camera-independent Gaussian draws from the same standalone plant as the native CLI.
#[wasm_bindgen]
pub fn prepare_gaussian(
    name: &str,
    source: &str,
    site: Option<String>,
) -> Result<Vec<u8>, JsValue> {
    let scene = superspec_engine::treespec::scene::compile_gaussian_input(
        name,
        source.as_bytes(),
        site.as_deref().map(str::as_bytes),
        &|path| Err(format!("Missing foliage companion {path}.")),
        &|| false,
    )
    .map_err(|error| JsValue::from_str(&error))?;
    superspec_engine::treespec::looks::gaussian::packet(&scene, &|| false)
        .map_err(|error| JsValue::from_str(&error))
}

/// Prepare the illustrated draw batches of one editable TreeSpec carrier.
#[wasm_bindgen]
pub fn prepare_canopy(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    superspec_engine::treespec::looks::prepared::preview(input, &|| false)
        .map_err(|error| JsValue::from_str(&error))
}

/// Prepare the shared opaque-pigment and alpha stamp for illustrated leaves.
#[wasm_bindgen]
pub fn prepare_canopy_stamp() -> Result<Vec<u8>, JsValue> {
    superspec_engine::treespec::looks::canopy::stamp::raster(&|| false)
        .map(|image| image.rgba)
        .map_err(|error| JsValue::from_str(&error))
}

/// Prepare the repeatable normal and tone tile used by painted foliage.
#[wasm_bindgen]
pub fn prepare_stroke_normals(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    superspec_engine::treespec::looks::canopy::stroke_normals::preview(input, &|| false)
        .map_err(|error| JsValue::from_str(&error))
}

/// Prepare the foliage atlas channels on the shared compiler worker.
#[wasm_bindgen]
pub fn prepare_foliage_atlas(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    superspec_engine::treespec::looks::canopy::card_atlas::preview(input, &|| false)
        .map_err(|error| JsValue::from_str(&error))
}

/// Prepare the core and card draws for an editable painted mass.
#[wasm_bindgen]
pub fn prepare_mass(input: &[u8]) -> Result<Vec<u8>, JsValue> {
    superspec_engine::treespec::looks::density::packet(input, &|| false)
        .map_err(|error| JsValue::from_str(&error))
}

/// Browser-owned asset bytes remain in a worker-local compiler session.
#[wasm_bindgen]
#[derive(Default)]
pub struct Compiler {
    assets: BTreeMap<String, Vec<u8>>,
    /// The snapshot `clear_assets` replaced, kept until the next preview so that an asset
    /// supplied again with the same bytes keeps its version.
    stale: BTreeMap<String, Vec<u8>>,
    asset_version: u64,
    session: superspec_engine::Session,
    preview: superspec_engine::studiospec::preview::Preview,
    staged: staged::StagedExport,
    cancellable: bool,
}

#[wasm_bindgen]
impl Compiler {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    /// Version of the layout check performed before a packet crosses into JavaScript.
    pub fn packet_layout_version(&self) -> u32 {
        1
    }

    /// Enables cooperative cancellation by the preview worker.
    pub fn set_cancellable(&mut self, enabled: bool) {
        self.cancellable = enabled;
    }

    pub fn set_asset(&mut self, name: String, bytes: &[u8]) -> Result<(), JsValue> {
        let previous = self.assets.get(&name).map_or(0, Vec::len);
        let total = self.assets.values().map(Vec::len).sum::<usize>() - previous + bytes.len();
        if let Err(message) = admit_asset(
            bytes.len(),
            total,
            self.assets.len(),
            self.assets.contains_key(&name),
        ) {
            return Err(JsValue::from_str(&message));
        }
        let kept = self.stale.remove(&name).filter(|old| old == bytes);
        if kept.is_none() && self.assets.get(&name).is_none_or(|old| old != bytes) {
            self.asset_version += 1;
            self.preview
                .asset_versions
                .insert(name.clone(), self.asset_version);
        }
        self.assets
            .insert(name, kept.unwrap_or_else(|| bytes.to_vec()));
        Ok(())
    }

    pub fn compile(&self, source: &str, revision: u32) -> Result<Vec<u8>, JsValue> {
        let result = self.session.compile(source, revision, &|path| {
            self.assets
                .get(path)
                .cloned()
                .ok_or_else(|| format!("Asset {path} was not supplied."))
        });
        admitted_packet(superspec_engine::result_packet(result, revision))
    }

    /// Sends complete metadata with only changed geometry and encoded assets.
    pub fn compile_update(&mut self, source: &str, revision: u32) -> Result<Vec<u8>, JsValue> {
        self.compile_update_against(source, revision, self.preview.revision(), None, None)
    }

    /// The browser may have discarded an update produced by this worker.
    pub fn compile_update_against(
        &mut self,
        source: &str,
        revision: u32,
        base_revision: Option<u32>,
        batch_spans: Option<bool>,
        foliage_mass_refs: Option<bool>,
    ) -> Result<Vec<u8>, JsValue> {
        self.preview.compact = false;
        self.preview_update(
            source,
            revision,
            base_revision,
            batch_spans,
            foliage_mass_refs,
            None,
        )
        .map_err(|e| {
            JsValue::from_str(&format!(
                "{}:{} {} — {}",
                e.source.line, e.source.column, e.code, e.message
            ))
        })
    }

    /// Returns an accepted scene update or a diagnostic scene packet. A rejection retains the baseline.
    pub fn preview_packet(
        &mut self,
        source: &str,
        revision: u32,
        base_revision: Option<u32>,
        batch_spans: Option<bool>,
        foliage_mass_refs: Option<bool>,
    ) -> Result<Vec<u8>, JsValue> {
        self.preview.compact = false;
        self.admit_preview(
            source,
            revision,
            base_revision,
            batch_spans,
            foliage_mass_refs,
            false,
        )
    }

    /// Returns the quick editable preview with procedural material bakes deferred.
    pub fn preview_draft_packet(
        &mut self,
        source: &str,
        revision: u32,
        base_revision: Option<u32>,
        batch_spans: Option<bool>,
        foliage_mass_refs: Option<bool>,
    ) -> Result<Vec<u8>, JsValue> {
        self.preview.compact = false;
        self.admit_preview(
            source,
            revision,
            base_revision,
            batch_spans,
            foliage_mass_refs,
            true,
        )
    }

    /// Sends compact Draft updates as one flat scene each instead of chunks of the kept parts.
    pub fn set_flat_draft(&mut self, flat: bool) {
        self.preview.flat_draft = flat;
    }

    /// Sends chunked Draft updates before their findings and context are known; the worker asks
    /// for them with `preview_settle_packet` once the update is posted.
    pub fn set_deferred(&mut self, deferred: bool) {
        self.preview.defer = deferred;
    }

    /// Whether the last accepted update waits for `preview_settle_packet`.
    pub fn preview_settling(&self) -> bool {
        self.preview.settling()
    }

    /// The settle update of the last compact Draft update that waits for one: its findings and
    /// architecture context. Undefined when there is none to send. A cancelled settle throws and
    /// can be asked for again until the next update.
    pub fn preview_settle_packet(&mut self) -> Result<Option<Vec<u8>>, JsValue> {
        let cancellable = self.cancellable;
        // The update's assets are still supplied: a settle may build its source again.
        let assets = &self.assets;
        self.preview
            .settle(
                &self.session,
                &|name| {
                    assets
                        .get(name)
                        .cloned()
                        .ok_or_else(|| format!("Asset {name} was not supplied."))
                },
                &|| authoring::cancelled_by_host(cancellable),
            )
            .map_err(|error| JsValue::from_str(&format!("{}: {}", error.code, error.message)))
    }

    /// Sends an editor-only Draft update with shared local draw resources.
    pub fn preview_compact_packet(
        &mut self,
        source: &str,
        revision: u32,
        base_revision: Option<u32>,
    ) -> Result<Vec<u8>, JsValue> {
        self.preview.compact = true;
        let bytes = self
            .preview_update(
                source,
                revision,
                base_revision,
                Some(true),
                Some(true),
                Some(true),
            )
            .unwrap_or_else(|error| superspec_engine::result_packet(Err(error), revision));
        if bytes.starts_with(&superspec_model::updates::compact::MAGIC)
            || bytes.starts_with(&superspec_model::updates::chunks::MAGIC)
        {
            Ok(bytes)
        } else {
            admitted_packet(bytes)
        }
    }

    fn admit_preview(
        &mut self,
        source: &str,
        revision: u32,
        base_revision: Option<u32>,
        batch_spans: Option<bool>,
        foliage_mass_refs: Option<bool>,
        draft_materials: bool,
    ) -> Result<Vec<u8>, JsValue> {
        let bytes = self
            .preview_update(
                source,
                revision,
                base_revision,
                batch_spans,
                foliage_mass_refs,
                Some(draft_materials),
            )
            .unwrap_or_else(|error| superspec_engine::result_packet(Err(error), revision));
        admitted_packet(bytes)
    }

    /// Runs physical and sampled navigation checks without procedural material baking.
    pub fn validate(&self, source: &str, revision: u32) -> String {
        let result = self.session.compile_collision(source, revision, &|path| {
            self.assets
                .get(path)
                .cloned()
                .ok_or_else(|| format!("Asset {path} was not supplied."))
        });
        match result {
            Ok(scene) => match superspec_engine::studiospec::audit::check(scene, &|| false) {
                Ok(checked) => serde_json::to_string(&checked.manifest.validation)
                    .expect("finite validation report"),
                Err(error) => {
                    serde_json::json!({"success":false,"error":error,"diagnostics":[]}).to_string()
                }
            },
            Err(diagnostic) => {
                serde_json::json!({"success":false,"diagnostics":[diagnostic]}).to_string()
            }
        }
    }

    /// Drops the prior asset snapshot before installing the next; admission cache owns its own bound.
    pub fn clear_assets(&mut self) {
        self.stale = std::mem::take(&mut self.assets);
    }
    pub fn cache_stats(&self) -> String {
        serde_json::to_string(&self.session.cache_stats()).expect("finite cache counters")
    }
    /// Coarse dependency batch: procedural scenes preload the shipped library once per worker.
    /// User companion files remain explicit inputs. Malformed AML needs no library images; the
    /// host's following compile() reports its diagnostic with the source location.
    pub fn library_assets(&self, source: &str, detailed: Option<bool>) -> String {
        let images = library_dependencies_with(source, &|name| {
            self.assets
                .get(name)
                .map(|bytes| std::sync::Arc::from(bytes.as_slice()))
                .ok_or_else(|| format!("Asset {name} was not supplied."))
        })
        .unwrap_or_default();
        library_assets_json(images, detailed)
    }

    /// Whether two sources can share browser library discovery for one companion snapshot.
    pub fn same_library_inputs(&self, before: &str, after: &str) -> bool {
        superspec_engine::studiospec::preview::same_library_inputs(before, after)
    }

    /// Draft discovery reports which supplied inputs could change its result after mounting.
    pub fn draft_library_assets(&self, source: &str) -> String {
        let inputs = std::cell::RefCell::new(std::collections::BTreeSet::new());
        let dependencies = library_dependencies_with(source, &|name| {
            inputs.borrow_mut().insert(name.to_owned());
            self.assets
                .get(name)
                .map(|bytes| std::sync::Arc::from(bytes.as_slice()))
                .ok_or_else(|| format!("Asset {name} was not supplied."))
        })
        .unwrap_or_default();
        serde_json::json!({
            "required": dependencies.required,
            "optional": dependencies.optional,
            "discoveryInputs": inputs.into_inner(),
        })
        .to_string()
    }
    /// Exports using the same portable implementation as the native CLI, with no renderer readback.
    /// `ktx2` stores textures as KTX2 (await `prepareTextures` first); otherwise PNG.
    pub fn export_glb(
        &self,
        source: &str,
        collision: bool,
        ktx2: bool,
    ) -> Result<Vec<u8>, JsValue> {
        let scene = export_scene(self, source, collision)?;
        let scene = if !collision {
            scene
                .derive(|scene| superspec_export::prepare_lightmap(scene, &|| false))
                .map_err(|e| JsValue::from_str(&e))?
        } else {
            scene
        };
        superspec_export::glb(
            &scene,
            &superspec_export::Options {
                purpose: if collision {
                    superspec_export::Purpose::Collision
                } else {
                    superspec_export::Purpose::Visual
                },
                textures: textures(ktx2),
                ..Default::default()
            },
        )
        .map_err(|e| JsValue::from_str(&e))
    }

    pub fn export_asset_inputs(&self, source: &str) -> Result<Vec<u8>, JsValue> {
        let scene = export_scene(self, source, false)?;
        levelspec_interchange::encode(&scene, &|| false).map_err(|error| JsValue::from_str(&error))
    }

    /// Stages a visual KTX2 export so the host can encode its textures in parallel workers;
    /// returns the texture list (see `StagedExport::stage`). Then `staged_texture` for each
    /// source, `encodeTexture` elsewhere, and `finish_glb`.
    pub fn stage_glb(&mut self, source: &str) -> Result<String, JsValue> {
        let scene = export_scene(self, source, false)?;
        let scene = scene
            .derive(|scene| superspec_export::prepare_lightmap(scene, &|| false))
            .map_err(|e| JsValue::from_str(&e))?;
        self.staged.stage(scene.into_scene())
    }
    pub fn staged_texture(&self, index: usize) -> Result<Vec<u8>, JsValue> {
        self.staged.source(index)
    }
    pub fn finish_glb(&mut self, encoded: &[u8], lengths: &[u32]) -> Result<Vec<u8>, JsValue> {
        self.staged.finish(encoded, lengths)
    }

    /// JSON file pairs carry the OBJ, MTL and original diffuse image bytes together.
    pub fn export_obj_files(&self, source: &str) -> Result<String, JsValue> {
        let scene = export_scene(self, source, false)?;
        let object = superspec_export::obj(&scene, &Default::default())
            .map_err(|e| JsValue::from_str(&e))?;
        let mut files = vec![
            ("scene.obj".to_owned(), object.geometry),
            ("scene.mtl".to_owned(), object.materials),
        ];
        files.extend(object.textures);
        serde_json::to_string(&files).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn export_plan(&self, source: &str) -> Result<Vec<u8>, JsValue> {
        let scene = export_scene(self, source, true)?;
        superspec_export::svg_plan(&scene, &Default::default()).map_err(|e| JsValue::from_str(&e))
    }
}

impl Compiler {
    fn preview_update(
        &mut self,
        source: &str,
        revision: u32,
        base_revision: Option<u32>,
        batch_spans: Option<bool>,
        foliage_mass_refs: Option<bool>,
        draft_materials: Option<bool>,
    ) -> Result<Vec<u8>, superspec_types::diagnostic::Diagnostic> {
        self.preview.batch_spans = batch_spans.unwrap_or(false);
        self.preview.foliage_mass_refs = foliage_mass_refs.unwrap_or(false);
        self.preview.draft_materials = draft_materials.unwrap_or(false);
        self.stale.clear();
        self.preview.update(
            &self.session,
            source,
            revision,
            base_revision,
            &|name| {
                self.assets
                    .get(name)
                    .cloned()
                    .ok_or_else(|| format!("Asset {name} was not supplied."))
            },
            &|| authoring::cancelled_by_host(self.cancellable),
        )
    }
}

fn export_scene(
    compiler: &Compiler,
    source: &str,
    collision: bool,
) -> Result<superspec_engine::studiospec::audit::Audited, JsValue> {
    let assets = |path: &str| {
        compiler
            .assets
            .get(path)
            .cloned()
            .ok_or_else(|| format!("Asset {path} was not supplied."))
    };
    let scene = if collision {
        compiler.session.compile_collision(source, 0, &assets)
    } else {
        compiler.session.compile(source, 0, &assets)
    }
    .map_err(|e| JsValue::from_str(&e.to_string()))?;
    superspec_engine::studiospec::audit::audit(
        scene,
        &|| false,
        "Declared validation requirements failed.",
    )
    .map_err(|e| JsValue::from_str(&e))
}

/// Loads the KTX2 texture codec, a separate embedded module of about 2 MB. Await it once per
/// worker before an export that stores KTX2 textures; later calls resolve immediately.
#[wasm_bindgen(js_name = prepareTextures)]
pub async fn prepare_textures() {
    superspec_codec::ktx2::prepare().await;
}

/// The shared companion allowances, with messages that name the exceeded limit.
pub(crate) fn admit_asset(
    bytes: usize,
    total: usize,
    count: usize,
    replacing: bool,
) -> Result<(), String> {
    use superspec_types::limits::{MAX_COMPANION_BYTES, MAX_COMPANIONS, MAX_FILE_BYTES};
    if bytes > MAX_FILE_BYTES {
        Err(format!(
            "A file exceeds the {} MiB limit.",
            MAX_FILE_BYTES >> 20
        ))
    } else if total > MAX_COMPANION_BYTES {
        Err(format!(
            "Files exceed the {} MiB total limit.",
            MAX_COMPANION_BYTES >> 20
        ))
    } else if count >= MAX_COMPANIONS && !replacing {
        Err(format!("More than {MAX_COMPANIONS} files were supplied."))
    } else {
        Ok(())
    }
}

pub(crate) fn textures(ktx2: bool) -> superspec_export::Textures {
    if ktx2 {
        superspec_export::Textures::Ktx2
    } else {
        superspec_export::Textures::Png
    }
}
