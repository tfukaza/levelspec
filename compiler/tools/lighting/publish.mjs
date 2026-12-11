import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFile, link, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { matchesCatalogInputs, nativeExecutable, reviewBuild } from "../native-executable.mjs";
import { currentProjectEntry, matchesProjectLighting, projectEntry, projectInputs, saveStudioProject, updateStudioProject, withProjectInput } from "./project.mjs";
import { graphicsDeliveryAsset, legacyDeliveryWarnings, resolveStudioDeliveryTiers, sharedMaterialTileMeters } from "../delivery/graphics-delivery.mjs";
import { LOSSLESS_STEPS, checkLosslessTechniques } from "../delivery/lossless-steps.mjs";
import { findMaterialsCli, gpuDeliveryCommands, materialsCliCandidates, mobileAtlasCommands } from "../delivery/materials-cli.mjs";
import { stageGameBundle } from "../delivery/game-bundle.mjs";
import { discardPublicationStaging, renameForPublication } from "../delivery/immutable-file.mjs";
import { compressLightmapPlanes, lightmapConvergenceWarning } from "../world-delivery/lightmap-planes.mjs";
import { settleDeliveredTier } from "../world-delivery/city-data-textures.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const commandOptions = {
  out: { type: "string" }, superspec: { type: "string" }, resolution: { type: "string" },
  "mobile-resolution": { type: "string" }, probes: { type: "string" },
  reflections: { type: "string" }, receivers: { type: "string" }, ultra: { type: "boolean" }, "save-only": { type: "boolean" },
  "world-memory-mib": { type: "string" }, "material-cache-mib": { type: "string" }, navigation: { type: "string" }, "material-pages": { type: "boolean" },
  "shared-material-tiles": { type: "string" }, "skip-lossless": { type: "string" },
};

async function bake(input, out, executable, cache, options, mode) {
  const args = ["bake", input, "--out", out, mode === "ultra" ? "--ultra" : "--game", "--cache", cache, "--json"];
  for (const key of ["resolution", "probes", "reflections", "receivers", "material-cache-mib", "world-memory-mib", "shared-material-tiles"]) {
    if (options[key] !== undefined) args.push("--" + key, options[key]);
  }
  // Also selects paged bakes on the previous compiler, which required the flag.
  if (!options.legacyPaging) args.push("--material-pages");
  if (options.budget) args.push("--bake-budget", JSON.stringify(options.budget));
  if (options.gameTiers) args.push("--game-tiers", JSON.stringify(options.gameTiers));
  const resultFile = out + ".bake.json";
  const stdout = await open(resultFile, "wx");
  try {
    const child = spawn(executable, args, { windowsHide: true, stdio: ["ignore", stdout.fd, "pipe"] });
    let stderrTail = "";
    child.stderr.setEncoding("utf8").on("data", chunk => {
      process.stderr.write(chunk);
      stderrTail = (stderrTail + chunk).slice(-4096);
    });
    const [code, signal] = await once(child, "close");
    let result;
    try {
      result = JSON.parse(await readFile(resultFile, "utf8"));
    } catch (cause) {
      throw Error(`Lighting bake exited with ${signal ?? code} before writing a complete receipt. ${stderrTail.trim()}`, {cause});
    }
    if (code !== 0 || !result.success)
      throw Error(result.error?.message ?? (typeof result.error === "string" ? result.error : undefined)
        ?? (result.diagnostics?.map(diagnostic => diagnostic.message).join("\n") || "Lighting bake failed."));
    function receipt({ inputs, receiverPlan, ...report }) {
      if (!inputs?.source || !inputs.companions) throw Error("The lighting publisher needs a superspec executable that reports its bake inputs.");
      return { inputs, report: { ...report, receiverPlan: receiverPlan && { ...receiverPlan, receivers: undefined } } };
    }
    return options.gameTiers ? { tiers: Object.fromEntries(Object.entries(result.report.tiers).map(([name, report]) => [name, receipt(report)])),
      compiledScenes: result.report.compiledScenes, materialBake: result.report.materialBake, materialCache: result.report.materialCache,
      materialDensityWarning: result.report.materialDensityWarning,
      seconds: result.report.seconds } : receipt(result.report);
  } finally {
    await stdout.close();
    await rm(resultFile, { force: true });
  }
}

function checkInputs(base, other) {
  if (base.source !== other.source) throw Error("The scene changed while building the graphics tiers.");
  if (base.composition !== other.composition) throw Error("The composition changed while building the graphics tiers.");
  for (const [name, hash] of Object.entries(other.companions)) {
    if (Object.hasOwn(base.companions, name) && base.companions[name] !== hash)
      throw Error(`Companion ${name} changed while building the graphics tiers.`);
    Object.defineProperty(base.companions, name, { value: hash, enumerable: true, writable: true, configurable: true });
  }
  if (other.catalog) {
    base.catalog ??= {};
    for (const [key, hash] of Object.entries(other.catalog)) {
      if (Object.hasOwn(base.catalog, key) && base.catalog[key] !== hash)
        throw Error(`Catalog asset ${key} changed while building the graphics tiers.`);
      base.catalog[key] = hash;
    }
  }
}

function warnMaterialDensity(warnings, report, scope) {
  const shortfalls = report.materialBake?.densityShortfalls;
  let message = report.materialDensityWarning;
  // Older pinned compilers only include the structured measurements.
  if (!message && shortfalls?.count) {
    const { count, samples } = shortfalls;
    message = `Material bake fell short of the requested texture density on ${count} receiver ${count === 1 ? "layout" : "layouts"}.`;
    const sample = samples[0];
    if (sample) {
      const format = value => value.toLocaleString("en-US", { maximumSignificantDigits: 4 });
      message += ` ${sample.receiver} (${sample.entry}) reached ${format(sample.actualTexelsPerMeter)} of `
        + `${format(sample.requestedTexelsPerMeter)} texels/m in a ${sample.atlasDimensions.join(" Ã— ")} atlas `
        + `(configured fallback resolution ${sample.resolution} px).`;
    }
  }
  if (!message) return;
  const warning = `${message} (${scope})`;
  warnings.push(warning);
  console.warn(`Warning: ${warning}`);
}

function warnDeliveryTextureReductions(warnings, report, label, preset) {
  const { resizedImages = 0, resizedAtlasRegions = 0, gpuResizedImages = 0, gpuDroppedMapBindings = 0 } = report.textureReductions ?? {};
  const counts = [
    [resizedImages, "image downsampled", "images downsampled"],
    [resizedAtlasRegions, "atlas region downsampled", "atlas regions downsampled"],
    [gpuResizedImages, "image downsampled in GPU packing", "images downsampled in GPU packing"],
    [gpuDroppedMapBindings, "material map binding dropped in GPU packing", "material map bindings dropped in GPU packing"],
  ].filter(([count]) => count).map(([count, singular, plural]) => `${count} ${count === 1 ? singular : plural}`);
  if (!counts.length) return;
  const warning = `${label} (${preset}) reduced baked surface textures during delivery. ${counts.join(", ")}.`;
  warnings.push(warning);
  console.warn(`Warning: ${warning}`);
}

/** Links a bake's entry and lightmaps where a tier's packing reads them. */
async function linkBakedScene(source, destination) {
  await mkdir(destination, { recursive: true });
  const files = (await readdir(source)).filter(name => name === "scene.glb" || /^lightmap-[a-f0-9]{64}\.bin$/.test(name));
  for (const name of files) {
    const input = join(source, name), output = join(destination, name);
    await link(input, output).catch(error => {
      if (!["EPERM", "EXDEV", "ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EACCES"].includes(error.code)) throw error;
      return copyFile(input, output);
    });
  }
}

/** Stage a complete graphics set, then switch the stable entry in one filesystem operation. */
export function publishLighting(input, output, options = {}) {
  return withProjectInput(input, output, source => publishProject(source, output, options));
}

async function publishProject(input, output, options) {
  const started = performance.now();
  const directory = resolve(output);
  const project = await projectInputs(input);
  const destinationEntry = await currentProjectEntry(directory);
  const bakeInput = project.bakeInput ?? project.source;
  const seedDelivery = options.starter && !project.graphicsDelivery ? await projectInputs(options.starter) : undefined;
  if (seedDelivery?.graphicsDelivery) {
    project.assets = { ...project.assets, [graphicsDeliveryAsset]: seedDelivery.assets[graphicsDeliveryAsset] };
    project.graphicsDelivery = seedDelivery.graphicsDelivery;
    project.deliveryHash = seedDelivery.deliveryHash;
  }
  const tileMeters = sharedMaterialTileMeters(project.graphicsDelivery, options["shared-material-tiles"]);
  if (tileMeters !== undefined) options = { ...options, "shared-material-tiles": String(tileMeters) };
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, ".stage-"));
  let unpublished;
  try {
    const stage = join(staging, "build");
    const executable = options.superspec ?? nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
    const compilerBuild = await reviewBuild(executable).catch(() => undefined);
    const cache = resolve(options.cache ?? join(directory, "lighting-cache"));
    const graphicsDelivery = project.graphicsDelivery;
    const tiers = graphicsDelivery?.tiers ?? {};
    const warnings = [...legacyDeliveryWarnings(graphicsDelivery)];
    for (const warning of warnings) console.warn(`Warning: ${warning}`);
    const skipLossless = options["skip-lossless"]?.split(",").filter(Boolean) ?? [];
    for (const step of skipLossless) {
      if (!LOSSLESS_STEPS.includes(step)) throw Error(`Unknown lossless step ${step}. Choose from ${LOSSLESS_STEPS.join(", ")}.`);
      const warning = `Diagnosis: every tier skips the lossless ${step} step.`;
      warnings.push(warning);
      console.warn(`Warning: ${warning}`);
    }
    let legacyPaging = false;
    async function bakeTier(folder, settings, mode) {
      try {
        return await bake(bakeInput, folder, executable, cache, { ...settings, legacyPaging }, mode);
      } catch (error) {
        if (legacyPaging || error.message !== "Unknown option --material-pages.") throw error;
        legacyPaging = true;
        const warning = "The selected compiler predates spatial material baking. Its original material density limits apply.";
        warnings.push(warning);
        console.warn(warning);
        return bake(bakeInput, folder, executable, cache, { ...settings, legacyPaging }, mode);
      }
    }
    const deliveryTiers = resolveStudioDeliveryTiers(graphicsDelivery);
    const gamePresets = deliveryTiers.filter(tier => !tier.capture);
    const entries = Object.fromEntries(gamePresets.map(({ id, entry }) => [id, entry]));
    const requests = new Map(), tierNames = {};
    function request(name, settings) {
      const key = JSON.stringify([settings.resolution ?? null, settings.probes ?? null, settings.reflections ?? null,
        settings.receivers ?? null, settings.budget ? Object.entries(settings.budget).sort(([a], [b]) => a.localeCompare(b)) : null,
        settings.litLevel ?? 0]);
      if (!requests.has(key)) requests.set(key, { name, settings });
      return requests.get(key).name;
    }
    {
      request("standard", options);
      for (const { id: preset, mobile, meshLevelOffset } of gamePresets) {
        const mobileResolution = mobile && options["mobile-resolution"];
        const resolution = mobileResolution || tiers[preset]?.lightmapPageSize;
        const settings = { ...options };
        if (tiers[preset]?.lighting) settings.budget = tiers[preset].lighting;
        if (resolution) settings.resolution = String(resolution);
        if (mobileResolution) settings.reflections ??= "128";
        // The tier's lightmaps cover the finest level it ships; finer levels never reach it.
        if (meshLevelOffset) settings.litLevel = meshLevelOffset;
        tierNames[preset] = request(preset, settings);
      }
    }
    const bakedRoot = join(staging, "baked");
    let bakedTiers, sharedBake;
    const group = async () => {
      const gameTiers = [...requests.values()].map(({ name, settings }) => ({
        name, budget: settings.budget, resolution: settings.resolution === undefined ? undefined : Number(settings.resolution),
        probes: settings.probes === undefined ? undefined : Number(settings.probes),
        reflections: settings.reflections === undefined ? undefined : Number(settings.reflections),
        litLevel: settings.litLevel,
      }));
      try {
        const baked = await bakeTier(bakedRoot, { ...options, gameTiers });
        bakedTiers = baked.tiers;
        sharedBake = { compiledScenes: baked.compiledScenes, materialBake: baked.materialBake, materialCache: baked.materialCache,
          materialDensityWarning: baked.materialDensityWarning, seconds: baked.seconds };
      } catch (error) {
        // Older pinned native distributions accept one lighting request at a time.
        if (error.message !== "Unknown option --game-tiers.") throw error;
      }
    };
    if (requests.size > 1) await group();
    const standardSource = join(bakedRoot, "standard");
    if (!bakedTiers) {
      await mkdir(bakedRoot, { recursive: true });
      bakedTiers = {};
      for (const { name, settings } of requests.values()) {
        const folder = join(bakedRoot, name), baked = await bakeTier(folder, settings);
        if (name !== "standard") {
          checkInputs(bakedTiers.standard.inputs, baked.inputs);
          const collision = await Promise.all([standardSource, folder].map(dir => readFile(join(dir, "collision.glb"))));
          if (!collision[0].equals(collision[1])) throw Error("Graphics tiers disagree on collision.");
        }
        bakedTiers[name] = baked;
      }
    }
    const standard = bakedTiers.standard;
    const game = JSON.parse(await readFile(join(standardSource, "game.json"), "utf8"));
    const deliversGame = Boolean(game.gameObjects?.placements?.length || options.navigation)
      || Object.values(tiers).some(tier => tier.maxMapBytes !== undefined);
    let validation;
    if (options.validate || deliversGame) {
      const manifest = JSON.parse(await readFile(join(standardSource, "manifest.json"), "utf8"));
      await options.validate?.(manifest);
      validation = manifest.validation ?? null;
    }
    await mkdir(stage);
    const packer = pathToFileURL(join(options.engine ?? root, "tools/world-delivery/city-mobile-delivery.mjs")).href;
    const { stageMobileCity } = await import(packer);
    const [{ publishMaterialPages }, { publishGeometryPages }, { needsSpatialExtraction, spatialThreshold }, { publishDrawGroups }] = await Promise.all([
      import("../world-delivery/material-pages.mjs"), import("../world-delivery/geometry-pages.mjs"), import("../world-delivery/imported-texture-pages.mjs"),
      import("../world-delivery/draw-groups.mjs"),
    ]);
    const encoder = await findMaterialsCli(undefined, [...gpuDeliveryCommands, ...mobileAtlasCommands], materialsCliCandidates(executable));
    const reports = {}, bakeByTier = {};
    async function publishPages(path, tier, label, report) {
      // Packing already executed the draw plan; this finds it done unless a diagnosis skipped it.
      if (!skipLossless.includes("drawPlan")) {
        const drawGroups = await publishDrawGroups(path, { materialTables: !skipLossless.includes("materialTables") });
        if (!drawGroups.existing) report.drawGroups = drawGroups;
        report.deliveryBytes += drawGroups.additionalBytes;
      }
      const pages = await publishMaterialPages(path, join(cache, "page-lods"), encoder, tier.texture);
      const geometry = await publishGeometryPages(path, { meshLevelOffset: tier.meshLevelOffset, lodPolicy: project.lodPolicy });
      report.fidelity = { meshLevelOffset: tier.meshLevelOffset, sourceDensityFraction: tier.texture.sourceDensityFraction,
        ...(tier.texture.maxEdge !== undefined && { textureMaxEdge: tier.texture.maxEdge }) };
      for (const reason of [...(pages.imported?.warnings ?? []), ...(pages.warnings ?? []), ...(geometry.warnings ?? [])]) {
        const warning = `${label}: ${reason}`;
        warnings.push(warning);
        console.warn(warning);
      }
      // Packing already kept only the tier's levels. A level dropped here would leave its geometry,
      // lightmap pages and textures in the files the tier ships.
      if (geometry.prunedAuthoredLevels)
        throw Error(`${label}: ${geometry.prunedAuthoredLevels} authored levels reached geometry paging; packing must drop them.`);
      report.removedFiles = [...(report.removedFiles ?? []), ...await settleDeliveredTier(path)];
      report.materialPages = pages;
      report.geometryPages = geometry;
      report.deliveryBytes += pages.additionalBytes + geometry.additionalBytes;
      checkLosslessTechniques(report.techniques, label);
    }
    warnMaterialDensity(warnings, sharedBake ?? standard.report, "Published");
    const spatialSources = new Map();
    // Every tier takes one path: its bake, linked beside the stage, then one packing pass whose lossy
    // choices come from the tier's fidelity rung and which takes every lossless step.
    async function packTier(bakeFolder, destination, delivery) {
      const { id: preset } = delivery, tier = tiers[preset];
      const planned = join(staging, ".planned-" + preset);
      await linkBakedScene(bakeFolder, planned);
      // A bake from an older compiler or cache may still hold raw planes.
      if (!skipLossless.includes("lightmapCompression")) await compressLightmapPlanes(planned);
      const source = join(planned, "scene.glb");
      if (encoder && !spatialSources.has(bakeFolder)) spatialSources.set(bakeFolder, await needsSpatialExtraction(source));
      // Oversized imports stay out of the automatic atlas and codec so they can be subdivided.
      const automatic = Boolean(encoder) && { maps: { keepEdgeAbove: spatialThreshold } };
      const { fidelity } = delivery;
      const atlas = fidelity.atlas === "shared" ? true
        : fidelity.atlas === "repack" && automatic && !spatialSources.get(bakeFolder) && { unify: [], mergeBlend: false, share: { representatives: 0 } } || undefined;
      // Apply the density and edge ceiling together to final page bindings.
      const packingProfile = tier?.textureMaxEdge ? { ...graphicsDelivery, tiers: { ...tiers,
        [preset]: { ...tier, textureMaxEdge: undefined } } } : graphicsDelivery;
      try {
        return await stageMobileCity(source, destination, preset, {
          atlas, gpuTextures: fidelity.textures === "authored" ? false : automatic, cli: encoder, textureCeiling: delivery.texture,
          geometryCli: executable, graphicsDelivery: packingProfile, preserveTextureResolution: true, skipLossless,
          meshLevelOffset: delivery.meshLevelOffset,
        });
      } finally {
        await rm(planned, { recursive: true, force: true });
      }
    }
    for (const delivery of gamePresets) {
      const { id: preset, label } = delivery;
      const entry = entries[preset];
      const packing = performance.now();
      const tierSource = join(bakedRoot, tierNames[preset]), tierBake = bakedTiers[tierNames[preset]];
      const destination = join(stage, entry);
      const report = await packTier(tierSource, destination, delivery);
      await publishPages(destination, delivery, `${label} (${preset})`, report);
      if (deliversGame)
        report.gameBundle = await stageGameBundle(standardSource, destination, tiers[preset]?.maxMapBytes ?? Number.MAX_SAFE_INTEGER,
          { navigation: options.navigation, validation, enforceBudget: false });
      warnDeliveryTextureReductions(warnings, report, label, preset);
      for (const [scope, bytes, budget] of [
        ["visual delivery", report.deliveryBytes, tiers[preset]?.maxDeliveryBytes],
        ["complete map", report.gameBundle?.bytes, tiers[preset]?.maxMapBytes],
      ]) {
        if (budget !== undefined && bytes > budget) {
          const warning = `${label} (${preset}) ${scope} is ${bytes.toLocaleString("en-US")} bytes, exceeding the ${budget.toLocaleString("en-US")}-byte project budget.`;
          warnings.push(warning);
          console.warn(`Warning: ${warning}`);
        }
      }
      const convergence = lightmapConvergenceWarning(tierBake.report);
      if (convergence) {
        const warning = `${label} (${preset}) ${convergence}`;
        warnings.push(warning);
        console.warn(`Warning: ${warning}`);
      }
      reports[preset] = { ...report, destination: entry, packSeconds: (performance.now() - packing) / 1000 };
      bakeByTier[preset] = tierBake.report;
    }
    await renameForPublication(join(standardSource, "collision.glb"), join(stage, "collision.glb"));
    // Records of the build that no renderer loads stay out of the folders a host serves.
    await mkdir(join(stage, "receipts"));
    await renameForPublication(join(standardSource, "manifest.json"), join(stage, "receipts/manifest.json"));
    for (const report of Object.values(reports)) if (report.gameBundle) {
      const { files, ...bundle } = report.gameBundle;
      report.gameBundle = { ...bundle, fileCount: files.length, largest: files.slice(0, 20) };
    }
    if (options.navigation) {
      const mediumGame = JSON.parse(await readFile(join(dirname(join(stage, entries.medium)), "game.json"), "utf8"));
      game.navigation = [dirname(entries.medium).replaceAll("\\", "/"), mediumGame.navigation].join("/");
    }
    await writeFile(join(stage, "game.json"), JSON.stringify({ ...game, visual: entries.medium }, null, 2) + "\n");
    if (options.ultra) {
      const ultraBake = join(staging, "ultra-bake");
      const still = await bakeTier(ultraBake, { resolution: tiers.ultra?.lightmapPageSize?.toString() }, "ultra");
      checkInputs(standard.inputs, still.inputs);
      entries.ultra = "ultra/scene.glb";
      const capture = deliveryTiers.find(tier => tier.capture);
      // The capture tier packs like every other tier; its rung keeps authored textures and geometry.
      const packing = performance.now();
      const report = await packTier(ultraBake, join(stage, entries.ultra), capture);
      await publishPages(join(stage, entries.ultra), capture, "Ultra", report);
      reports.ultra = { ...report, destination: entries.ultra, packSeconds: (performance.now() - packing) / 1000 };
      bakeByTier.ultra = still.report;
      warnMaterialDensity(warnings, still.report, "Ultra capture");
    }
    if (project.lodPolicy) standard.inputs.lodPolicy = project.lodPolicy;
    if (compilerBuild) {
      if (await reviewBuild(executable) !== compilerBuild) throw Error("The compiler changed during lighting publication.");
      standard.inputs.compilerBuild = compilerBuild;
    }
    if (project.deliveryHash) standard.inputs.companions[graphicsDeliveryAsset] = project.deliveryHash;
    await writeFile(join(stage, "receipts/delivery.json"), JSON.stringify({
      sharedMaterialTileMeters: tileMeters, sharedBake, bakeByTier, bundles: reports, warnings, stageSeconds: (performance.now() - started) / 1000,
    }, null, 2) + "\n");
    const generation = "builds/" + randomUUID();
    const latest = { version: 1, generation, inputs: standard.inputs, tiers: entries, warnings };
    const receipt = join(stage, "lighting.json");
    await writeFile(receipt, JSON.stringify(latest, null, 2) + "\n");
    await mkdir(join(directory, "builds"), { recursive: true });
    await renameForPublication(stage, join(directory, generation));
    unpublished = join(directory, generation);
    const lighting = generation + "/lighting.json";
    const updating = resolve(input) === join(directory, projectEntry);
    if (updating && !await matchesProjectLighting(project, standard.inputs))
      throw Error("Saved sources changed while lighting was building. Build the current project again.");
    if (!await matchesCatalogInputs(executable, standard.inputs.catalog))
      throw Error("Catalog sources changed while lighting was building. Build the current project again.");
    if (updating && !seedDelivery?.graphicsDelivery) {
      await updateStudioProject(directory, current => {
        if (current?.entry !== project.record.entry) throw Error("Saved sources changed while lighting was building. Build the current project again.");
        return { ...current, lighting };
      });
    } else {
      await saveStudioProject(project, directory, standard.inputs, lighting, updating ? project.record.entry : destinationEntry);
    }
    unpublished = undefined;
    return latest;
  } finally {
    if (unpublished) await discardPublicationStaging(unpublished);
    await discardPublicationStaging(staging);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: commandOptions });
  const [input] = positionals;
  const directory = values.out ?? (input?.endsWith(".studio.json") ? dirname(resolve(input)) : undefined);
  if (positionals.length !== 1 || !directory)
    throw Error("Usage: npm run lighting:publish -- SCENE.aml --out PROJECT_DIRECTORY [--ultra], or use a saved project.studio.json");
  try {
    const result = values["save-only"] ? await withProjectInput(input, directory, async source =>
      saveStudioProject(await projectInputs(source), resolve(directory)))
      : await publishLighting(input, directory, values);
    console.log(JSON.stringify(result));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    console.log(JSON.stringify({ error: message }));
    process.exitCode = 1;
  }
}
