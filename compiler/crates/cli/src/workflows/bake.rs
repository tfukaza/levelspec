//! `superspec bake`: the lighting baker's file adapter. An AML scene is compiled, audited,
//! unwrapped and baked from its compiled form, and published as a GLB carrying its lightmap,
//! probes and reflections. A staged scene (`--stage DIR`), for hosts that hold only a GLB, is
//! read from `DIR/stage.json` and its results are written beside it for the host to attach.
use super::*;
use pages::{Pages, Source, copy_cancellable};
use sha2::{Digest, Sha256};
use std::{io, sync::Arc};
use superspec_engine::authoring::Profile;
use superspec_engine::lighting::{
    self,
    baker::{self, Request, Results},
};
use superspec_export::baked;
use superspec_export::lightmap::{self, PlanSettings, ReceiverPolicy};
use superspec_types::bake::{MAX_PROBE_SPACING, ProbeGrid, Stage};
use superspec_types::lighting::{
    GlobalIllumination, Lighting, ProbeEncoding, ProbeLayout, ReflectionBake,
};
mod cache;
mod delivery;
mod material_cache;
mod pages;
pub(crate) mod studio_input;

/// A staged request holds a city's reflectors, so it is allowed far more than an AML source.
const MAX_STAGE_BYTES: usize = 1 << 30;

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BakeBudget {
    texels_per_meter: Option<f64>,
    /// Fraction of the authored lightmap density, for a tier that states no density of its own.
    texel_density_scale: Option<f64>,
    max_samples: Option<u32>,
    shadow_max_samples: Option<u32>,
    target_error: Option<f64>,
    bounces: Option<u32>,
    probe_spacing: Option<f64>,
    probe_samples: Option<u16>,
    reflections: Option<ReflectionBake>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Tier {
    name: String,
    resolution: Option<u32>,
    budget: Option<BakeBudget>,
    probes: Option<f64>,
    reflections: Option<usize>,
    /// The authored LOD level the tier delivers first, which its lightmaps cover.
    lit_level: Option<usize>,
}

#[derive(Clone)]
struct AuthoredSettings {
    record: Option<Lighting>,
    budget: Option<BakeBudget>,
    receiver_override: Option<ReceiverPolicy>,
    page_override: Option<u32>,
    spacing: Option<f64>,
    panorama: Option<usize>,
    lit_level: usize,
    tree_transport: bool,
    reflections_only: bool,
    ultra: bool,
    game: bool,
    plan_only: bool,
}

struct Provenance {
    material_profile: Profile,
    material_bake: superspec_engine::authoring::MaterialBakeStats,
    material_cache_publish_seconds: f64,
    material_cache_report: Option<material_cache::Report>,
    inputs: Option<serde_json::Value>,
    compile_seconds: f64,
    audit_seconds: f64,
    prepared_seconds: f64,
    gameplay: Option<(Vec<u8>, Vec<u8>)>,
}

impl BakeBudget {
    fn apply(self, record: &mut Lighting) -> Result<(), String> {
        let mut bake = record.bake();
        if let Some(scale) = self.texel_density_scale {
            if !(scale > 0. && scale <= 1.) {
                return Err("texelDensityScale must be above 0 and at most 1.".into());
            }
            // Below two texels a metre a chart no longer holds a contact shadow.
            bake.texels_per_meter = (bake.texels_per_meter * scale).max(bake.texels_per_meter.min(2.));
        }
        bake.texels_per_meter = self.texels_per_meter.unwrap_or(bake.texels_per_meter);
        // A tier's ordinary cap also replaces the inherited shadow reserve unless the tier
        // supplies its own. This keeps an authored desktop reserve out of mobile budgets.
        if self.max_samples.is_some() || self.shadow_max_samples.is_some() {
            bake.shadow_max_samples = self.shadow_max_samples;
        }
        bake.max_samples = self.max_samples.unwrap_or(bake.max_samples);
        bake.target_error = self.target_error.unwrap_or(bake.target_error);
        bake.bounces = self.bounces.unwrap_or(bake.bounces);
        bake.probe_spacing = self.probe_spacing.or(bake.probe_spacing);
        bake.reflections = self.reflections.or(bake.reflections);
        record.indirect_lighting.probe_samples = self
            .probe_samples
            .unwrap_or(record.indirect_lighting.probe_samples);
        record.bake = Some(bake);
        let findings = record.validate();
        if findings.is_empty() {
            return Ok(());
        }
        Err(findings
            .iter()
            .map(|finding| format!("{}: {}", finding.field, finding.message))
            .collect::<Vec<_>>()
            .join("\n"))
    }
}

pub(super) fn run(arguments: &Arguments, result: &mut CommandResult) -> Result<(), String> {
    let plan_only = arguments.flags.contains("--plan");
    let receiver_override = match arguments.text("--receivers")? {
        Some("all") => Some(ReceiverPolicy::All),
        Some("hybrid") => Some(ReceiverPolicy::Hybrid),
        None => None,
        Some(_) => return Err("--receivers takes all or hybrid.".into()),
    };
    let tree_transport = !arguments.flags.contains("--no-tree-transport");
    let reflections_only = arguments.flags.contains("--reflections-only");
    let ultra = arguments.flags.contains("--ultra");
    let game = arguments.flags.contains("--game");
    let materials_only = arguments.flags.contains("--materials-only");
    if materials_only
        && (!(game || ultra)
            || plan_only
            || reflections_only
            || ["--stage", "--game-tiers", "--out"]
                .iter()
                .any(|key| arguments.values.contains_key(*key)))
    {
        return Err(
            "--materials-only takes an authored --game or --ultra scene and reports to stdout."
                .into(),
        );
    }
    let capacity = arguments
        .text("--material-cache-mib")?
        .map(|mib| {
            if !arguments.values.contains_key("--cache") || plan_only || !(game || ultra) {
                return Err("--material-cache-mib requires --cache and a game or ultra bake.");
            }
            mib.parse::<u64>()
                .ok()
                .filter(|mib| *mib > 0)
                .and_then(|mib| mib.checked_mul(1024 * 1024))
                .ok_or("--material-cache-mib takes a positive whole number of MiB.")
        })
        .transpose()?;
    let group = arguments
        .text("--game-tiers")?
        .map(serde_json::from_str::<Vec<Tier>>)
        .transpose()
        .map_err(|error| format!("Invalid --game-tiers: {error}"))?;
    if let Some(tiers) = &group {
        if !game
            || ultra
            || reflections_only
            || plan_only
            || arguments.values.contains_key("--stage")
        {
            return Err("--game-tiers requires an authored --game bake.".into());
        }
        let mut names = BTreeSet::new();
        if tiers.is_empty()
            || tiers.iter().any(|tier| {
                tier.name.is_empty()
                    || !tier
                        .name
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    || !names.insert(&tier.name)
            })
        {
            return Err(
                "Game tiers need unique lowercase names using letters, digits or hyphens.".into(),
            );
        }
    }
    let budget = arguments
        .text("--bake-budget")?
        .map(serde_json::from_str::<BakeBudget>)
        .transpose()
        .map_err(|error| format!("Invalid --bake-budget: {error}"))?;
    if budget.is_some() && (ultra || arguments.values.contains_key("--stage")) {
        return Err("--bake-budget applies to an authored real-time scene.".into());
    }
    if ultra && game {
        return Err("Choose a game delivery or a still-capture bake.".into());
    }
    let page_override = arguments
        .values
        .contains_key("--resolution")
        .then(|| {
            arguments
                .integer("--resolution", 0)
                .and_then(|size| u32::try_from(size).map_err(|e| e.to_string()))
        })
        .transpose()?;
    let spacing = arguments
        .text("--probes")?
        .map(str::parse::<f64>)
        .transpose();
    let spacing = spacing.map_err(|_| "--probes takes a spacing in meters.")?;
    let panorama = arguments
        .text("--reflections")?
        .map(str::parse::<usize>)
        .transpose();
    let panorama = panorama.map_err(|_| "--reflections takes a panorama width in pixels.")?;
    let record = match arguments.values.get("--lighting") {
        Some(file) => Some(read_record(&path(file)?)?),
        None => None,
    };
    if let Some(stage) = arguments.values.get("--stage") {
        if !arguments.paths.is_empty() {
            return Err("Bake takes either a scene or --stage, not both.".into());
        }
        if arguments.values.contains_key("--world-memory-mib") {
            return Err("--world-memory-mib applies to authored scenes.".into());
        }
        if arguments.values.contains_key("--cache") {
            return Err("The lighting cache applies to an authored AML scene.".into());
        }
        if ultra {
            return Err("Ultra capture baking uses an authored AML scene.".into());
        }
        if game {
            return Err("Game delivery baking uses an authored AML scene.".into());
        }
        if reflections_only {
            return Err("For a staged reflection bake set reflections in stage.json and omit lightmap and probes.".into());
        }
        return staged(
            &path(stage)?,
            record,
            plan_only,
            receiver_override.unwrap_or(ReceiverPolicy::Hybrid),
            result,
        );
    }
    let output = arguments.values.get("--out").map(|v| path(v)).transpose()?;
    if group.is_some() {
        let folder = output.as_ref().ok_or("Bake requires --out <directory>.")?;
        if folder.try_exists().map_err(|e| e.to_string())? {
            return Err("Choose a new output directory for an atomic multi-tier game bake.".into());
        }
    }
    let input = path(
        arguments
            .paths
            .first()
            .ok_or("Bake requires a scene or --stage <dir>.")?,
    )?;
    result.source = Some(input.clone());
    let started = std::time::Instant::now();
    let studio = studio_input::load(&input)?;
    let source = match &studio {
        Some(studio) => studio.source.clone(),
        None => read_source(&input).map_err(|e| e.to_string())?,
    };
    let parent = input
        .parent()
        .ok_or("The scene needs a parent directory.")?;
    let mut session = superspec_engine::Session::default();
    let world_memory_budget = arguments
        .text("--world-memory-mib")?
        .map(|mib| {
            mib.parse::<usize>()
                .ok()
                .filter(|mib| *mib > 0)
                .and_then(|mib| mib.checked_mul(1024 * 1024))
                .ok_or("--world-memory-mib takes a positive whole number of MiB.")
        })
        .transpose()?;
    // Offline builds can retain their complete authored world. Constrained hosts may opt into a quota.
    session.set_retained_world_budget(world_memory_budget);
    // Receivers of one material share a repeating tile of this period, in place of their own rasters.
    let shared_tiles = arguments
        .text("--shared-material-tiles")?
        .map(|meters| {
            meters
                .parse::<f64>()
                .ok()
                .filter(|meters| (0.01..=10_000.).contains(meters))
                .ok_or("--shared-material-tiles takes a tile period in meters.")
        })
        .transpose()?;
    session.set_shared_material_tiles(shared_tiles);
    let material_cache = if (game || ultra) && !plan_only {
        arguments
            .values
            .get("--cache")
            .map(|root| path(root))
            .transpose()?
            .and_then(
                |root| match material_cache::Cache::open(&root.join("materials"), capacity) {
                    Ok(cache) => Some(Arc::new(cache)),
                    Err(error) => {
                        eprintln!(
                            "Material bake cache unavailable in {}: {error}",
                            root.display()
                        );
                        None
                    }
                },
            )
    } else {
        None
    };
    session.measure_material_bake(
        material_cache
            .clone()
            .map(|cache| cache as Arc<dyn superspec_engine::authoring::MaterialBakeCache>),
    );
    let snapshot = crate::review_inputs::Snapshot::default();
    let mut material_profile = if ultra {
        Profile::Ultra
    } else if game {
        Profile::Production
    } else {
        Profile::Preview
    };
    let load = |name: &str| match &studio {
        Some(studio) => studio.asset(name),
        None => assets::read(parent, name),
    };
    let asset = |name: &str| snapshot.read(name, || load(name));
    eprintln!("Compiling scene and preparing materials…");
    let scene = if let Some(studio) = studio.as_ref().filter(|studio| studio.is_composed()) {
        let mut project = studio.project()?;
        if game || ultra {
            // The delivery mode controls the same compiler in both input paths.
            project.profile = material_profile;
        } else {
            material_profile = project.profile;
        }
        let output = session
            .build_project(&project, 0, &|name| asset(name).map(Arc::from), &cancelled)
            .map_err(|diagnostics| studio_input::diagnostics(&diagnostics))?;
        studio.scene(&output)?
    } else {
        session.set_world_material_profile(material_profile);
        session
            .compile_cancellable(&source, 0, &asset, true, &cancelled)
            .map_err(|e| e.to_string())?
    };
    let material_cache_publish_started = std::time::Instant::now();
    let material_cache_report = material_cache.and_then(|cache| cache.finish());
    let material_cache_publish_seconds = material_cache_publish_started.elapsed().as_secs_f64();
    let compile_seconds = started.elapsed().as_secs_f64();
    let material_bake = session.material_bake_stats();
    drop(session);
    // Receivers of one material class share sheets, so the draw plan can merge them.
    let mut scene = scene;
    if !arguments.flags.contains("--no-material-sheets") {
        let sheets = scene.share_material_sheets(&Default::default())?;
        if sheets.shared_materials > 0 {
            eprintln!(
                "Shared {} materials of {} classes in {} sheet materials…",
                sheets.shared_materials, sheets.classes, sheets.sheet_materials
            );
        }
    }
    let audit_started = std::time::Instant::now();
    let checked = superspec_engine::studiospec::audit::check(scene, &cancelled)?;
    result.diagnostics = checked.manifest.diagnostics.clone();
    let scene = checked
        .require()
        .map_err(|_| "Lighting bake requires validated geometry.")?;
    let audit_seconds = audit_started.elapsed().as_secs_f64();
    snapshot.verify(load)?;
    let inputs = (game || ultra).then(|| {
        let source = source
            .strip_prefix('\u{feff}')
            .unwrap_or(&source)
            .replace("\r\n", "\n")
            .replace('\r', "\n");
        let mut inputs = serde_json::json!({
            "source": format!("{:x}", Sha256::digest(source.as_bytes())),
            "companions": snapshot.digests(false),
            "catalog": snapshot.digests(true),
        });
        if let Some(hash) = studio
            .as_ref()
            .and_then(studio_input::Input::composition_hash)
        {
            inputs["composition"] = serde_json::json!(hash);
        }
        inputs
    });
    drop(snapshot);
    if materials_only {
        // Hash the delivered material records and the table that identifies each encoded image.
        // Stream the manifest into the digest so this diagnostic does not duplicate its payload.
        let mut digest = Sha256::new();
        serde_json::to_writer(
            &mut digest,
            &(&scene.manifest.materials, &scene.manifest.assets),
        )
        .map_err(|error| error.to_string())?;
        digest.update(&scene.asset_bytes);
        let mut report = serde_json::json!({
            "inputs": inputs, "materialProfile": material_profile, "materialBake": material_bake,
            "materials": scene.manifest.materials.len(), "images": scene.manifest.assets.len(),
            "imageBytes": scene.asset_bytes.len(), "materialAndImageSha256": format!("{:x}", digest.finalize()),
            "seconds": { "compile": compile_seconds, "audit": audit_seconds,
                "materialCachePublish": material_cache_publish_seconds, "total": started.elapsed().as_secs_f64() }
        });
        if let Some(cache) = material_cache_report {
            report["materialCache"] = serde_json::json!(cache);
        }
        if let Some(warning) = material_bake.density_warning() {
            report["materialDensityWarning"] = warning.into();
        }
        result.report = Some(report);
        return Ok(());
    }
    let gameplay = if game && !plan_only {
        Some((
            superspec_export::glb(
                &scene,
                &superspec_export::Options {
                    purpose: superspec_export::Purpose::Collision,
                    cancelled: &cancelled,
                    ..Default::default()
                },
            )?,
            crate::build::game_record(&scene)?,
        ))
    } else {
        None
    };
    let source = Provenance {
        material_profile,
        material_bake,
        material_cache_publish_seconds,
        material_cache_report,
        inputs,
        compile_seconds,
        audit_seconds,
        prepared_seconds: started.elapsed().as_secs_f64(),
        gameplay,
    };
    let settings = AuthoredSettings {
        record,
        budget,
        receiver_override,
        page_override,
        spacing,
        panorama,
        lit_level: 0,
        tree_transport,
        reflections_only,
        ultra,
        game,
        plan_only,
    };
    let scene = Arc::new(scene);
    let mut texture_cache = lighting::scene::TextureCache::default();
    if let Some(group) = group {
        let output = output.ok_or("Bake requires --out <directory>.")?;
        let parent = output
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let staging = tempfile::Builder::new()
            .prefix(".game-tiers-")
            .tempdir_in(parent)
            .map_err(|e| e.to_string())?;
        let mut reports = BTreeMap::new();
        let mut artifacts = Vec::new();
        for tier in group {
            let tier_settings = AuthoredSettings {
                budget: tier.budget.or_else(|| settings.budget.clone()),
                page_override: tier.resolution.or(settings.page_override),
                spacing: tier.probes.or(settings.spacing),
                panorama: tier.reflections.or(settings.panorama),
                lit_level: tier.lit_level.unwrap_or(settings.lit_level),
                ..settings.clone()
            };
            let mut baked = CommandResult::new("bake");
            let folder = staging.path().join(&tier.name);
            eprintln!("Baking game tier {}…", tier.name);
            publish_authored(
                arguments,
                &source,
                scene.clone(),
                tier_settings,
                &mut texture_cache,
                Some(folder),
                &mut baked,
            )
            .map_err(|e| format!("{}: {e}", tier.name))?;
            reports.insert(tier.name, baked.report);
            for artifact in baked.artifacts {
                artifacts.push(
                    output.join(
                        artifact
                            .strip_prefix(staging.path())
                            .map_err(|e| e.to_string())?,
                    ),
                );
            }
        }
        std::fs::rename(staging.path(), &output).map_err(|e| e.to_string())?;
        result.artifacts = artifacts;
        let mut report = serde_json::json!({ "tiers": reports, "inputs": source.inputs,
            "compiledScenes": 1, "materialBake": source.material_bake,
            "seconds": { "compile": compile_seconds, "audit": audit_seconds, "materialCachePublish": material_cache_publish_seconds,
                "prepareSource": source.prepared_seconds, "total": started.elapsed().as_secs_f64() } });
        if let Some(cache) = &source.material_cache_report {
            report["materialCache"] = serde_json::json!(cache);
        }
        attach_material_density_warning(&mut report, &source);
        result.report = Some(report);
        return Ok(());
    }
    publish_authored(
        arguments,
        &source,
        scene,
        settings,
        &mut texture_cache,
        output,
        result,
    )
}

fn attach_material_density_warning(report: &mut serde_json::Value, source: &Provenance) {
    if let Some(warning) = source.material_bake.density_warning() {
        report["materialDensityWarning"] = warning.into();
    }
}

fn publish_authored(
    arguments: &Arguments,
    source: &Provenance,
    scene: Arc<superspec_engine::studiospec::audit::Audited>,
    options: AuthoredSettings,
    texture_cache: &mut lighting::scene::TextureCache,
    output: Option<PathBuf>,
    result: &mut CommandResult,
) -> Result<(), String> {
    let started = std::time::Instant::now();
    let AuthoredSettings {
        record,
        budget,
        receiver_override,
        page_override,
        spacing,
        panorama,
        lit_level,
        tree_transport,
        reflections_only,
        ultra,
        game,
        plan_only,
    } = options;
    let compile_seconds = source.compile_seconds;
    let audit_seconds = source.audit_seconds;
    let style = match &record {
        Some(explicit) => superspec_engine::style::resolve(explicit)?,
        None => scene.manifest.style.clone(),
    };
    let mut record = record
        .or_else(|| scene.manifest.lighting.clone())
        .unwrap_or_default();
    if let Some(budget) = budget {
        budget.apply(&mut record)?;
    }
    if ultra {
        let mut settings = record.bake();
        settings.texels_per_meter = settings.texels_per_meter.max(32.);
        settings.bounces = settings.bounces.max(5);
        settings.target_error = settings.target_error.min(0.012);
        settings.max_samples = settings.max_samples.max(2048);
        settings.probe_spacing.get_or_insert(0.75);
        settings.reflection_resolution.get_or_insert(256);
        settings.reflections.get_or_insert(ReflectionBake::On);
        settings.shadow_max_samples = settings
            .shadow_max_samples
            .filter(|&cap| cap > settings.max_samples);
        record.bake = Some(settings);
        record.indirect_lighting.probe_samples = record.indirect_lighting.probe_samples.max(128);
    }
    let bake = record.bake();
    let illumination = bake.global_illumination;
    let policy = receiver_override.unwrap_or(ReceiverPolicy::for_illumination(illumination));
    let resolution = page_override
        .or(bake.page_size)
        .unwrap_or(if ultra { 2048 } else { 1024 });
    let lightmaps_enabled = !reflections_only
        && !matches!(
            illumination,
            Some(GlobalIllumination::Probes | GlobalIllumination::Off)
        );
    let probes_enabled = !reflections_only
        && !matches!(
            illumination,
            Some(GlobalIllumination::Lightmaps | GlobalIllumination::Off)
        );
    let automatic_grid = illumination.is_some() || policy == ReceiverPolicy::Hybrid;
    let reflection_receivers = lighting::scene::reflection_receiver_bounds(&scene);
    let reflection_count =
        baker::reflection_count(&record, reflection_receivers.is_some(), panorama);
    if reflections_only && reflection_count == 0 {
        return Err("No reflection capture is configured. Enable reflections or request a panorama width for an automatic capture.".into());
    }
    let unwrap_started = std::time::Instant::now();
    let plan = lightmaps_enabled
        .then(|| {
            lightmap::plan_scene(
                &scene,
                settings(policy, resolution, &record, lit_level),
                &cancelled,
            )
        })
        .transpose()?;
    let probe_plan = if probes_enabled {
        lighting::probe_plan::plan(&scene, &record, spacing, automatic_grid)?
    } else {
        Default::default()
    };
    let lightmap_count = plan.as_ref().map_or(0, |plan| plan.pages().count());
    let occlusion = style
        .as_ref()
        .or(scene.manifest.style.as_ref())
        .and_then(|style| style.occlusion.as_ref());
    let mut stages = serde_json::json!({
        "lightmapPages": lightmap_count,
        "irradianceProbes": probe_plan.count(),
        "reflectionProbes": reflection_count,
        "bakedSkyVisibility": lightmap_count > 0 || probe_plan.count() > 0,
        "screenSpaceAmbientOcclusion": occlusion.is_some_and(|ao| ao.intensity > 0. && (lightmap_count == 0 || ao.apply_when_baked)),
    });
    if !probe_plan.regions.is_empty() {
        stages["irradianceRegions"] = serde_json::json!(probe_plan.regions.len());
    }
    if plan_only {
        let mut report = serde_json::json!({
            "phase": "plan",
            "stages": stages,
            "lightmap": plan,
            "probes": probe_report(probe_plan.grid, true),
            "probeRegions": probe_plan.regions,
            "treeTransportPlacements": if tree_transport { scene.tree_transport.len() } else { 0 },
            "seconds": { "compile": compile_seconds, "audit": audit_seconds, "plan": unwrap_started.elapsed().as_secs_f64() }
        });
        attach_material_density_warning(&mut report, source);
        result.report = Some(report);
        return Ok(());
    }
    let output = output.ok_or("Bake requires --out <directory>.")?;
    let plan_report = serde_json::json!(plan);
    let faces = plan
        .as_ref()
        .map(lightmap::Plan::subdivided_faces)
        .unwrap_or_default();
    let original = (!faces.is_empty()).then(|| scene.clone());
    let scene = match plan {
        Some(plan) => {
            let derived = scene.derive_ref(|scene| plan.apply(scene, &cancelled))?;
            drop(scene);
            Arc::new(derived)
        }
        None => scene,
    };
    let unwrap_seconds = unwrap_started.elapsed().as_secs_f64();
    let atlas = scene.manifest.lightmap.as_ref();
    let surface_started = std::time::Instant::now();
    let mut surface_preparation = lighting::scene::SurfacePreparation::default();
    let surfaces = if lightmap_count > 0 || probe_plan.count() > 0 || reflection_count > 0 {
        lighting::scene::surfaces_with_chart_sources(
            &scene,
            Some(lit_level),
            tree_transport,
            texture_cache,
            &mut surface_preparation,
            original.as_deref().map(|source| (&**source, &faces)),
        )?
    } else {
        Vec::new()
    };
    drop(original);
    let surface_seconds = surface_started.elapsed().as_secs_f64();
    let reflections = baker::captures(&record, &surfaces, reflection_receivers, panorama);
    let request = Request {
        pages: atlas.map_or_else(Vec::new, |atlas| atlas.pages.clone()),
        probes: probe_plan.grid,
        probe_regions: probe_plan.regions,
        local_probes: true,
        reflections,
        runtime_fixtures: true,
    };
    let cache_started = std::time::Instant::now();
    let cache_location = arguments
        .values
        .get("--cache")
        .map(|root| -> Result<_, String> {
            let root = path(root)?;
            let keys = baker::content_keys(&surfaces, &record, &request)?;
            std::fs::create_dir_all(&root).map_err(|error| {
                format!("Cannot create lighting cache {}: {error}", root.display())
            })?;
            Ok((root, keys))
        })
        .transpose()?;
    let transport_capacity = arguments
        .text("--transport-cache-mib")?
        .map(|mib| {
            mib.parse::<u64>()
                .ok()
                .filter(|mib| *mib > 0 && cache_location.is_some())
                .and_then(|mib| mib.checked_mul(1024 * 1024))
                .ok_or("--transport-cache-mib takes a positive whole number of MiB and requires --cache.")
        })
        .transpose()?
        .unwrap_or(cache::DEFAULT_CAPACITY);
    let cached = cache_location.as_ref().and_then(|(root, keys)| {
        keys.candidates()
            .find_map(|key| cache::Payload::read(&root.join(format!("{key}.transport"))))
    });
    if cancelled() {
        return Err("Lighting bake cancelled.".into());
    }
    let cache_read_seconds = cache_started.elapsed().as_secs_f64();
    let transport_started = std::time::Instant::now();
    let mut cache_write_seconds = 0.0;
    let (baked, mut pages, cache_hit) = match cached {
        Some((payload, pages)) => (payload, pages, true),
        None => {
            let mut pages = Pages::scratch(&output)?;
            let results = baker::run(&surfaces, &record, request, &mut pages, &cancelled)?;
            let write_path = cache_location.as_ref().and_then(|(root, keys)| {
                results
                    .cache_key(keys)
                    .map(|key| root.join(format!("{key}.transport")))
            });
            let mut payload = cache::Payload::from_bake(results);
            if let Some(file) = write_path {
                let writing = std::time::Instant::now();
                if let Err(error) = payload.write(&file, &mut pages) {
                    eprintln!("Could not save lighting cache {}: {error}", file.display());
                } else if let Some(root) = file.parent() {
                    cache::prune(root, transport_capacity, &file);
                }
                cache_write_seconds = writing.elapsed().as_secs_f64();
            }
            (payload, pages, false)
        }
    };
    drop(surfaces);
    let transport_seconds = transport_started.elapsed().as_secs_f64();
    let export_started = std::time::Instant::now();
    let glb = superspec_export::glb(
        &scene,
        &superspec_export::Options {
            cancelled: &cancelled,
            lighting: Some(&record),
            style: style.as_ref(),
            ..Default::default()
        },
    )?;
    // Moving geometry, foliage and probe-lit props still need the live sun pass.
    let live_casters = true;
    let mut delivery = Pages::scratch(&output)?;
    let packed = delivery::pack(&mut pages, &mut delivery, game)?;
    drop(pages);
    let mut pages = delivery;
    let mut names = Vec::with_capacity(packed.len());
    let mut unique_pages = BTreeMap::new();
    for (index, page) in packed.iter().enumerate() {
        if cancelled() {
            return Err("Lighting bake cancelled.".into());
        }
        let span = page.span;
        let digest = pages
            .page_digest(span)
            .map_err(|e| format!("Cannot read lightmap page {index}: {e}"))?;
        names.push(format!("lightmap-{digest}.bin"));
        unique_pages.entry(digest).or_insert(index);
    }
    let mut lighting = baked.baked();
    lighting.pages = packed
        .iter()
        .zip(&names)
        .enumerate()
        .map(|(index, (page, uri))| baked::Page {
            id: index as u32,
            bounds: page.head.layout.bounds,
            uri,
            plane_lengths: page.plane_lengths,
            raw_lengths: page.raw_lengths,
            encoding: Some(superspec_types::baked_resources::LightmapEncoding::Gzip),
            hdr: game,
            lightmap: baked::Lightmap {
                width: page.head.layout.width,
                height: page.head.layout.height,
                complete: page.head.complete,
                direction: baked.sun(),
                live_casters,
            },
        })
        .collect();
    let glb = if game || ultra {
        baked::attach_runtime(&glb, &lighting)?
    } else {
        baked::attach(&glb, &lighting)?
    };
    let mut bytes = glb.len() as u64;
    let mut files = Vec::new();
    let mut artifacts = Vec::new();
    for (digest, index) in unique_pages {
        let target = output.join(&names[index]);
        let span = packed[index].span;
        bytes += span.len;
        match std::fs::File::open(&target) {
            Ok(mut existing) => {
                let validate =
                    || format!("Invalid existing lightmap companion {}.", target.display());
                if existing.metadata().map_err(|_| validate())?.len() != span.len {
                    return Err(validate());
                }
                let mut hash = Sha256::new();
                copy_cancellable(&mut existing, &mut hash)
                    .map_err(|error| format!("Cannot verify {}: {error}", target.display()))?;
                if format!("{:x}", hash.finalize()) != digest {
                    return Err(validate());
                }
                artifacts.push(target);
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                files.push((target, Source::Page(span)))
            }
            Err(error) => return Err(format!("Cannot open {}: {error}", target.display())),
        }
    }
    if let Some((collision, game_record)) = &source.gameplay {
        files.push((
            output.join("collision.glb"),
            Source::Memory(collision.clone()),
        ));
        files.push((
            output.join("game.json"),
            Source::Memory(game_record.clone()),
        ));
        files.push((
            output.join("manifest.json"),
            Source::Memory(
                serde_json::to_vec(&scene.manifest).map_err(|error| error.to_string())?,
            ),
        ));
    }
    files.push((output.join("scene.glb"), Source::Memory(glb)));
    artifacts.extend(pages.publish(files)?);
    artifacts.sort_unstable();
    result.artifacts = artifacts;
    let mut report = baked.report();
    if cache_hit {
        // Transport content and convergence counts survive a cache hit. Its original timings
        // describe past work and must never be added to the current build.
        for name in ["rayScene", "probes", "reflections"] {
            if let Some(section) = report
                .get_mut(name)
                .and_then(serde_json::Value::as_object_mut)
            {
                section.remove("seconds");
                if let Some(device) = section.get_mut("traceDevice") {
                    cached_device_receipt(device);
                }
                if let Some(devices) = section
                    .get_mut("traceDevices")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    for device in devices {
                        cached_device_receipt(device);
                    }
                }
            }
        }
        for name in ["lightmapPages", "probeRegions"] {
            if let Some(entries) = report
                .get_mut(name)
                .and_then(serde_json::Value::as_array_mut)
            {
                for entry in entries
                    .iter_mut()
                    .filter_map(serde_json::Value::as_object_mut)
                {
                    entry.remove("seconds");
                    entry.remove("stages");
                    if let Some(device) = entry.get_mut("traceDevice") {
                        cached_device_receipt(device);
                    }
                }
            }
        }
    }
    if let Some(inputs) = &source.inputs {
        report["inputs"] = inputs.clone();
    }
    report["settings"] = serde_json::json!(record.bake());
    report["stages"] = stages;
    report["visualDeliveryBytes"] = serde_json::json!(bytes);
    report["lightmapDelivery"] = serde_json::json!(
        packed
            .iter()
            .enumerate()
            .map(|(id, page)| {
                let [luma, chroma, sky, shadow] = page.plane_lengths;
                serde_json::json!({"id": id, "bytes": page.span.len, "luminanceBytes": luma,
            "uncompressedBytes": page.raw_lengths.iter().sum::<usize>(), "encoding": "gzip",
            "chromaBytes": chroma, "skyBytes": sky, "shadowBytes": shadow,
            "luminanceEncoding": if game { "uastc-hdr" } else { "binary16" }})
            })
            .collect::<Vec<_>>()
    );
    report["treeTransportPlacements"] = serde_json::json!(if tree_transport {
        scene.tree_transport.len()
    } else {
        0
    });
    report["surfacePreparation"] = serde_json::json!(surface_preparation);
    report["receiverPlan"] = plan_report;
    report["seconds"] = serde_json::json!({ "compile": compile_seconds, "audit": audit_seconds, "unwrap": unwrap_seconds,
        "materialCachePublish": source.material_cache_publish_seconds,
        "prepareTransport": surface_seconds, "cacheLookup": cache_read_seconds,
        "transport": transport_seconds - cache_write_seconds, "cacheWrite": cache_write_seconds,
        "transportAndCacheWrite": transport_seconds, "exportAndPublish": export_started.elapsed().as_secs_f64(),
        "total": started.elapsed().as_secs_f64() + source.prepared_seconds });
    report["materialProfile"] = serde_json::json!(source.material_profile);
    report["materialBake"] = serde_json::json!(source.material_bake);
    if let Some(cache) = &source.material_cache_report {
        report["materialCache"] = serde_json::json!(cache);
    }
    attach_material_density_warning(&mut report, source);
    if reflections_only {
        report["capture"] = serde_json::json!("reflections");
    } else if ultra {
        report["capture"] = serde_json::json!("ultra");
    }
    if cache_location.is_some() {
        report["transportCache"] = serde_json::json!(if cache_hit { "hit" } else { "miss" });
    }
    result.report = Some(report);
    Ok(())
}

fn cached_device_receipt(value: &mut serde_json::Value) {
    if let Some(device) = value.as_object_mut() {
        device.retain(|field, _| {
            matches!(
                field.as_str(),
                "backend" | "adapter" | "paths" | "gpuFallback" | "transmission"
            )
        });
        if let Some(transmission) = device.get_mut("transmission") {
            cached_device_receipt(transmission);
        }
    }
}

fn settings(
    policy: ReceiverPolicy,
    page_size: u32,
    record: &Lighting,
    lit_level: usize,
) -> PlanSettings<'_> {
    PlanSettings {
        policy,
        page_size,
        texels_per_meter: record.bake().texels_per_meter as f32,
        volumes: &record.volumes,
        lit_level,
    }
}

fn probe_encoding(local: bool) -> ProbeEncoding {
    if local {
        ProbeEncoding::SkyBounceRgba16f
    } else {
        ProbeEncoding::Rgb16f
    }
}

fn probe_report(probes: Option<ProbeGrid>, local: bool) -> Option<serde_json::Value> {
    probes.map(|grid| serde_json::json!({"grid": grid, "count": grid.count(),
        "version": ProbeLayout::VERSION, "encoding": probe_encoding(local), "uncompressedBytes": grid.count() * probe_encoding(local).bytes()}))
}

fn staged_probe_grid(
    record: &Lighting,
    bounds: Option<([f64; 3], [f64; 3])>,
    automatic: bool,
) -> Result<Option<ProbeGrid>, String> {
    if record
        .volumes
        .iter()
        .any(|v| v.kind == superspec_types::lighting::VolumeKind::Irradiance)
    {
        return baker::probe_grid_for_bounds(record, || unreachable!(), None);
    }
    let Some((min, max)) = bounds.filter(|_| automatic) else {
        return Ok(None);
    };
    // Hosts using the original single-grid staging contract retain its capacity adjustment.
    let mut spacing = record.bake().probe_spacing.unwrap_or(1.5);
    loop {
        match ProbeGrid::covering(min, max, spacing) {
            Ok(grid) => return Ok(Some(grid)),
            Err(error) if spacing >= MAX_PROBE_SPACING => return Err(error),
            Err(_) => spacing = (spacing * 1.25).min(MAX_PROBE_SPACING),
        }
    }
}

fn read_record(file: &Path) -> Result<Lighting, String> {
    let bytes = crate::files::read_bounded(file, 1 << 20).map_err(|failure| match failure {
        crate::files::Bounded::Io(error) => format!("Cannot read {}: {error}", file.display()),
        crate::files::Bounded::Exceeded => format!("{} exceeds 1 MiB.", file.display()),
    })?;
    superspec_model::lighting::from_json(std::str::from_utf8(&bytes).map_err(|e| e.to_string())?)
        .map_err(|findings| {
            findings
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("; ")
        })
}

/// A staged scene: `stage.json` in, results beside it.
fn staged(
    directory: &Path,
    record: Option<Lighting>,
    plan_only: bool,
    policy: ReceiverPolicy,
    result: &mut CommandResult,
) -> Result<(), String> {
    let file = directory.join("stage.json");
    result.source = Some(file.clone());
    let bytes =
        crate::files::read_bounded(&file, MAX_STAGE_BYTES).map_err(|failure| match failure {
            crate::files::Bounded::Io(error) => format!("Cannot read {}: {error}", file.display()),
            crate::files::Bounded::Exceeded => format!("{} exceeds 1 GiB.", file.display()),
        })?;
    let stage: Stage =
        serde_json::from_slice(&bytes).map_err(|e| format!("{}: {e}", file.display()))?;
    drop(bytes);
    let has_lightmaps = stage.lightmap.is_some();
    let record = record.unwrap_or_else(|| stage.lighting.clone());
    let start = std::time::Instant::now();
    let plan = stage
        .lightmap
        .map(|page| lightmap::plan_stage(&stage, settings(policy, page, &record, 0), &cancelled))
        .transpose()?;
    if !has_lightmaps {
        stage.check()?;
    }
    let probe_plan = if stage.probes.is_some() || !has_lightmaps {
        lighting::probe_plan::Plan {
            grid: stage.probes,
            regions: Vec::new(),
        }
    } else if stage.regional_probes {
        let bounds = plan
            .iter()
            .flat_map(lightmap::Plan::transport_regions)
            .chain(stage.probe_bounds)
            .collect();
        lighting::probe_plan::plan_bounds(
            bounds,
            &record,
            None,
            policy == ReceiverPolicy::Hybrid,
            Vec::new,
        )?
    } else {
        let mut bounds = plan.as_ref().and_then(lightmap::Plan::transport_bounds);
        if let Some(extra) = stage.probe_bounds {
            bounds = Some(bounds.map_or((extra[0], extra[1]), |(min, max)| {
                (
                    std::array::from_fn(|i| min[i].min(extra[0][i])),
                    std::array::from_fn(|i| max[i].max(extra[1][i])),
                )
            }));
        }
        lighting::probe_plan::Plan {
            grid: staged_probe_grid(&record, bounds, policy == ReceiverPolicy::Hybrid)?,
            regions: Vec::new(),
        }
    };
    if plan_only {
        result.report = Some(
            serde_json::json!({"phase": "plan", "lightmap": plan, "probes": probe_report(probe_plan.grid, has_lightmaps),
            "probeRegions": probe_plan.regions,
            "seconds": {"plan": start.elapsed().as_secs_f64()} }),
        );
        return Ok(());
    }
    let unwrapped = plan
        .as_ref()
        .map_or_else(|| Ok(Vec::new()), |plan| plan.stage_corners(&stage))?;
    let surfaces = lighting::scene::staged(&stage, &unwrapped);
    let request = Request {
        pages: plan
            .as_ref()
            .map_or_else(Vec::new, |plan| plan.pages().collect()),
        probes: probe_plan.grid,
        probe_regions: probe_plan.regions,
        local_probes: has_lightmaps,
        reflections: stage.reflections.clone(),
        runtime_fixtures: has_lightmaps,
    };
    drop(stage);
    let mut stored = Pages::scratch(directory)?;
    let results = baker::run(&surfaces, &record, request, &mut stored, &cancelled)?;
    drop(surfaces);
    let mut files = Vec::new();
    let mut metadata = Vec::new();
    if has_lightmaps {
        let mut pages = Vec::with_capacity(stored.entries.len());
        for (id, page) in stored.entries.iter().enumerate() {
            let transport_file = format!("transport-{id}.bin");
            let shadow_file = format!("shadow-{id}.bin");
            pages.push(
                serde_json::json!({"id": id, "bounds": page.head.layout.bounds,
                "width": page.head.layout.width, "height": page.head.layout.height,
                "direction": results.sun, "complete": page.head.complete, "liveCasters": true,
                "transportFormat": superspec_types::baked_resources::LightmapTransportFormat::LumaChroma,
                "filterPadding": superspec_types::baked_resources::LIGHTMAP_FILTER_PADDING,
                "transportFile": transport_file, "shadowFile": shadow_file }),
            );
            let [transport, shadow] = page.planes();
            files.push((directory.join(transport_file), Source::Page(transport)));
            files.push((directory.join(shadow_file), Source::Page(shadow)));
        }
        let receivers: Vec<_> = unwrapped
            .iter()
            .map(|(mesh, corners)| {
                let uv: Vec<_> = corners.uv.iter().flatten().copied().collect();
                let mut receiver =
                    serde_json::json!({"mesh": mesh, "uv": uv, "pages": corners.pages });
                if let Some(faces) = &corners.source_faces {
                    receiver["sourceFaces"] =
                        serde_json::to_value(faces).expect("finite source interpolation");
                }
                receiver
            })
            .collect();
        metadata.push((
            directory.join("lightmap.json"),
            serde_json::to_vec(&serde_json::json!({
                "version": 1, "pages": pages, "receivers": receivers
            }))
            .map_err(|e| e.to_string())?,
        ));
    }
    if let Some((grid, bytes)) = results.probes {
        metadata.push((directory.join("probes.bin"), bytes));
        metadata.push((
            directory.join("probes.json"),
            serde_json::to_vec(&baked::bounce_record(
                &grid,
                probe_encoding(results.local_probes),
            ))
            .map_err(|e| e.to_string())?,
        ));
    }
    if !results.probe_regions.is_empty() {
        let mut regions = Vec::new();
        for (index, (region, bytes)) in results.probe_regions.into_iter().enumerate() {
            let file = format!("probes-{index}.bin");
            metadata.push((directory.join(&file), bytes));
            let mut entry = serde_json::json!({
                "file": file,
                "volume": baked::bounce_record(&region.grid, ProbeEncoding::SkyBounceRgba16f),
                "min": region.min, "max": region.max, "priority": region.priority,
                "blend": region.blend, "interior": region.interior
            });
            if let Some(bounds) = region.blend_bounds {
                entry["blendBounds"] = serde_json::json!(bounds);
            }
            regions.push(entry);
        }
        metadata.push((
            directory.join("probeRegions.json"),
            serde_json::to_vec(&regions).map_err(|e| e.to_string())?,
        ));
    }
    if !results.reflections.is_empty() {
        metadata.push((
            directory.join("reflections.json"),
            serde_json::to_vec(&baked::reflection_record(&results.reflections))
                .map_err(|e| e.to_string())?,
        ));
    }
    metadata.push((
        directory.join("report.json"),
        serde_json::to_vec(&results.report).map_err(|e| e.to_string())?,
    ));
    files.extend(
        metadata
            .into_iter()
            .map(|(path, bytes)| (path, Source::Memory(bytes))),
    );
    result.artifacts = stored.publish(files)?;
    result.report = Some(results.report.clone());
    Ok(())
}
