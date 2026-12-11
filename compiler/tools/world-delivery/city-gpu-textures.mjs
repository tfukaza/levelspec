// Opt-in derived pack whose every texture is a Basis Universal KTX2 image. The
// browser transcodes each one to the GPU's own block format (ASTC or ETC2 on
// phones, BC7 on desktop), so a texture costs a quarter or an eighth of RGBA8.
import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, relative, resolve } from "node:path";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";
import { bakedLightingBufferViews } from "../../adapters/three/src/lighting/bakedResources.ts";
import { creaseCarrier, creaseCarrierImages, materialResources, textureImage as imageOf } from "../delivery/material-resources.mjs";
import { chartCoverage, fillDeliveryAtlas } from "./atlas-coverage.mjs";
import { assertDeclaredGeometryLods, cityCompanionUris, entryBytes, localPath, readCityEntry, realDestination, settlePublishedFiles } from "./city-data-textures.mjs";
import { admitCoreTextureLods, cachedCoreTextureLod, exclusiveTextureLods } from "./city-texture-lod.mjs";
import { copyImmutable, writeImmutable } from "../delivery/immutable-file.mjs";
import { requireGpuMaterialsCli } from "../delivery/materials-cli.mjs";
import { bakedTexelDensities } from "./chart-atlas.mjs";
import { nativeTextureArtifact, nativeTextureCodec } from "./native-texture-codec.mjs";

const BASIS = "KHR_texture_basisu", WEBP = "EXT_texture_webp", MESHOPT = "EXT_meshopt_compression";
const digest = bytes => createHash("sha256").update(bytes).digest("hex").slice(0, 24);
const block = value => Math.max(4, Math.ceil(value / 4) * 4);
const MIN_STREAMED_TEXELS = 256 * 256;
// Publish pages above this encoding budget in their original formats.
const MAX_ENCODER_TEXELS = 12 * 1024 * 1024;

/** Map content per delivery tier. Medium changes no map; the reduced tiers
 * trade the maps the project owner allowed them to lose, and publish quarter
 * edge companions so a viewer starts on those and fetches near textures later.
 * `streaming: true` pairs what the Medium texture LOD policy pairs; "all" pairs
 * every surface family. A viewer that does not stream shows the near textures. */
export const gpuTextureTiers = Object.freeze({
  // Medium and High keep every map as authored, and colour in the codec that shows it best.
  medium: Object.freeze({ colorCodec: "uastc" }),
  high: Object.freeze({ colorCodec: "uastc" }),
  // Low and Very Low favour size (project owner, 2026-11-22). Low drops normal
  // pages whose RMS tilt is under 6/255 (about 3 degrees), halves the rest and
  // the roughness pages, and compresses data maps harder.
  low: Object.freeze({ emissiveScale: .25, normalScale: .5, dataScale: .5, weakNormalRms: 6, streaming: "all",
    profiles: Object.freeze({ data: "data-small" }) }),
  // Very Low is colour, emission and finish detail with constant roughness and metalness.
  "very-low": Object.freeze({ emissiveScale: .25, constantSurface: true, streaming: "all",
    profiles: Object.freeze({ "color-etc1s": "color-etc1s-small", data: "data-small" }) }),
});

/** Images every surface family may stream: used only as colour, normal or
 * roughness, in one role, and never through a reference outside those slots. */
function streamableImages(json) {
  const uses = new Map(), blocked = new Set();
  const use = (texture, role) => {
    if (!["color", "normal", "mr"].includes(role)) { blocked.add(texture); return; }
    if (!uses.has(texture)) uses.set(texture, new Set());
    uses.get(texture).add(role);
  };
  for (const material of json.materials ?? []) {
    for (const [role, owner, key] of slots(material)) use(owner[key].index, role);
    const detail = material.extras?.worldSpecSurface?.detailTexture;
    if (detail !== undefined) blocked.add(detail);
  }
  for (const scene of json.scenes ?? []) if (scene.extras?.worldSpecConcreteDetail?.texture !== undefined) blocked.add(scene.extras.worldSpecConcreteDetail.texture);
  const images = new Map();
  for (const [index, texture] of (json.textures ?? []).entries()) {
    const image = imageOf(texture), group = images.get(image) ?? { textures: [], roles: new Set(), blocked: false };
    group.textures.push(index);
    if (blocked.has(index) || !uses.has(index)) group.blocked = true;
    else for (const role of uses.get(index)) group.roles.add(role);
    images.set(image, group);
  }
  return new Map([...images].filter(([, group]) => !group.blocked && group.roles.size === 1));
}

/** Root-mean-square tilt of a tangent-space normal page, in 8-bit steps. */
export function normalStrength(rgba, mask) {
  let sum = 0, count = 0;
  if (mask && !mask.includes(1)) mask = undefined;
  for (let i = 0; i < rgba.length; i += 4) {
    if (mask && !mask[i >> 2]) continue;
    sum += (rgba[i] - 128) ** 2 + (rgba[i + 1] - 128) ** 2; count += 2;
  }
  return Math.sqrt(sum / count);
}

const slots = material => [
  ["color", material.pbrMetallicRoughness, "baseColorTexture"], ["mr", material.pbrMetallicRoughness, "metallicRoughnessTexture"],
  ["normal", material, "normalTexture"], ["occlusion", material, "occlusionTexture"], ["emissive", material, "emissiveTexture"],
].filter(([, owner, key]) => owner?.[key]);
const reducesSlot = (role, material) => role === "mr" || role === "normal" || role === "occlusion" && !creaseCarrier(material);
export { imageOf as gpuTextureImage };
/** Roles whose pages are atlases with unused area that must not bleed into charts.
 * Emission is left alone: its unused area is black, which is no emission. */
export const atlasFillRoles = Object.freeze(["color", "mr", "normal", "occlusion"]);

/** Roles of every image, including the references outside glTF materials. */
export function gpuTextureRoles(json) {
  const roles = new Map();
  const add = (texture, role) => {
    const image = imageOf(json.textures?.[texture]);
    if (!Number.isInteger(image) || !json.images?.[image]) throw Error(`Invalid city texture reference ${texture}.`);
    if (!roles.has(image)) roles.set(image, new Set());
    roles.get(image).add(role);
  };
  for (const material of json.materials ?? []) {
    for (const [role, owner, key] of slots(material)) add(owner[key].index, role);
    for (const argument of materialResources(material).textures) add(argument.texture, "live");
    const detail = material.extras?.worldSpecSurface?.detailTexture;
    if (detail !== undefined) add(detail, "detail");
  }
  for (const scene of json.scenes ?? []) {
    const grain = scene.extras?.worldSpecConcreteDetail?.texture;
    if (grain !== undefined) add(grain, "grain");
  }
  return roles;
}

/** The codec recipe for an image, from every role it is sampled in. */
export function gpuTextureProfileName(roles, hasAlpha, colorCodec = "etc1s") {
  // Cutouts and blended glass keep UASTC: ETC1S alpha is a second, coarser image.
  if (roles.has("color")) return hasAlpha || colorCodec === "uastc" ? "color" : "color-etc1s";
  if (roles.has("emissive")) return roles.size === 1 ? "emissive" : "color";
  return roles.size === 1 && roles.has("normal") ? "normal" : "data";
}

function scaleFor(roles, maps) {
  if (roles.size !== 1) return 1;
  if (roles.has("emissive")) return maps.emissiveScale ?? 1;
  if (roles.has("normal")) return maps.normalScale ?? 1;
  if (roles.has("mr")) return maps.dataScale ?? 1;
  return 1;
}

async function decode(bytes) {
  const { data, info } = await sharp(bytes).toColourspace("srgb").ensureAlpha().raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true });
  if (info.channels !== 4) throw Error("Expected an image that decodes to RGBA8.");
  return { rgba: data, width: info.width, height: info.height };
}

/** Keep the established libvips resize for the whole RGBA page and its coverage. */
async function resize({ rgba, width, height }, toWidth, toHeight) {
  if (width === toWidth && height === toHeight) return rgba;
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .resize({ width: toWidth, height: toHeight, fit: "fill" }).raw().toBuffer();
}

const hasAlpha = rgba => { for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) return true; return false; };
/** Every texel is the unperturbed tangent-space normal. */
export function flatNormals(rgba) {
  for (let i = 0; i < rgba.length; i += 4)
    if ((rgba[i] !== 127 && rgba[i] !== 128) || (rgba[i + 1] !== 127 && rgba[i + 1] !== 128) || rgba[i + 2] !== 255) return false;
  return true;
}
/** Mean roughness (G) and metalness (B) of the charted texels. Unused atlas
 * area is published as (0,255,0) or black and would bias a plain average. */
export function surfaceConstants(rgba, mask) {
  let rough = 0, metal = 0, count = 0;
  // With a coverage mask the charted texels are known; without one they are told from the fill colours.
  if (mask && !mask.includes(1)) mask = undefined;
  for (let i = 0; i < rgba.length; i += 4) {
    if (mask ? !mask[i >> 2] : rgba[i] === 0 && rgba[i + 2] === 0 && (rgba[i + 1] === 255 || rgba[i + 1] === 0)) continue;
    rough += rgba[i + 1]; metal += rgba[i + 2]; count++;
  }
  return count ? { roughness: rough / count / 255, metalness: metal / count / 255 } : { roughness: 1, metalness: 0 };
}

function chainBytes(width, height, bytesPerBlock) {
  let bytes = 0;
  for (let w = width, h = height; ; w = Math.max(1, w >> 1), h = Math.max(1, h >> 1)) {
    bytes += bytesPerBlock ? Math.ceil(w / 4) * Math.ceil(h / 4) * bytesPerBlock : w * h * 4;
    if (w === 1 && h === 1) return bytes;
  }
}

const psnr = (a, b, channels) => {
  let error = 0;
  for (let i = 0; i < a.length; i += 4) for (const c of channels) error += (a[i + c] - b[i + c]) ** 2;
  return error ? 10 * Math.log10(255 * 255 * (a.length / 4) * channels.length / error) : 99;
};
const measuredChannels = { normal: [0, 1], mr: [1, 2], occlusion: [0, 1] };

async function limited(items, limit, work) {
  let next = 0, failure;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failure && next < items.length) {
      try { await work(items[next++]); }
      catch (error) { failure ??= error; }
    }
  }));
  if (failure) throw failure;
}

/** Stage `source` as a pack that requires KHR_texture_basisu. Geometry, nodes,
 * lights, materials and every non-texture record keep their indices. */
export async function stageCityGpuTextures({ source, destination, tier, maps = gpuTextureTiers[tier ?? "medium"], colorCodec,
  cacheDirectory = "generated/city-gpu-texture-cache", workers, measure = false, cli }) {
  if (!maps) throw Error("Choose a high, medium, low or very-low GPU texture tier.");
  colorCodec ??= maps.colorCodec ?? "etc1s";
  if (!["etc1s", "uastc"].includes(colorCodec)) throw Error("colorCodec must be etc1s or uastc.");
  cli = await requireGpuMaterialsCli(cli);
  maps = { dropFlatNormals: true, ...maps };
  source = await realpath(resolve(source));
  const input = dirname(source), output = await realDestination(dirname(resolve(destination))), cache = resolve(cacheDirectory);
  destination = resolve(output, basename(destination));
  if (!relative(input, output)) throw Error("Stage into a separate directory; the source pack must remain unchanged.");
  const started = performance.now(), { json, tail, compactProvenance } = readCityEntry(await readFile(source));
  const scene = json.scenes?.[json.scene ?? 0]?.extras;
  if (tail.length || !scene?.worldSpec || json.buffers?.some(buffer => !buffer.uri && !buffer.extensions?.[MESHOPT]?.fallback))
    throw Error("Expected a published city with external buffers.");
  if (scene.worldSpecTextureLod || scene.worldSpecBlockProxy) throw Error("Use the city pack before optional streaming or block proxies.");
  if (json.extensionsUsed?.includes(BASIS)) throw Error("The city already uses KTX2 textures.");
  const physical = view => view.extensions?.[MESHOPT] ?? view;
  const accessors = new Set((json.accessors ?? []).flatMap(a => [a.bufferView, a.sparse?.indices?.bufferView, a.sparse?.values?.bufferView]));
  const extraReferences = new Set([
    ...(json.materials ?? []).flatMap(material => materialResources(material).views),
    ...(json.scenes ?? []).flatMap(item => bakedLightingBufferViews(item.extras)),
  ]);
  const extraViews = new Set([...extraReferences].map(view => view.bufferView));
  const imageViews = new Map();
  for (const [index, image] of (json.images ?? []).entries()) {
    const view = json.bufferViews?.[image.bufferView];
    if (image.uri || !view || view.extensions || accessors.has(image.bufferView) || imageViews.has(image.bufferView)
        || !["image/png", "image/jpeg", "image/webp"].includes(image.mimeType))
      throw Error("Expected exclusive embedded PNG, JPEG or WebP city images.");
    imageViews.set(image.bufferView, index);
  }
  let sourceBytes = (await stat(source)).size;
  for (const uri of cityCompanionUris(json)) sourceBytes += (await stat(localPath(input, uri))).size;
  assertDeclaredGeometryLods(json);

  // Planned material edits decide which images are encoded, measured or dropped.
  const original = gpuTextureRoles(json);
  // Evaluate source references before remapping any indices. Other roles and
  // opaque extension references can require their own mutable texture binding.
  // A mobile pack may select its sole source through EXT_texture_webp.
  // Normalize that codec declaration for admission, leaving unknown fields
  // and aliases visible to the conservative reference scan.
  const sourceTextures = (json.textures ?? []).map(texture => {
    const { extensions, ...fields } = texture, webp = extensions?.[WEBP];
    if (fields.source === undefined && webp && Object.keys(extensions).length === 1
      && Object.keys(webp).length === 1 && Number.isInteger(webp.source)) return { ...fields, source: webp.source };
    return texture;
  });
  // A finish can change its map's sampling in the renderer (e.g. grain
  // anisotropy or a brushed duct). Admit plain materials and ordinary baked
  // receivers; custom material behaviors keep their own mutable texture.
  const plainSlots = material => !material.extensions && Object.keys(material.extras ?? {}).every(key => key === "worldSpecLightmap")
    ? ["baseColorTexture"] : [];
  const colorOnly = new Set([...exclusiveTextureLods({ ...json, textures: sourceTextures }, plainSlots)]
    .filter(([image, { textures }]) => !json.images[image].extras
      && textures.every(id => !json.textures[id].extras && !json.textures[id].name))
    .map(([image]) => image));
  const remaining = new Map([...original].map(([image, roles]) => [image, new Set(roles)]));
  const carriers = creaseCarrierImages(json);
  const bakedDensity = maps.textureCeiling && bakedTexelDensities(json);
  if (maps.constantSurface) for (const [image, roles] of remaining) {
    roles.delete("mr");
    roles.delete("normal");
    if (!carriers.has(image)) roles.delete("occlusion");
  }
  const buffers = new Map(), sourceBuffers = json.buffers.map(buffer => ({ ...buffer })), sourceViews = json.bufferViews;
  const bufferBytes = index => {
    if (!buffers.has(index)) {
      if (buffers.size >= 8) buffers.delete(buffers.keys().next().value);
      buffers.set(index, readFile(localPath(input, sourceBuffers[index].uri)).then(bytes => {
        if (bytes.length !== sourceBuffers[index].byteLength) throw Error("Invalid city buffer size.");
        return bytes;
      }));
    }
    return buffers.get(index);
  };
  const viewBytes = async view => {
    const place = physical(view), data = await bufferBytes(place.buffer), start = place.byteOffset ?? 0;
    if (start + place.byteLength > data.length) throw Error("Invalid city buffer view.");
    return data.subarray(start, start + place.byteLength);
  };
  // Geometry is read only to learn which texels of each atlas page it samples.
  const coverage = chartCoverage(json, async index => {
    const view = sourceViews[index], packed = view.extensions?.[MESHOPT], bytes = await viewBytes(view);
    if (!packed) return bytes;
    await MeshoptDecoder.ready;
    const decoded = new Uint8Array(packed.count * packed.byteStride);
    MeshoptDecoder.decodeGltfBuffer(decoded, packed.count, packed.byteStride, bytes, packed.mode, packed.filter);
    return decoded;
  }, imageOf);

  const native = await nativeTextureCodec(cli, workers), { profiles } = native;
  await mkdir(cache, { recursive: true });
  const coreStreamed = maps.streaming && maps.streamCore
    ? await admitCoreTextureLods(json, index => viewBytes(json.bufferViews[json.images[index].bufferView])) : undefined;
  const records = new Array(json.images?.length ?? 0), encoding = new Map();
  let encodeMs = 0, encoded = 0, reused = 0;
  // Encoded bytes stay in the cache until the buffers are written; only their
  // size is kept, so a Medium city does not hold gigabytes in memory.
  const encodeCached = async (rgba, width, height, name) => {
    const key = native.key(rgba, width, height, name);
    const path = resolve(cache, key + ".ktx2");
    const verify = async ktx => {
      const info = await native.ktx2.header(ktx);
      if (info.width !== width || info.height !== height || info.levels < 2) throw Error(`Invalid encoded KTX2 texture ${key}.`);
      return ktx;
    };
    if (!encoding.has(key)) encoding.set(key, (async () => {
      const result = await nativeTextureArtifact(path, key, async () => verify(await native.encode(rgba, width, height, name)));
      if (result.reused) {
        await verify(result.bytes);
        reused++;
      } else encoded++;
      return result.bytes.length;
    })());
    return { key, path, bytes: await encoding.get(key) };
  };
  // Distant companions follow the publisher's existing material policy, read
  // from the materials as this tier will publish them.
  const streamed = new Map();
  if (maps.streaming) {
    const planned = structuredClone(json);
    planned.textures = (planned.textures ?? []).map(texture => ({ sampler: texture.sampler, source: imageOf(texture) }));
    if (maps.constantSurface) for (const material of planned.materials ?? [])
      for (const [role, owner, key] of slots(material)) if (reducesSlot(role, material)) delete owner[key];
    for (const [image, value] of maps.streaming === "all" ? streamableImages(planned) : exclusiveTextureLods(planned)) streamed.set(image, value);
  }
  const encodeStarted = performance.now();
  try {
    await limited([...(json.images ?? []).keys()], native.size + 2, async index => {
      const image = json.images[index], before = original.get(index) ?? new Set(), roles = remaining.get(index) ?? new Set();
      const bytes = await viewBytes(json.bufferViews[image.bufferView]);
      const record = records[index] = { image: index, roles: [...before].sort().join("+") || "unreferenced", sourceBytes: bytes.length };
      const constants = maps.constantSurface && before.has("mr");
      if (before.size && !roles.size && !constants) {
        const meta = await sharp(bytes).metadata();
        Object.assign(record, { sourceWidth: meta.width, sourceHeight: meta.height, dropped: "tier" });
        return;
      }
      const decoded = await decode(bytes);
      Object.assign(record, { sourceWidth: decoded.width, sourceHeight: decoded.height });
      const scale = scaleFor(roles, maps);
      const width = maps.preserveDimensions ? decoded.width : block(Math.round(decoded.width * scale));
      const height = maps.preserveDimensions ? decoded.height : block(Math.round(decoded.height * scale));
      const ceiling = maps.textureCeiling;
      const reduction = ceiling ? Math.max(1, (bakedDensity.get(index) ?? 1) / ceiling.sourceDensityFraction,
        Math.max(width, height) / (ceiling.maxEdge ?? Infinity)) : 1;
      // Only encode ahead of page publication when an exact block-aligned mip can represent the cap.
      const fitsCeiling = reduction === 1 || Number.isInteger(Math.log2(reduction))
        && width / reduction % 4 === 0 && height / reduction % 4 === 0;
      const fitsEncoder = fitsCeiling && width * height <= MAX_ENCODER_TEXELS &&
        (!maps.preserveDimensions || width % 4 === 0 && height % 4 === 0);
      const canDropNormal = roles.size === 1 && roles.has("normal");
      // An image past the stated edge stays portable for the publisher's spatial subdivision.
      const preservedInput = before.has("live") || carriers.has(index)
        || maps.keepEdgeAbove !== undefined && Math.max(decoded.width, decoded.height) > maps.keepEdgeAbove;
      const surfaceRoles = [...before].filter(role => role !== "live");
      const atlas = surfaceRoles.length > 0 && surfaceRoles.every(role => atlasFillRoles.includes(role));
      const users = atlas ? coverage.users(index) : [];
      const needsCoverage = fitsEncoder && !preservedInput || constants || canDropNormal && maps.weakNormalRms;
      const charted = atlas && needsCoverage && maps.fillAtlas !== false ? await coverage.mask(users, decoded.width, decoded.height) : null;
      if (constants) {
        // A page is shared by materials of different surfaces (wall paint, bare metal):
        // each takes the mean of the texels its own triangles sample.
        record.constants = surfaceConstants(decoded.rgba, charted);
        record.materialConstants = new Map();
        for (const [material, info] of maps.materialConstants === false ? [] : users) {
          if (info !== json.materials[material].pbrMetallicRoughness?.metallicRoughnessTexture) continue;
          const own = await coverage.mask([[material, info]], decoded.width, decoded.height);
          if (own?.includes(1)) record.materialConstants.set(material, surfaceConstants(decoded.rgba, own));
        }
      }
      if (before.size && !roles.size) { record.dropped = "tier"; return; }
      if (canDropNormal) {
        if (maps.dropFlatNormals && flatNormals(decoded.rgba)) { record.dropped = "flat"; return; }
        if (maps.weakNormalRms && normalStrength(decoded.rgba, charted) <= maps.weakNormalRms) { record.dropped = "weak"; return; }
      }
      if (!fitsEncoder || preservedInput) {
        // Retain the source bytes of authored numeric inputs.
        Object.assign(record, { width: decoded.width, height: decoded.height, alpha: hasAlpha(decoded.rgba), kept: true, bytes: bytes.length,
          key: "kept:" + index });
        const admission = preservedInput ? undefined : coreStreamed?.get(index);
        if (admission && streamed.has(index) && ["image/png", "image/jpeg"].includes(image.mimeType) && Math.min(decoded.width, decoded.height) >= 64) {
          const metadata = await sharp(bytes).metadata();
          // The ordinary companion ignores ICC. Reuse prepared rows when decoding did too.
          const artifact = await cachedCoreTextureLod(bytes, metadata, admission, cache, native,
            metadata.hasProfile ? undefined : decoded.rgba);
          record.far = { width: artifact.width, height: artifact.height, bytes: artifact.byteLength,
            path: artifact.imagePath, key: "core:" + artifact.key, core: true, reused: artifact.reused };
        }
        return;
      }
      // Unused atlas area takes the colour of the charts around it before any
      // filter (the resize, the distant companion, the mip chain) can mix it in.
      if (charted) { decoded.rgba = await fillDeliveryAtlas(decoded.rgba, decoded.width, decoded.height, charted, cli); record.filled = true; }
      const rgba = await resize(decoded, width, height), alpha = hasAlpha(rgba);
      const role = gpuTextureProfileName(roles, alpha, colorCodec), name = maps.profiles?.[role] ?? role, profile = profiles[name];
      if (!Object.hasOwn(profiles, name)) throw Error("Unknown GPU texture profile: " + name);
      Object.assign(record, { width, height, alpha, profile: name, codec: profile.codec, ...await encodeCached(rgba, width, height, name) });
      // The distant companion is a quarter of each edge, in the same codec.
      if (streamed.has(index) && width * height >= MIN_STREAMED_TEXELS && Math.min(width, height) >= 64) {
        const farWidth = block(Math.round(width / 4)), farHeight = block(Math.round(height / 4));
        // Local Lanczos keeps the authored cutoff and avoids a pixel round trip on the coverage path.
        const far = !(alpha && profile.role === "pigment") ? await native.filter(rgba, width, height, farWidth, farHeight, name)
          : await resize({ rgba, width, height }, farWidth, farHeight);
        record.far = { width: farWidth, height: farHeight, alpha: hasAlpha(far), ...await encodeCached(far, farWidth, farHeight, name) };
      }
      const path = record.path;
      if (measure) {
        const shown = await native.ktx2.decode(await readFile(path)), role = [...roles][0];
        record.psnr = psnr(rgba, shown.rgba, measuredChannels[roles.size === 1 ? role : ""] ?? [0, 1, 2]);
        if (alpha) record.alphaPsnr = psnr(rgba, shown.rgba, [3]);
      }
    });
    encodeMs = performance.now() - encodeStarted;
  } finally { await native.close(); }

  // Material edits follow the measured content.
  const constants = new Map(records.filter(record => record.constants).map(record => [record.image, record.constants]));
  const flat = new Set(records.filter(record => record.dropped === "flat" || record.dropped === "weak").map(record => record.image));
  let droppedMapBindings = 0;
  for (const [index, material] of (json.materials ?? []).entries()) {
    for (const [role, owner, key] of slots(material)) {
      const image = imageOf(json.textures[owner[key].index]);
      if (maps.constantSurface && role === "mr") {
        const value = records[image].materialConstants.get(index) ?? constants.get(image);
        owner.roughnessFactor = +((owner.roughnessFactor ?? 1) * value.roughness).toFixed(4);
        owner.metallicFactor = +((owner.metallicFactor ?? 1) * value.metalness).toFixed(4);
        delete owner[key];
        droppedMapBindings++;
      } else if (maps.constantSurface && reducesSlot(role, material) || role === "normal" && flat.has(image)) {
        delete owner[key];
        droppedMapBindings++;
      }
    }
  }
  const roles = gpuTextureRoles(json);
  const liveImages = new Set(records.filter(record => !record.dropped).map(record => record.image));
  for (const image of roles.keys()) if (!liveImages.has(image)) throw Error(`City image ${image} was dropped while still referenced.`);
  const textureIds = new Map(), imageIds = new Map(), textureCount = json.textures?.length ?? 0;
  json.textures = (json.textures ?? []).filter((texture, index) => liveImages.has(imageOf(texture)) && textureIds.set(index, textureIds.size));
  const bindings = new Map();
  for (const [index] of (json.images ?? []).entries()) if (liveImages.has(index)) imageIds.set(index, imageIds.size);
  for (const texture of json.textures) {
    const source = imageOf(texture), image = imageIds.get(source);
    if (records[source].kept) {
      if (texture.extensions?.[WEBP]) texture.extensions[WEBP].source = image; else texture.source = image;
      continue;
    }
    delete texture.source;
    if (texture.extensions) delete texture.extensions[WEBP];
    texture.extensions = { ...texture.extensions, [BASIS]: { source: image } };
    bindings.set(image, (bindings.get(image) ?? 0) + 1);
  }
  const texture = index => {
    if (!textureIds.has(index)) throw Error(`Invalid retained city texture ${index}.`);
    return textureIds.get(index);
  };
  for (const material of json.materials ?? []) {
    if (JSON.stringify(material.extensions ?? {}).includes('"index"') && textureIds.size !== textureCount)
      throw Error("Material extension textures cannot be renumbered.");
    for (const [, owner, key] of slots(material)) owner[key].index = texture(owner[key].index);
    for (const argument of materialResources(material).textures) argument.texture = texture(argument.texture);
    const surface = material.extras?.worldSpecSurface;
    if (surface?.detailTexture !== undefined) surface.detailTexture = texture(surface.detailTexture);
  }
  for (const item of json.scenes ?? []) {
    const grain = item.extras?.worldSpecConcreteDetail;
    if (grain?.texture !== undefined) grain.texture = texture(grain.texture);
  }

  // Take the images out of the geometry buffers. Buffers keep their indices.
  const rawBuffers = new Set((json.scenes ?? []).flatMap(item => Object.values(item.extras ?? {})).map(record => record?.buffer).filter(Number.isInteger));
  const touched = new Map(), folder = basename(destination, ".glb") + "-data", produced = new Set();
  for (const [index, view] of json.bufferViews.entries()) {
    const buffer = physical(view).buffer;
    if (!touched.has(buffer)) touched.set(buffer, { views: [], images: false });
    if (imageViews.has(index)) touched.get(buffer).images = true;
    if (!imageViews.has(index) || extraViews.has(index)) touched.get(buffer).views.push(index);
  }
  for (const [buffer, { views, images }] of touched) {
    if (!images) continue;
    if (rawBuffers.has(buffer)) throw Error("A raw city record shares a buffer with images.");
    const data = await bufferBytes(buffer), parts = [];
    let end = 0;
    for (const index of views.sort((a, b) => (physical(json.bufferViews[a]).byteOffset ?? 0) - (physical(json.bufferViews[b]).byteOffset ?? 0))) {
      const place = physical(json.bufferViews[index]), start = place.byteOffset ?? 0, padded = Math.ceil(place.byteLength / 4) * 4;
      parts.push(data.subarray(start, start + place.byteLength), Buffer.alloc(padded - place.byteLength));
      place.byteOffset = end;
      end += padded;
    }
    // A buffer that held only images keeps its index with a stub nothing reads.
    const bytes = end ? Buffer.concat(parts, end) : Buffer.alloc(4), uri = folder + "/gpu-" + digest(bytes) + ".bin";
    await writeImmutable(localPath(output, uri), bytes);
    produced.add(uri);
    json.buffers[buffer] = { ...json.buffers[buffer], uri, byteLength: bytes.length };
  }
  // Buffer views are referenced by accessors and WorldSpec scene records.
  const viewIds = new Map(), sourceImages = json.images ?? [];
  json.bufferViews = json.bufferViews.filter((_, index) => (!imageViews.has(index) || extraViews.has(index)) && viewIds.set(index, viewIds.size));
  const remapView = index => {
    if (!viewIds.has(index)) throw Error(`Invalid retained city buffer view ${index}.`);
    return viewIds.get(index);
  };
  const renumber = value => {
    if (!value || typeof value !== "object" || extraReferences.has(value)) return;
    for (const [key, child] of Object.entries(value)) {
      if (key === "bufferView" && Number.isInteger(child)) value[key] = remapView(child);
      else if (key !== "wgslImageViews") renumber(child);
    }
  };
  for (const key of Object.keys(json)) if (key !== "bufferViews" && key !== "images") renumber(json[key]);
  for (const reference of extraReferences) {
    if (reference.bufferView !== undefined) reference.bufferView = remapView(reference.bufferView);
  }

  // Textures get buffers of their own. What a first frame needs (every unpaired
  // texture and the distant companions) is separate from the near textures a
  // viewer fetches as the camera approaches. Identical textures share a view.
  const group = limit => ({ limit, parts: [], end: 0, bytes: 0, payloads: new Map(), colorViews: new Map() });
  const groups = { eager: group(8 << 20), near: group(4 << 20) };
  const flush = async group => {
    if (!group.end) return;
    const bytes = Buffer.concat(group.parts, group.end), uri = folder + "/gpu-" + digest(bytes) + ".bin";
    await writeImmutable(localPath(output, uri), bytes);
    produced.add(uri);
    json.buffers.push({ uri, byteLength: bytes.length });
    group.parts = []; group.end = 0;
  };
  const sharedViews = new Map();
  let identicalPayloadBytesSaved = 0, equivalentColorViews = 0;
  const place = async (texture, group, shareColor = false) => {
    const requestKey = shareColor ? "baseColor:" + texture.key : texture.key;
    if (sharedViews.has(requestKey)) return sharedViews.get(requestKey);
    const sourceView = sourceImages[texture.image]?.bufferView;
    if (texture.kept && extraViews.has(sourceView)) return remapView(sourceView);
    const bytes = texture.kept ? await viewBytes(sourceViews[sourceView]) : await readFile(texture.path);
    const padded = Math.ceil(bytes.length / 4) * 4;
    // Different source texels can quantize to the same complete KTX2 mip chain.
    // Reuse its byte range within this streaming group. Three also uses the
    // view index to cache textures, so preserve distinct views for other roles.
    const payload = createHash("sha256").update(bytes).digest("hex");
    let range = group.payloads.get(payload);
    if (range) {
      identicalPayloadBytesSaved += padded;
    } else {
      if (group.end && group.end + padded > group.limit) await flush(group);
      range = { buffer: json.buffers.length, byteOffset: group.end, byteLength: bytes.length };
      group.payloads.set(payload, range);
      group.parts.push(bytes, Buffer.alloc(padded - bytes.length));
      group.end += padded; group.bytes += bytes.length;
    }
    let view = shareColor ? group.colorViews.get(payload) : undefined;
    if (view === undefined) {
      view = json.bufferViews.push({ ...range }) - 1;
      if (shareColor) group.colorViews.set(payload, view);
    } else equivalentColorViews++;
    sharedViews.set(requestKey, view);
    return view;
  };
  // A group is one open buffer at a time, so each is written before the other starts.
  const live = records.filter(record => !record.dropped), images = new Array(live.length), pairs = [];
  const nearTextures = json.textures.length;
  let coreTexturePairs = 0;
  for (const [index, record] of live.entries()) if (!record.far) {
    const { name, mimeType } = sourceImages[record.image];
    const shareColor = !record.kept && record.roles === "color" && colorOnly.has(record.image);
    images[index] = { ...(name === undefined ? {} : { name }), mimeType: record.kept ? mimeType : "image/ktx2", bufferView: await place(record, groups.eager, shareColor) };
  }
  for (const record of live) if (record.far) {
    const core = record.far.core, source = imageIds.get(record.image);
    const image = images.push({ mimeType: core ? "image/png" : "image/ktx2", bufferView: await place(record.far, groups.eager) }) - 1;
    for (let near = 0; near < nearTextures; near++) {
      const definition = json.textures[near];
      if ((core ? definition.source : definition.extensions?.[BASIS]?.source) !== source) continue;
      const far = structuredClone(definition);
      if (core) { far.source = image; coreTexturePairs++; }
      else far.extensions = { [BASIS]: { source: image } };
      pairs.push({ near, far: json.textures.push(far) - 1 });
    }
  }
  await flush(groups.eager);
  for (const [index, record] of live.entries()) if (record.far) {
    const { name, mimeType } = sourceImages[record.image];
    images[index] = { ...(name === undefined ? {} : { name }), mimeType: record.kept ? mimeType : "image/ktx2", bufferView: await place(record, groups.near) };
  }
  await flush(groups.near);
  json.images = images;
  if (pairs.length) scene.worldSpecTextureLod = { version: 1, exclusive: true, pairs };
  const textureBytes = groups.eager.bytes + groups.near.bytes;
  const webp = json.textures.some(item => item.extensions?.[WEBP]);
  const basis = json.textures.some(item => item.extensions?.[BASIS]);
  for (const list of ["extensionsUsed", "extensionsRequired"])
    json[list] = [...new Set([...(json[list] ?? []).filter(name => webp || name !== WEBP), ...(basis ? [BASIS] : [])])];
  const result = entryBytes(json, tail, { compactProvenance });
  let deliveryBytes = result.length;
  for (const uri of cityCompanionUris(json)) {
    const path = localPath(output, uri);
    if (!produced.has(uri)) await copyImmutable(localPath(input, uri), path);
    deliveryBytes += (await stat(path)).size;
  }
  await mkdir(output, { recursive: true });
  const pending = destination + "." + randomUUID() + ".tmp";
  try {
    await writeFile(pending, result, { flag: "wx" });
    await rename(pending, destination);
  } finally { await rm(pending, { force: true }); }
  const removedFiles = await settlePublishedFiles(destination, json);

  // Resident sizes are computed from dimensions, formats and full mip chains.
  // BC7 and ASTC 4x4 are 16 bytes a block. three.js sends ETC1S to ETC2 on a
  // phone: 8 bytes a block when opaque, 16 with alpha.
  const resident = (texture, codec) => {
    const bytes = block => chainBytes(texture.width, texture.height, texture.kept || texture.core ? undefined : block);
    return { desktop: bytes(16), phone: bytes(codec === "etc1s" && !texture.alpha ? 8 : 16) };
  };
  const byRole = {};
  const total = { images: 0, sourceImageBytes: 0, textureBytes, rgba8Bytes: 0, desktopBytes: 0, phoneBytes: 0 };
  // Before a camera approaches anything: unpaired textures and distant companions.
  const firstFrame = { textures: 0, downloadBytes: groups.eager.bytes, desktopBytes: 0, phoneBytes: 0 };
  for (const record of records) {
    const row = byRole[record.roles] ??= { images: 0, dropped: 0, sourceBytes: 0, bytes: 0, sourceTexels: 0, texels: 0, rgba8Bytes: 0,
      desktopBytes: 0, phoneBytes: 0, codecs: {}, psnr: [], alphaPsnr: [] };
    row.images++; row.sourceBytes += record.sourceBytes; row.sourceTexels += record.sourceWidth * record.sourceHeight;
    row.rgba8Bytes += chainBytes(record.sourceWidth, record.sourceHeight);
    total.images++; total.sourceImageBytes += record.sourceBytes; total.rgba8Bytes += chainBytes(record.sourceWidth, record.sourceHeight);
    if (record.dropped) { row.dropped++; continue; }
    const { desktop, phone } = resident(record, record.codec), first = resident(record.far ?? record, record.codec);
    firstFrame.textures++; firstFrame.desktopBytes += first.desktop; firstFrame.phoneBytes += first.phone;
    row.bytes += record.bytes + (record.far?.bytes ?? 0);
    row.texels += record.width * record.height; row.desktopBytes += desktop; row.phoneBytes += phone;
    const profile = record.profile ?? "core";
    row.codecs[profile] = (row.codecs[profile] ?? 0) + 1;
    if (record.psnr !== undefined) row.psnr.push(record.psnr);
    if (record.alphaPsnr !== undefined) row.alphaPsnr.push(record.alphaPsnr);
    total.desktopBytes += desktop; total.phoneBytes += phone;
  }
  for (const row of Object.values(byRole)) for (const key of ["psnr", "alphaPsnr"]) {
    const values = row[key];
    row[key] = values.length ? { mean: +(values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2), min: +Math.min(...values).toFixed(2) } : undefined;
  }
  return { source, destination, tier: tier ?? null, maps, colorCodec, sourceBytes, deliveryBytes, ...total, byRole,
    firstFrame, texturePairs: pairs.length, streamedImages: live.filter(record => record.far).length,
    resizedImages: live.filter(record => record.roles !== "unreferenced"
      && (record.width < record.sourceWidth || record.height < record.sourceHeight)).length, droppedMapBindings,
    ...(maps.streamCore ? { coreTexturePairs, reusedCoreTextures: live.filter(record => record.far?.core && record.far.reused).length } : {}),
    encodedTextures: encoded, reusedTextures: reused, uniqueTextures: new Set(sharedViews.values()).size, identicalPayloadBytesSaved, equivalentColorViews,
    droppedFlatNormals: records.filter(record => record.dropped === "flat").length,
    droppedWeakNormals: records.filter(record => record.dropped === "weak").length, droppedImages: records.filter(record => record.dropped).length, removedFiles,
    workers: native.size, encodeMs, elapsedMs: performance.now() - started, encodingRecipe: native.recipe,
    filledPages: records.filter(record => record.filled).length,
    records: records.map(({ path, far, materialConstants, ...record }) => far ? { ...record, far: { width: far.width, height: far.height, bytes: far.bytes } } : record) };
}
