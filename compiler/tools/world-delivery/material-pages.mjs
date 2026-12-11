import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { read as readKtx, write as writeKtx } from "ktx-parse";
import sharp from "sharp";
import { cityCompanionUris, entryBytes, imageBytes, localPath, readCityEntry } from "./city-data-textures.mjs";
import { publishImportedTexturePages } from "./imported-texture-pages.mjs";
import { cachedCoreTextureLod } from "./city-texture-lod.mjs";
import { nativeTextureCodec } from "./native-texture-codec.mjs";
import { bakedTexelDensities } from "./chart-atlas.mjs";
import { creaseCarrierImages, materialResources, textureImage } from "../delivery/material-resources.mjs";
import { externalizeBufferViews } from "./external-views.mjs";
import { writeImmutable, renameForPublication } from "../delivery/immutable-file.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function mipTail(bytes, skip) {
  const file = readKtx(bytes);
  if (file.faceCount !== 1 || file.layerCount || file.pixelDepth || file.levels.length <= skip) return;
  file.levels = file.levels.slice(skip);
  file.levelCount = file.levels.length;
  file.pixelWidth = Math.max(1, Math.floor(file.pixelWidth / 2 ** skip));
  file.pixelHeight = Math.max(1, Math.floor(file.pixelHeight / 2 ** skip));
  if (file.pixelWidth % 4 || file.pixelHeight % 4) return;
  if (file.globalData) file.globalData.imageDescs = file.globalData.imageDescs.slice(skip);
  return Buffer.from(writeKtx(file, { keepWriter: true }));
}

function textureRoles(materials) {
  const roles = new Map();
  function add(info, role) {
    if (!Number.isInteger(info?.index)) return;
    const uses = roles.get(info.index) ?? new Set();
    uses.add(role);
    roles.set(info.index, uses);
  }
  for (const material of materials) {
    const pbr = material.pbrMetallicRoughness;
    add(pbr?.baseColorTexture, material.alphaMode === "MASK" ? "coverage" : "color");
    add(material.normalTexture, "normal");
    add(pbr?.metallicRoughnessTexture, "data");
    add(material.emissiveTexture, "color");
    add(material.occlusionTexture, "data");
  }
  return roles;
}

function textureVariant(json, texture, image) {
  const variant = structuredClone(texture);
  if (variant.extensions?.KHR_texture_basisu) variant.extensions.KHR_texture_basisu.source = image;
  else if (variant.extensions?.EXT_texture_webp) variant.extensions.EXT_texture_webp.source = image;
  else variant.source = image;
  return json.textures.push(variant) - 1;
}

// A room can have thousands of tiny starting mips. Share a small set of
// independently cacheable buffers while keeping each fine image addressable.
function bootstrapImages(json, store) {
  const existing = new Map();
  let parts = [], size = 0, buffer, bufferIndex;
  async function flush() {
    if (!size) return;
    buffer.uri = await store(Buffer.concat(parts, size), "bin");
    parts = [];
    size = 0;
  }
  return {
    async add(bytes, extension, targetIndex) {
      const target = json.images[targetIndex];
      const key = hash(bytes);
      if (existing.has(key)) {
        const id = existing.get(key);
        if (target) Object.assign(target, {bufferView: json.images[id].bufferView, mimeType: "image/" + extension});
        return id;
      }
      if (size + bytes.length > 512 * 1024) await flush();
      if (!size) {
        buffer = { byteLength: 0 };
        bufferIndex = (json.buffers ??= []).push(buffer) - 1;
      }
      const bufferView = (json.bufferViews ??= []).push({ buffer: bufferIndex,
        byteOffset: size, byteLength: bytes.length }) - 1;
      const padding = (4 - bytes.length % 4) % 4;
      parts.push(bytes, Buffer.alloc(padding));
      size += bytes.length + padding;
      buffer.byteLength = size;
      const record = Object.assign(target ?? {}, {bufferView, mimeType: "image/" + extension});
      const image = target ? targetIndex : json.images.push(record) - 1;
      existing.set(key, image);
      return image;
    },
    flush,
  };
}

// A shader or accessor can share the original image's buffer view. Keep its bytes intact.
function referencedViews(json) {
  const used = new Set();
  function visit(value) {
    if (!value || typeof value !== "object") return;
    if (Number.isInteger(value.bufferView)) used.add(value.bufferView);
    for (const child of Object.values(value)) visit(child);
  }
  for (const [key, value] of Object.entries(json)) if (key !== "images") visit(value);
  for (const material of json.materials ?? []) for (const view of materialResources(material).views)
    used.add(view.bufferView);
  const seen = new Set();
  for (const image of json.images ?? []) if (image.bufferView !== undefined) {
    if (seen.has(image.bufferView)) used.add(image.bufferView);
    seen.add(image.bufferView);
  }
  return used;
}

async function capImages({ json, tail, directory, placed, fractions, density, maxEdge, cache, native, store, moved, warnings, bootstrap, eager }) {
  const roles = new Map(), protectedImages = creaseCarrierImages(json);
  const protectedViews = referencedViews(json);
  function protectTexture(index) {
    const texture = json.textures?.[index];
    if (!texture) return;
    protectedImages.add(textureImage(texture));
    if (texture.source !== undefined) protectedImages.add(texture.source);
  }
  function extensionInputs(value) {
    if (!value || typeof value !== "object") return;
    if (Number.isInteger(value.index)) protectTexture(value.index);
    for (const child of Object.values(value)) extensionInputs(child);
  }
  for (const [id, texture] of (json.textures ?? []).entries()) {
    if (texture.extensions && texture.source !== undefined) protectTexture(id);
  }
  for (const material of json.materials ?? []) {
    for (const arg of materialResources(material).textures) protectTexture(arg.texture);
    if (material.extras?.worldSpecWaxFlipbook === true) {
      protectTexture(material.pbrMetallicRoughness?.baseColorTexture?.index);
      protectTexture(material.emissiveTexture?.index);
    }
    protectTexture(material.extras?.worldSpecSurface?.detailTexture);
    extensionInputs(material.extensions);
  }
  for (const scene of json.scenes ?? []) protectTexture(scene.extras?.worldSpecConcreteDetail?.texture);
  for (const [index, uses] of textureRoles(placed)) {
    const texture = json.textures[index], image = textureImage(texture);
    if (texture?.extensions && texture.source !== undefined) protectedImages.add(image);
    const all = roles.get(image) ?? new Set();
    for (const use of uses) all.add(use);
    roles.set(image, all);
  }
  let resized = 0;
  for (const [index, uses] of roles) {
    const existing = fractions.get(index) ?? 1;
    if (existing <= density && !maxEdge) continue;
    const image = json.images[index];
    if (!image || image.extensions || protectedImages.has(index) || uses.size !== 1 || uses.has("coverage")) {
      warnings.push(`Image ${index} retained its source density to preserve shared shader inputs or alpha coverage.`);
      continue;
    }
    const bytes = await imageBytes(json, tail, directory, image);
    let filtered, extension, fraction, edge;
    if (image.mimeType === "image/ktx2" || image.uri?.endsWith(".ktx2")) {
      const { pixelWidth, pixelHeight } = readKtx(bytes);
      const reduction = Math.max(existing / density, Math.max(pixelWidth, pixelHeight) / (maxEdge ?? Infinity));
      if (reduction <= 1) continue;
      const skip = Math.ceil(Math.log2(reduction));
      filtered = mipTail(bytes, skip);
      if (!filtered) { warnings.push(`Image ${index} has no independently deliverable mip at the requested density.`); continue; }
      extension = "ktx2";
      fraction = existing / 2 ** skip;
      edge = Math.max(pixelWidth, pixelHeight) / 2 ** skip;
    } else {
      const meta = await sharp(bytes).metadata(), [role] = uses;
      const reduction = Math.max(existing / density, Math.max(meta.width, meta.height) / (maxEdge ?? Infinity));
      if (reduction <= 1) continue;
      fraction = existing / reduction;
      edge = Math.floor(Math.max(meta.width, meta.height) / reduction);
      if (meta.depth !== "uchar" || !["png", "jpeg", "webp"].includes(meta.format)) {
        warnings.push(`Image ${index} retains its source format at full density.`); continue;
      }
      if (meta.width === 1 && meta.height === 1) continue;
      if (role === "normal" && !native?.canFilter(meta.width, meta.height)
        && Math.max(1, Math.floor(meta.width / reduction)) * Math.max(1, Math.floor(meta.height / reduction)) > 16_777_216) {
        warnings.push(`Image ${index} retained its source normal map: the untiled target exceeds the 64 MiB normal-filter working buffer.`);
        continue;
      }
      const lod = await cachedCoreTextureLod(bytes, meta, { space: role === "color" ? "srgb" : "linear",
        profile: role, reduction, normalizeNormals: role === "normal", sourceSha256: hash(bytes) }, cache, native);
      extension = meta.format === "webp" ? "webp" : "png";
      filtered = extension === "webp" ? await sharp(lod.imagePath).webp({lossless: true, exact: true}).toBuffer()
        : await readFile(lod.imagePath);
    }
    const sourceView = image.bufferView;
    if (bootstrap && edge < 128) {
      delete image.uri;
      await bootstrap.add(filtered, extension, index);
      if (sourceView !== undefined && !protectedViews.has(sourceView)) moved.set(sourceView, {bufferView: image.bufferView});
      eager.add(index);
    } else {
      const uri = await store(filtered, extension);
      if (sourceView !== undefined && !protectedViews.has(sourceView)) moved.set(sourceView, uri);
      delete image.bufferView;
      Object.assign(image, { uri, mimeType: "image/" + extension });
    }
    fractions.set(index, fraction);
    resized++;
  }
  return resized;
}

/** Publish into an unpublished staging directory. Core glTF binds the tier's finest rendition. */
export async function publishMaterialPages(path, cache, cli, { sourceDensityFraction = 1, preset, projectDensityOverride, maxEdge } = {}) {
  if (!(sourceDensityFraction > 0 && sourceDensityFraction <= 1)) throw Error("Invalid material delivery density fraction.");
  const original = await readFile(path);
  const { json, tail, compactProvenance } = readCityEntry(original);
  const beforeFiles = cityCompanionUris(json);
  const scene = json.scenes[json.scene ?? 0], directory = dirname(path);
  const legacy = scene.extras?.worldSpecTextureLod;
  if (legacy?.spatial) {
    if ((preset !== undefined || maxEdge !== undefined || projectDensityOverride !== undefined || sourceDensityFraction !== 1)
      && (legacy.preset !== preset || (legacy.sourceDensityFraction ?? 1) !== sourceDensityFraction
        || legacy.maxEdge !== maxEdge || Boolean(legacy.projectDensityOverride) !== Boolean(projectDensityOverride)))
      throw Error("Publish a different fidelity ceiling from the original source.");
    return { existing: true, additionalBytes: 0 };
  }
  const pairs = new Map((legacy?.pairs ?? []).map(pair => [pair.near, pair]));
  const files = new Map(), artifacts = new Map(), moved = new Map();
  async function store(bytes, extension) {
    const uri = "material-pages/" + hash(bytes) + "." + extension;
    if (!files.has(uri)) {
      await writeImmutable(join(directory, uri), bytes);
      files.set(uri, bytes.length);
    }
    return uri;
  }
  let native;
  try {
    const originalMaterialCount = json.materials?.length ?? 0;
    const imported = await publishImportedTexturePages(json, tail, directory, store);
    const active = new Set();
    for (const mesh of json.meshes ?? []) for (const primitive of mesh.primitives) {
      active.add(primitive.material);
      for (const mapping of primitive.extensions?.KHR_materials_variants?.mappings ?? []) active.add(mapping.material);
    }
    const materials = json.materials ?? [];
    // A detached material LOD is live even when no core primitive binds it.
    for (const id of active) for (const lower of materials[id]?.extensions?.MSFT_lod?.ids ?? []) active.add(lower);
    const placed = imported.primitives ? materials.filter((_, index) => active.has(index)) : materials;
    // Tiled source materials remain addressable for authoring metadata. Their oversized originals
    // can leave the initial GLB while an ordinary loader still sees the exact source bytes.
    if (imported.primitives) {
      for (const index of textureRoles(materials.slice(0, originalMaterialCount)).keys()) {
        const texture = json.textures[index];
        const image = json.images[texture.source ?? texture.extensions?.KHR_texture_basisu?.source ?? texture.extensions?.EXT_texture_webp?.source];
        if (image?.bufferView === undefined) continue;
        const bytes = await imageBytes(json, tail, directory, image);
        const extension = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/ktx2": "ktx2" }[image.mimeType];
        if (!extension) continue;
        const uri = await store(bytes, extension);
        moved.set(image.bufferView, uri);
        delete image.bufferView;
        image.uri = uri;
      }
    }
    const warnings = [];
    const fractions = bakedTexelDensities(json);
    const roles = textureRoles(placed);
    const bootstrap = roles.size >= 32 && bootstrapImages(json, store);
    const eager = new Set();
    let resizedImages = 0;
    if (sourceDensityFraction < 1 || maxEdge) {
      if (cli) native = await nativeTextureCodec(cli, 1);
      resizedImages = await capImages({ json, tail, directory, placed, fractions, density: sourceDensityFraction, maxEdge,
        cache, native, store, moved, warnings, bootstrap, eager });
    }
    for (const [near, uses] of roles) {
      const texture = json.textures[near], basis = texture?.extensions?.KHR_texture_basisu;
      if (uses.size !== 1 || uses.has("coverage") || !texture) continue;
      const webp = texture.extensions?.EXT_texture_webp;
      if (texture.extensions && (!(basis || webp) || Object.keys(texture.extensions).length !== 1 || texture.source !== undefined)) continue;
      const imageIndex = basis?.source ?? webp?.source ?? texture.source, image = json.images[imageIndex];
      if (!image || image.extensions || eager.has(imageIndex)) continue;
      const [role] = uses, key = [imageIndex, role, basis ? "ktx2" : webp ? "webp" : "png"].join("/");
      let artifact = artifacts.get(key);
      if (!artifact) {
        const bytes = await imageBytes(json, tail, directory, image);
        const meta = basis ? readKtx(bytes) : await sharp(bytes).metadata();
        const width = basis ? meta.pixelWidth : meta.width, height = basis ? meta.pixelHeight : meta.height;
        if (Math.max(width, height) < 128) continue;
        // Each promoted mip becomes the base level of a standalone KHR_texture_basisu image.
        if (basis && (meta.levels.length < 3 || [1, 2].some(skip =>
          [width, height].some(value => Math.max(1, Math.floor(value / 2 ** skip)) % 4 !== 0)))) continue;
        if (!basis && !["jpeg", "png", "webp"].includes(meta.format)) continue;
        if (!basis && cli && !native) native = await nativeTextureCodec(cli, 1);
        // For retained unsupported draws, bound the fallback normal filter's half-size RGBA buffer.
        if (!basis && role === "normal" && !native?.canFilter(width, height) && width * height > 16_777_216) continue;
        const digest = hash(bytes);
        const levels = [];
        for (const skip of [1, 2, 3]) {
          let filtered;
          if (basis) {
            if ([width, height].some(value => Math.max(1, Math.floor(value / 2 ** skip)) % 4 !== 0)) break;
            filtered = mipTail(bytes, skip);
            if (!filtered) break;
          } else {
            const lod = await cachedCoreTextureLod(bytes, meta, {
              space: role === "color" ? "srgb" : "linear", profile: role, normalizeNormals: role === "normal",
              reduction: 2 ** skip, sourceSha256: digest,
            }, cache, native);
            filtered = webp ? await sharp(lod.imagePath).webp({ lossless: true, exact: true }).toBuffer() : await readFile(lod.imagePath);
          }
          const extension = basis ? "ktx2" : webp ? "webp" : "png";
          if (skip === 3 && bootstrap) levels.push(await bootstrap.add(filtered, extension));
          else {
            const uri = await store(filtered, extension);
            levels.push(json.images.push({ uri, mimeType: "image/" + extension }) - 1);
          }
        }
        if (levels.length < 2) continue;
        if (image.bufferView !== undefined || image.uri?.startsWith("data:")) {
          const uri = await store(bytes, basis ? "ktx2" : meta.format);
          if (image.bufferView !== undefined) moved.set(image.bufferView, uri);
          delete image.bufferView;
          image.uri = uri;
        }
        artifact = { levels, width, height };
        artifacts.set(key, artifact);
      }
      const [middle, far, base] = artifact.levels.map(image => textureVariant(json, texture, image));
      const fraction = fractions.get(imageIndex) ?? 1;
      pairs.set(near, { near, middle, far, width: artifact.width, height: artifact.height,
        ...(fraction !== sourceDensityFraction && { sourceDensityFraction: fraction }),
        ...(base !== undefined && { base, baseWidth: Math.max(1, Math.floor(artifact.width / 8)),
          baseHeight: Math.max(1, Math.floor(artifact.height / 8)), farWidth: Math.max(1, Math.floor(artifact.width / 4)),
          farHeight: Math.max(1, Math.floor(artifact.height / 4)) }),
        middleWidth: Math.max(1, Math.floor(artifact.width / 2)), middleHeight: Math.max(1, Math.floor(artifact.height / 2)) });
    }
    if (bootstrap) await bootstrap.flush();
    if (!pairs.size && !imported.primitives && !resizedImages && !preset) return { pairs: 0, additionalBytes: 0, imported };
    (scene.extras ??= {}).worldSpecTextureLod = { ...legacy, version: 1, spatial: true, exclusive: true,
      sourceDensityFraction, ...(preset && { preset }), ...(maxEdge !== undefined && { maxEdge }),
      ...(projectDensityOverride && { projectDensityOverride: true }), pairs: [...pairs.values()] };
    const compact = await externalizeBufferViews(json, tail, directory, moved, store, files);
    const output = entryBytes(json, compact, { compactProvenance });
    const afterFiles = cityCompanionUris(json);
    let companionBytes = 0;
    for (const [uri, size] of files) if (afterFiles.has(uri) && !beforeFiles.has(uri)) companionBytes += size;
    for (const uri of beforeFiles) if (!afterFiles.has(uri)) companionBytes -= (await stat(localPath(directory, uri))).size;
    const tmp = path + "." + randomUUID() + ".tmp";
    try {
      await writeFile(tmp, output, { flag: "wx" });
      await renameForPublication(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
    return { pairs: pairs.size, imported, warnings, sourceDensityFraction, resizedImages,
      initialEntryBytes: output.length, additionalBytes: output.length - original.length + companionBytes };
  } finally {
    await native?.close();
  }
}
