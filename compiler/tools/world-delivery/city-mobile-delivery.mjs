import { annotateBuildingGroups } from "../../../tools/asset-pack/building-groups.mjs";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { MeshoptEncoder } from "meshoptimizer";
import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { remapAssemblyNodes } from "../../adapters/three/src/assemblyNodes.ts";
import { assertDeclaredGeometryLods, cityCompanionUris, entryBytes, localPath, readCityEntry, realDestination, settlePublishedFiles } from "./city-data-textures.mjs";
import { atlasFillRoles, gpuTextureImage, gpuTextureRoles, gpuTextureTiers, stageCityGpuTextures } from "./city-gpu-textures.mjs";
import { chartCoverage, fillDeliveryAtlas } from "./atlas-coverage.mjs";
import { bakedPageSize, bakedTexelDensities } from "./chart-atlas.mjs";
import { copyImmutable, writeImmutable } from "../delivery/immutable-file.mjs";
import { findMaterialsCli, materialsCliCandidates, mobileAtlasCommands, requireGpuMaterialsCli } from "../delivery/materials-cli.mjs";
import { creaseCarrierImages } from "../delivery/material-resources.mjs";
import { visitVisualNodes } from "../delivery/visual-graph.mjs";
import { prepareEntityVisuals } from "../delivery/profiled-visual.mjs";
import { entityDelivery, readGraphicsDelivery, tierMeshLevelOffset } from "../delivery/graphics-delivery.mjs";
import { DETAIL_BATCH_CELLS, reducedTextures, texturePreset, tierFidelity } from "../delivery/fidelity-ladder.mjs";
import { LOSSLESS_STEPS } from "../delivery/lossless-steps.mjs";
import { batchStaticDraws } from "../delivery/static-draws.mjs";
import { mergeDrawGroups } from "../delivery/draw-plan-merge.mjs";
import { drawPlanOf } from "../delivery/draw-plan.mjs";
import { textureTableKeys } from "./texture-table-keys.mjs";
import { compactProfileGeometry } from "../delivery/compact-visual.mjs";
import { bakedLightingResources } from "../../adapters/three/src/lighting/bakedResources.ts";
import { bounceProbeBytes } from "../../adapters/three/src/lighting/bounceVolume.ts";
import { cropProbeVolumes } from "../delivery/probe-bounds.mjs";
import { atlasTiers, mergeMobileAtlases } from "./mobile-atlas.mjs";
import { packStaticColorPages } from "./static-color-pages.mjs";
import { pruneMobileResources, sharePackedGeometryViews } from "./mobile-resources.mjs";
import { applyGraphicsVisibility } from "../../adapters/three/src/graphicsVisibility.ts";
import { MOBILE_DELIVERY as tiers } from "../../adapters/three/src/graphicsProfiles.generated.ts";

const WEBP = "EXT_texture_webp", MESHOPT = "EXT_meshopt_compression";
const MIN_TEXTURE_EDGE = 16, UNSCALED_TEXTURE_EDGE = 128;

/** Scale both edges together. Images already at or below the unscaled edge and
 * the short edge of a narrow strip keep enough texels to stay recognisable. */
export function mobileTextureSize(width, height, budget) {
  // GPU block formats store 4x4 texel blocks. Sizing to whole blocks here means
  // the page is filtered once, not again when it is compressed.
  const whole = value => budget.blockAligned ? Math.max(4, Math.ceil(value / 4) * 4) : value;
  const longest = Math.max(width, height);
  if (longest <= UNSCALED_TEXTURE_EDGE) return { width: whole(width), height: whole(height) };
  const scale = Math.min(1, Math.max(UNSCALED_TEXTURE_EDGE, Math.min(budget.maxDimension, Math.round(longest * budget.textureScale))) / longest);
  const edge = value => whole(Math.max(Math.min(value, MIN_TEXTURE_EDGE), Math.round(value * scale)));
  return { width: edge(width), height: edge(height) };
}
const extensions = new Set(["EXT_mesh_gpu_instancing", "KHR_materials_emissive_strength", "KHR_mesh_quantization", "MSFT_lod",
  "KHR_lights_punctual", "KHR_texture_transform", WEBP]);
const empty = Buffer.alloc(0);
const align = bytes => Math.ceil(bytes / 4) * 4;
const digest = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 24);

function profileGeometryCodecs(document) {
  const codecs = new Map(), aliased = new Set();
  const bytes = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 }, dimensions = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
  for (const accessor of document.accessors) {
    const id = accessor.bufferView, view = document.bufferViews[id];
    if (!view || accessor.sparse || accessor.byteOffset || codecs.has(id)) {
      aliased.add(id);
      continue;
    }
    const stride = bytes[accessor.componentType] * dimensions[accessor.type];
    if (stride * accessor.count !== view.byteLength) continue;
    if (view.target === 34962 && stride % 4 === 0 && !view.byteStride) codecs.set(id, { mode: "ATTRIBUTES", stride });
    if (view.target === 34963 && [2, 4].includes(stride)) codecs.set(id, { mode: "INDICES", stride });
  }
  for (const id of aliased) codecs.delete(id);
  return codecs;
}

function imageBindings(json) {
  const users = new Map(), images = new Map();
  for (const texture of json.textures ?? []) {
    const source = texture.extensions?.[WEBP]?.source ?? texture.source;
    if (!users.has(source)) users.set(source, []);
    users.get(source).push(texture);
  }
  const accessors = new Set(json.accessors.flatMap(a => [a.bufferView, a.sparse?.indices?.bufferView, a.sparse?.values?.bufferView]));
  for (const [index, image] of (json.images ?? []).entries()) {
    if (image.uri || !Number.isInteger(image.bufferView) || accessors.has(image.bufferView) || images.has(image.bufferView)
        || !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType) || !users.get(index)?.length)
      throw Error("Expected exclusive embedded PNG, JPEG or WebP city images.");
    images.set(image.bufferView, { image, index, textures: users.get(index) });
  }
  return images;
}

/**
 * Publish a visual-only city delivery. All map topology, lights and playable transforms remain downstream of the same AML.
 * The tier's lossy choices come from its fidelity rung (tools/delivery/fidelity-ladder.mjs); `gpuTextures` and
 * `atlas` given here replace the rung's texture and atlas settings with encoder or atlas options. `skipLossless`
 * leaves out lossless steps (`LOSSLESS_STEPS`) only to diagnose them; the report's `techniques` records each step.
 */
export async function stageMobileCity(source, destination, preset, { gpuTextures,
  blockAligned = false, fillAtlas = true, atlas, cli, graphicsDelivery, geometryCli = process.env.SUPERSPEC_CITY_LOD_CLI ?? process.env.RUST_CLI,
  packColorPages = false, preserveTextureResolution = false, textureCeiling, skipLossless = [],
  meshLevelOffset = tierMeshLevelOffset(graphicsDelivery, preset) } = {}) {
  const started = performance.now();
  const profile = graphicsDelivery?.tiers[preset];
  const fidelity = tierFidelity(graphicsDelivery, preset);
  for (const step of skipLossless) if (!LOSSLESS_STEPS.includes(step)) throw Error(`Unknown lossless step ${step}.`);
  const skipped = new Set(skipLossless);
  const packingPreset = texturePreset(fidelity, preset);
  const full = !reducedTextures(fidelity);
  // A shared atlas needs nothing but the materials CLI. A repack is the caller's to give, with the encoder it found.
  atlas ??= fidelity.atlas === "shared" || undefined;
  gpuTextures = fidelity.textures === "authored" ? false : gpuTextures ?? profile?.gpuTextures;
  const budget = full ? { textureScale: 1, blockAligned: false }
    : Object.hasOwn(tiers, packingPreset) && { ...tiers[packingPreset], blockAligned };
  if (!budget) throw Error("Choose a low or very-low mobile delivery.");
  if (atlas && full) throw Error("Atlas packing requires a reduced or minimal packing tier.");
  if (gpuTextures) {
    // KTX2 delivery: the same mobile pack with block-aligned pages, then the
    // tier's GPU texture compression and streaming.
    const gpuOptions = gpuTextures === true ? {} : gpuTextures;
    const materialsCli = await requireGpuMaterialsCli(gpuOptions.cli ?? cli, materialsCliCandidates(geometryCli), atlas ? mobileAtlasCommands : []);
    const final = resolve(destination), temporary = resolve(dirname(final), ".mobile-" + randomUUID());
    try {
      const staged = resolve(temporary, basename(final));
      // `maps.fillAtlas: false` publishes the pages as they are, for comparison.
      const report = await stageMobileCity(source, staged, preset, { blockAligned: true, gpuTextures: false, atlas, cli: materialsCli, geometryCli, graphicsDelivery, packColorPages, preserveTextureResolution, skipLossless, meshLevelOffset,
        fillAtlas: gpuOptions.maps?.fillAtlas !== false });
      const gpuStarted = performance.now();
      const maps = profile?.textureMaxEdge || preserveTextureResolution
        ? { ...gpuTextureTiers[packingPreset], ...gpuOptions.maps, preserveDimensions: true,
          ...(preserveTextureResolution && {streaming: false, textureCeiling}),
          emissiveScale: 1, normalScale: 1, dataScale: 1, weakNormalRms: 0, dropFlatNormals: false, constantSurface: false }
        : gpuOptions.maps;
      const { records, ...gpu } = await stageCityGpuTextures({ source: staged, destination: final, tier: packingPreset,
        ...gpuOptions, maps, cli: materialsCli });
      const textureReductions = { ...report.textureReductions, gpuResizedImages: gpu.resizedImages, gpuDroppedMapBindings: gpu.droppedMapBindings };
      report.techniques.lossy.textures = fidelity.textures;
      return { ...report, destination: gpu.destination, deliveryBytes: gpu.deliveryBytes, gpuTextures: gpu,
        ...(Object.values(textureReductions).some(Boolean) ? { textureReductions } : {}),
        packingSeconds: { ...report.packingSeconds, gpuTextureDelivery: (performance.now() - gpuStarted) / 1000,
          total: (performance.now() - started) / 1000 } };
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }
  source = await realpath(resolve(source));
  const input = dirname(source), output = await realDestination(dirname(resolve(destination)));
  destination = resolve(output, basename(destination));
  if (input === output) throw Error("Stage the mobile pack in a separate directory.");
  const { json, tail, compactProvenance } = readCityEntry(await readFile(source));
  const embedded = tail.length > 0;
  const bin = embedded && tail.length >= 8 && tail.toString("ascii", 4, 8) === "BIN\0" &&
    tail.readUInt32LE(0) === tail.length - 8 && tail.subarray(8);
  const buffersAdmitted = json.buffers?.length && json.buffers.every((buffer, index) => {
    if (buffer.extensions || !Number.isSafeInteger(buffer.byteLength) || buffer.byteLength < 0) return false;
    if (!embedded || index !== 0) return typeof buffer.uri === "string" && buffer.uri.length > 0;
    return bin && !buffer.uri && bin.length >= buffer.byteLength && bin.length - buffer.byteLength <= 3;
  });
  if (!buffersAdmitted || !json.scenes?.[json.scene ?? 0]?.extras?.worldSpec || json.animations?.length || json.skins?.length ||
      json.bufferViews?.some(view => view.extensions) ||
      [...(json.extensionsUsed ?? []), ...(json.extensionsRequired ?? [])].some(extension => !extensions.has(extension)))
    throw Error("Expected a published WorldSpec GLB with PNG, JPEG or WebP textures.");
  const scene = json.scenes[json.scene ?? 0].extras;
  assertDeclaredGeometryLods(json);
  if (scene.worldSpecTextureLod || scene.worldSpecBlockProxy) throw Error("Use the city pack before optional streaming or block proxies.");
  // A page the bake already made at a reduced texel density (chart-atlas.mjs) loses only what
  // is left of this tier's reduction, usually nothing. Other images scale by the tier as before.
  const deliveredSize = document => {
    const baked = bakedTexelDensities(document);
    return (width, height, image) => {
      const cap = profile?.textureMaxEdge;
      if (cap !== undefined) {
        const scale = Math.min(1, cap / Math.max(width, height));
        return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
      }
      if (preserveTextureResolution) return { width, height };
      return baked.has(image) ? bakedPageSize(width, height, baked.get(image), budget.textureScale, budget.blockAligned ? 4 : 1)
        : mobileTextureSize(width, height, budget);
    };
  };
  const companions = cityCompanionUris(json);
  let sourceBytes = (await stat(source)).size;
  for (const uri of companions) sourceBytes += (await stat(localPath(input, uri))).size;
  // Every tier stages through the entity profiles, where the draw plan runs.
  graphicsDelivery ??= { version: 2, tiers: {}, profiles: { default: {} }, entities: {} };
  const compactGeometry = fidelity.geometry !== "full";
  const bufferCache = new Map();
  const inputBuffers = json.buffers;
  const sourceBuffer = async (index) => {
    const buffer = inputBuffers[index];
    if (bin && index === 0) return bin.subarray(0, buffer.byteLength);
    if (!bufferCache.has(index)) {
      if (bufferCache.size >= 6) bufferCache.delete(bufferCache.keys().next().value);
      bufferCache.set(index, readFile(localPath(input, buffer.uri)).then(bytes => {
        if (bytes.length !== buffer.byteLength) throw Error("Invalid city buffer size.");
        return bytes;
      }));
    }
    return bufferCache.get(index);
  };
  const read = async (index) => {
    const view = json.bufferViews[index];
    const data = await sourceBuffer(view.buffer), start = view.byteOffset ?? 0;
    if (start + view.byteLength > data.length) throw Error("Invalid city buffer view.");
    return data.subarray(start, start + view.byteLength);
  };
  const replacement = new Map();
  const selection = applyGraphicsVisibility(json, preset);
  const add = (bytes, view, codec) => {
    const id = json.bufferViews.push({ buffer: 0, byteLength: bytes.length, ...view }) - 1;
    replacement.set(id, { bytes, ...codec });
    return id;
  };
  const currentBytes = id => replacement.get(id)?.bytes ?? read(id);
  const profileStarted = performance.now();
  const planned = Boolean(drawPlanOf(json)?.groups.length);
  const lightmapped = json.scenes.some(({ extras }) => bakedLightingResources(extras).lightmapPages?.length);
  const policyFor = graphicsDelivery && entityDelivery(graphicsDelivery, preset, json.extras?.superspec?.architecture);
  let staticColorPages;
  // The tier's finest delivered level is chosen first, so batching, the draw plan and lightmap
  // retention see only the levels that ship and nothing writes the levels it drops.
  const profiled = graphicsDelivery && await prepareEntityVisuals(json, preset, graphicsDelivery, currentBytes, (bytes) => sharp(bytes),
    async (document, policyFor, materials) => {
      if (atlas && packColorPages) staticColorPages = await packStaticColorPages(document, { policyFor, read: currentBytes, add, textureSize: deliveredSize(document) });
      // A packed one-texel gutter is valid only when later stages preserve its
      // dimensions and filtering. Reduced tiers can still join an existing page.
      const combined = new Map();
      const batched = await batchStaticDraws(document, policyFor, materials, currentBytes, add, {
        combined, packDecalPages: full && !atlas && !profile?.textureMaxEdge && !blockAligned,
      });
      // The compiler's draw plan covers what the tier's own batching left apart. An entity
      // that opts out of batching stays apart. Entities of one profile join one another.
      // Geometry the compaction stage still reduces per entity merges alone, so that stage
      // finds it by its identity.
      // Profiles join by what they ask for, not by name, so equal policies share their draws.
      const policyKey = policy => JSON.stringify(policy, (_, value) => value instanceof RegExp ? value.source : value);
      const shared = policyKey(policyFor()), profiles = new Map();
      const reduces = policy => (policy.triangleFraction ?? 1) < 1 && policy.simplifyErrorMeters;
      // A far stand-in copies geometry as it is now, so it waits out what is still to be reduced.
      const finished = node => !reduces(policyFor(node.extras?.objectId));
      // Material tables join draws of one material structure; a table stacks each lane at one delivered size.
      // Images that keep their resolution here and through GPU encoding are keyed by size and type; others by identity.
      const keepsSize = (full || preserveTextureResolution) && !profile?.textureMaxEdge;
      const materialTables = skipped.has("materialTables") ? undefined : { textureKey: await textureTableKeys(document, async image => {
        const view = document.images?.[image]?.bufferView;
        return view === undefined ? undefined : currentBytes(view);
      }, { decode: keepsSize }) };
      if (skipped.has("drawPlan")) return { ...batched };
      const drawGroups = await mergeDrawGroups(document, currentBytes, add, { prune: true, combined, finished, materialTables,
        detailBatchCell: DETAIL_BATCH_CELLS[fidelity.detailBatches], pageArrays: !skipped.has("lightmapPageArrays"), partition(node) {
        const policy = policyFor(node.extras?.objectId);
        if (policy.batchStatic === false) return false;
        const key = policyKey(policy);
        if (key === shared) return "";
        if (reduces(policy)) return `owner:${node.extras?.objectId}`;
        if (!profiles.has(key)) profiles.set(key, profiles.size);
        return `profile:${profiles.get(key)}`;
      } });
      return { ...batched, drawGroups: { groups: drawGroups.groups, mergedNodes: drawGroups.mergedNodes, instancedNodes: drawGroups.instancedNodes,
        mergedDraws: drawGroups.sourceDraws, kept: drawGroups.kept } };
    }, policyFor, { minimumSourceLevel: meshLevelOffset });
  const atlasStarted = performance.now();
  if (preset === "very-low") delete scene.paintedLawn; // The opaque turf and its tips remain.
  scene.worldSpecDelivery = { version: 1, preset };
  // Optional: each building's atlas pages merged into a few per material class (mobile-atlas.mjs).
  // Profiled entities carry independent bounds and switches. Merge charts within
  // their meshes; the archive preset also joins selected placements across nodes.
  const retainedMeshes = graphicsDelivery && atlas ? new Set() : undefined;
  if (retainedMeshes) visitVisualNodes(json, node => {
    // Per-triangle source ranges in spatial batches refer to these exact triangles.
    if (node.mesh !== undefined && node.extras?.worldSpecStaticBatch?.version !== 1) retainedMeshes.add(json.meshes[node.mesh]);
  });
  const merged = atlas ? await mergeMobileAtlases(json, { tier: { ...atlasTiers[packingPreset],
    ...(graphicsDelivery ? { meshes: ".*" } : {}), ...(atlas === true ? {} : atlas),
    ...(graphicsDelivery ? { placedMeshes: undefined } : {}) }, read: currentBytes, replacement, retainedMeshes,
    textureSize: deliveredSize(json), cli }) : undefined;
  // Atlas discovery uses the published quantized chart layout. Compact it only
  // after atlasing, using the rewritten geometry where the atlas made changes.
  const compactStarted = performance.now();
  const compacted = compactGeometry && await compactProfileGeometry(json, preset, graphicsDelivery,
    currentBytes, add, policyFor, { retainSource: compactProvenance });
  const packStarted = performance.now();
  if (profile?.probeBounds !== undefined) await cropProbeVolumes(json, profile.probeBounds, currentBytes, add);
  const { views, materialViews, raw, prunedMeshes, prunedImages } = pruneMobileResources(json);
  const sharedGeometryViews = graphicsDelivery ? sharePackedGeometryViews(json, replacement) : 0;
  const compressedLightmap = new Set(), probeCodecs = new Map();
  // Lightmap planes and probes compress without loss, so every tier takes them.
  if (!skipped.has("lightmapCompression")) for (const { extras } of json.scenes) {
    const { lightmapPages, probes, probeRegions } = bakedLightingResources(extras);
    const volumes = probeRegions?.map(region => region.volume) ?? [];
    if (probes) volumes.push(probes);
    for (const probes of volumes) {
      const stride = bounceProbeBytes[probes.encoding];
      if (!stride || probes.version !== 1 || probes.dimensions?.length !== 3 || !probes.dimensions.every(n => Number.isSafeInteger(n) && n > 0)
        || probes.dimensions.reduce((total, n) => total * n, stride) !== json.bufferViews[probes.bufferView]?.byteLength)
        throw Error("Irradiance probe dimensions do not match the published buffer.");
      probeCodecs.set(probes.bufferView, { mode: "ATTRIBUTES", stride: probes.encoding === "sky-bounce-rgba16f" ? 16 : 12 });
    }
    for (const page of lightmapPages ?? []) {
      if (page.encoding) continue;
      const planes = [page.transportFormat === "uastc-hdr-luma-chroma" ? undefined : page.transport,
        page.chroma, page.sky, page.shadow].filter(id => id !== undefined);
      // Each plane costs its own gzip header and trailer, even on a one-texel page.
      if (!profile?.compressLightmaps && planes.every(id => json.bufferViews[id].byteLength < 1024)) continue;
      for (const id of planes) compressedLightmap.add(id);
      page.encoding = "gzip";
    }
  }
  let counts;
  if (graphicsDelivery) {
    const kept = [];
    let draws = 0, triangles = 0;
    visitVisualNodes(json, (node, id) => {
      kept.push(id);
      if (node.mesh === undefined) return;
      for (const part of json.meshes[node.mesh].primitives) {
        draws++;
        const instanced = node.extensions?.EXT_mesh_gpu_instancing?.attributes.TRANSLATION;
        if ((part.mode ?? 4) === 4) triangles += json.accessors[part.indices ?? part.attributes.POSITION].count / 3
          * (instanced === undefined ? 1 : json.accessors[instanced].count);
      }
    });
    const ids = new Map(kept.map((id, index) => [id, index]));
    remapAssemblyNodes(json, id => {
      if (!ids.has(id)) throw Error(`Missing retained assembly node ${id}.`);
      return ids.get(id);
    });
    json.nodes = kept.map(id => json.nodes[id]);
    for (const node of json.nodes) {
      if (node.children) node.children = node.children.map(id => ids.get(id));
      const chain = node.extensions?.MSFT_lod;
      if (chain) chain.ids = chain.ids.map(id => ids.get(id));
    }
    for (const scene of json.scenes) if (scene.nodes) scene.nodes = scene.nodes.map(id => ids.get(id));
    counts = { draws, triangles, nodes: kept.length };
  }
  const profileCodecs = profileGeometryCodecs(json);
  // Views are re-placed as they are packed below, so geometry is read where it was published.
  const published = json.bufferViews.map(view => ({ buffer: view.buffer, byteOffset: view.byteOffset ?? 0, byteLength: view.byteLength }));
  const readPublished = async id => {
    if (replacement.has(id)) return replacement.get(id).bytes;
    const place = published[id], data = await sourceBuffer(place.buffer);
    if (place.byteOffset + place.byteLength > data.length) throw Error("Invalid city buffer view.");
    return data.subarray(place.byteOffset, place.byteOffset + place.byteLength);
  };
  const images = imageBindings(json), textureSize = deliveredSize(json);
  const liveViews = new Map([...new Set(views.map(item => item.bufferView))].sort((a, b) => a - b).map((id, index) => [id, index]));
  const plan = inputBuffers.map(() => []);
  for (const id of liveViews.keys()) plan[json.bufferViews[id].buffer].push(id);
  const buffers = [];
  const folder = basename(destination, ".glb") + "-data";
  const produced = new Set();
  let fallbackBytes = 0, geometryBytes = 0, decodedTextureBytes = 0, imageBytes = 0, filledPages = 0, resizedImages = 0;
  // Only the KTX2 delivery repairs atlas fill; the default pack keeps its published pixels.
  const imageRoles = gpuTextureRoles(json);
  const carriers = creaseCarrierImages(json);
  const authoredViews = new Set(materialViews.map(view => view.bufferView));
  const atlasRoles = budget.blockAligned && fillAtlas ? imageRoles : undefined;
  const coverage = atlasRoles && chartCoverage(json, readPublished, gpuTextureImage);
  await MeshoptEncoder.ready;
  const enabled = new Set();
  async function publishBuffer(bytes) {
    const uri = folder + "/mobile-" + digest(bytes) + ".bin";
    await writeImmutable(localPath(output, uri), bytes);
    produced.add(uri);
    buffers.push({ uri, byteLength: bytes.length });
  }
  for (const [buffer, views] of plan.entries()) {
    if (!views.length) continue;
    const packedBuffer = buffers.length;
    const parts = [];
    let end = 0;
    for (const id of views) {
      const view = json.bufferViews[id], image = images.get(id), revised = replacement.get(id);
      const page = merged?.pages.get(id) ?? staticColorPages?.pages.get(id);
      let bytes = revised?.bytes ?? page ?? await read(id);
      let codec = revised?.mode ? revised : profileCodecs.get(id) ?? probeCodecs.get(id);
      if (compressedLightmap.has(id)) bytes = gzipSync(bytes, { level: 9 });
      if (!codec && view.target === 34962 && view.byteStride && view.byteStride % 4 === 0 && bytes.length % view.byteStride === 0)
        codec = { mode: "ATTRIBUTES", stride: view.byteStride };
      if (image && ((full || preserveTextureResolution) && !profile?.textureMaxEdge || authoredViews.has(id) || imageRoles.get(image.index)?.has("live") || carriers.has(image.index))) {
        const source = await sharp(bytes).metadata();
        if (!source.width || !source.height) throw Error(`Invalid retained city image ${image.index}.`);
        imageBytes += bytes.length;
        decodedTextureBytes += source.width * source.height * 4;
      } else if (image) {
        const source = await sharp(bytes).metadata();
        let pixels = sharp(bytes);
        const roles = atlasRoles?.get(image.index);
        if (roles?.size && !staticColorPages?.pages.has(id) && [...roles].every(role => atlasFillRoles.includes(role))) {
          // Shrinking a page mixes its unused area into the charts beside it. At a
          // quarter or an eighth of the edge that turns thin parts the fill colour,
          // so the unused area first takes the colour of the charts around it.
          const charted = await coverage.mask(coverage.users(image.index), source.width, source.height);
          if (charted?.includes(0) && charted.includes(1)) {
            const raw = await sharp(bytes).toColourspace("srgb").ensureAlpha().raw({ depth: "uchar" }).toBuffer();
            const filled = await fillDeliveryAtlas(raw, source.width, source.height, charted, cli);
            pixels = sharp(filled, { raw: { width: source.width, height: source.height, channels: 4 } });
            filledPages++;
          }
        }
        const { data, info } = await pixels.resize({ ...(page ? { width: source.width, height: source.height } : textureSize(source.width, source.height, image.index)),
          fit: "fill" }).webp({ lossless: true, exact: true, effort: 1 })
          .toBuffer({ resolveWithObject: true });
        bytes = data;
        image.image.mimeType = "image/webp";
        imageBytes += bytes.length;
        decodedTextureBytes += info.width * info.height * 4;
        if (info.width < source.width || info.height < source.height) resizedImages++;
        enabled.add(WEBP);
        for (const texture of image.textures) {
          delete texture.source;
          texture.extensions = { ...texture.extensions, [WEBP]: { source: image.index } };
        }
      }
      if ((codec && !probeCodecs.has(id)) || view.target === 34962 || view.target === 34963) geometryBytes += bytes.length;
      view.byteLength = bytes.length;
      view.byteOffset = end;
      view.buffer = packedBuffer;
      if (codec && bytes.length >= 32 && !skipped.has("meshopt")) {
        const count = bytes.length / codec.stride;
        // Transport chunks can start on any byte. The pinned encoder reads
        // index streams as aligned 16- or 32-bit words before copying to Wasm.
        const source = codec.mode !== "ATTRIBUTES" && bytes.byteOffset % codec.stride
          ? Uint8Array.from(bytes) : bytes;
        const compressed = MeshoptEncoder.encodeGltfBuffer(source, count, codec.stride, codec.mode);
        if (compressed.length < bytes.length) {
          enabled.add(MESHOPT);
          view.extensions = { [MESHOPT]: { buffer: packedBuffer, byteOffset: end, byteLength: compressed.length,
            byteStride: codec.stride, count, mode: codec.mode } };
          view.buffer = -1;
          view.byteOffset = fallbackBytes;
          fallbackBytes += align(bytes.length);
          bytes = compressed;
        }
      }
      parts.push(bytes, Buffer.alloc(align(bytes.length) - bytes.length));
      end += align(bytes.length);
    }
    await publishBuffer(Buffer.concat(parts, end));
  }
  const rawBuffers = new Map();
  for (const record of raw) {
    const original = record.buffer;
    if (!rawBuffers.has(original)) {
      rawBuffers.set(original, buffers.length);
      await publishBuffer(await sourceBuffer(original));
    }
    record.buffer = rawBuffers.get(original);
  }
  json.bufferViews = [...liveViews.keys()].map(id => json.bufferViews[id]);
  for (const reference of views) reference.bufferView = liveViews.get(reference.bufferView);
  if (fallbackBytes) {
    const index = buffers.length;
    for (const view of json.bufferViews) if (view.buffer === -1) view.buffer = index;
    buffers.push({ byteLength: fallbackBytes, extensions: { [MESHOPT]: { fallback: true } } });
  }
  json.buffers = buffers;
  json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), ...enabled])];
  json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), ...enabled])];
  annotateBuildingGroups(json);
  const result = entryBytes(json, empty, { compactProvenance });
  let deliveryBytes = result.length;
  for (const uri of cityCompanionUris(json)) {
    const path = localPath(output, uri);
    if (!produced.has(uri)) await copyImmutable(localPath(input, uri), path);
    deliveryBytes += (await stat(path)).size;
  }
  await mkdir(output, { recursive: true });
  const pending = destination + "." + randomUUID() + ".tmp";
  try {
    await writeImmutable(pending, result);
    await rename(pending, destination);
  } finally { await rm(pending, { force: true }); }
  // Republishing over an earlier delivery leaves none of its unreferenced files behind.
  const removedFiles = await settlePublishedFiles(destination, json);
  const resizedAtlasRegions = (merged?.report.resizedRegions ?? 0) + (staticColorPages?.resizedRegions ?? 0);
  const step = (name, reason) => skipped.has(name) ? "opted-out" : reason ? `not-applicable: ${reason}` : "applied";
  const techniques = {
    lossless: {
      drawPlan: step("drawPlan", !planned && "the scene has no draw plan"),
      materialTables: step("materialTables", !planned && "the scene has no draw plan"),
      lightmapPageArrays: step("lightmapPageArrays", !planned ? "the scene has no draw plan" : !lightmapped && "the scene has no lightmap pages"),
      lightmapCompression: step("lightmapCompression", !lightmapped && "the scene has no lightmap pages"),
      meshopt: step("meshopt"),
    },
    lossy: { level: fidelity.level, textures: "authored", atlas: !merged ? "none" : atlas === true || atlas.share?.representatives ? "shared" : "repack",
      geometry: compacted ? fidelity.geometry : "full", detailBatches: fidelity.detailBatches, overrides: fidelity.overrides },
  };
  return { preset, destination, techniques, sourceBytes, deliveryBytes, geometryBytes, imageBytes, decodedTextureBytes, sharedGeometryViews, ...profiled, ...compacted, ...counts,
    ...(resizedImages || resizedAtlasRegions ? { textureReductions: { resizedImages, resizedAtlasRegions } } : {}),
    packingSeconds: { source: (profileStarted - started) / 1000, entityProfiles: (atlasStarted - profileStarted) / 1000,
      atlas: (compactStarted - atlasStarted) / 1000, compactGeometry: (packStarted - compactStarted) / 1000,
      packAndPublish: (performance.now() - packStarted) / 1000, total: (performance.now() - started) / 1000 },
    ...selection, prunedMeshes, prunedImages, removedFiles, ...(atlasRoles ? { filledPages } : {}),
    ...(merged ? { atlas: merged.report } : {}),
    ...(staticColorPages ? { staticColorPages: { pages: staticColorPages.pages.size, primitives: staticColorPages.primitives } } : {}) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: "string" },
    preset: { type: "string" }, "gpu-textures": { type: "boolean" }, "graphics-delivery": { type: "string" },
    "color-codec": { type: "string" }, "texture-cache": { type: "string" }, cli: { type: "string" }, "geometry-cli": { type: "string" },
    atlas: { type: "boolean" }, "atlas-tier": { type: "string" } } });
  if (positionals.length !== 1 || !values.out || !values.preset)
    throw Error("Usage: node city-mobile-delivery.mjs CITY.glb --preset low|very-low --out CITY.PRESET.glb\n"
      + "  [--gpu-textures [--color-codec etc1s|uastc] [--texture-cache DIR]]  KTX2 textures with the tier's map content and streaming\n"
      + "  [--atlas [--atlas-tier JSON]]  merge each building's atlas pages and primitives per material class\n"
      + "  [--graphics-delivery FILE]  select entity geometry and materials before packing the tier\n"
      + "  [--cli PATH]  select the native materials CLI. --cli js selects JavaScript when --gpu-textures is absent.\n"
      + "  [--geometry-cli superspec]  locate the materials encoder beside the compiler");
  const atlas = (values.atlas || values["atlas-tier"]) && JSON.parse(values["atlas-tier"] ?? "{}");
  const gpuTextures = values["gpu-textures"] && { colorCodec: values["color-codec"], cacheDirectory: values["texture-cache"] };
  const cli = !gpuTextures && (atlas || values.cli !== undefined)
    ? await findMaterialsCli(values.cli, atlas ? mobileAtlasCommands : [], materialsCliCandidates(values["geometry-cli"] ?? process.env.SUPERSPEC_CITY_LOD_CLI))
    : values.cli;
  console.log(JSON.stringify(await stageMobileCity(positionals[0], values.out, values.preset,
    { gpuTextures, atlas, cli, geometryCli: values["geometry-cli"],
      graphicsDelivery: values["graphics-delivery"] && readGraphicsDelivery(await readFile(values["graphics-delivery"])) }), null, 2));
}
