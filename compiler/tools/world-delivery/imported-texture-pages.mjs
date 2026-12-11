import sharp from "sharp";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { imageBytes, readCityEntry } from "./city-data-textures.mjs";
import { border, openPageImage } from "./imported-page-image.mjs";
import { partitionImportedPrimitive, UnsupportedTexturePaging, writePageGeometry } from "./imported-page-geometry.mjs";

export const spatialThreshold = 4096;
const pngHeader = Buffer.from([137,80,78,71,13,10,26,10]);

async function imageMetadata(bytes, threshold) {
  if (bytes.length >= 28 && bytes.readUInt32BE(0) === 0xab4b5458)
    return { width: bytes.readUInt32LE(20), height: bytes.readUInt32LE(24), format: "ktx2" };
  if (bytes.length >= 24 && bytes.subarray(0,8).equals(pngHeader)
    && Math.max(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) <= threshold)
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), format: "png" };
  return sharp(bytes, { ignoreIcc: true }).metadata();
}

// Leave oversized images independently addressable before the mobile atlas and codec see them.
export async function needsSpatialExtraction(path) {
  const { json, tail } = readCityEntry(await readFile(path));
  for (const image of json.images ?? []) {
    const meta = await imageMetadata(await imageBytes(json, tail, dirname(path), image), Infinity);
    if (Math.max(meta.width, meta.height) > spatialThreshold) return true;
  }
  return false;
}

function slots(material) {
  return [
    material.pbrMetallicRoughness?.baseColorTexture,
    material.pbrMetallicRoughness?.metallicRoughnessTexture,
    material.normalTexture, material.occlusionTexture, material.emissiveTexture,
  ];
}

function addressing(info) {
  const { texCoord = info.texCoord ?? 0, offset = [0,0], rotation = 0, scale = [1,1] } = info.extensions?.KHR_texture_transform ?? {};
  return { texCoord, transform: { offset, rotation, scale } };
}

function containsIndexedBinding(value) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) =>
    /triangle|primitive|indices|faceRange|indexRange|indexStart|vertexStart|staticBatch/i.test(key)
    || containsIndexedBinding(child));
}

function containsTextureBinding(value) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) => /texture/i.test(key) || containsTextureBinding(child));
}

function pageGrid(json, material, primitive, selected, edge) {
  const first = selected[0];
  const width = Math.max(...selected.map(s => s.meta.width)), height = Math.max(...selected.map(s => s.meta.height));
  const wraps = s => {
    const sampler = json.samplers?.[json.textures[s.id].sampler];
    return [sampler?.wrapS ?? 10497, sampler?.wrapT ?? 10497];
  };
  const [wrapS, wrapT] = wraps(first);
  if (material.extras?.worldSpecWaxFlipbook === true || containsTextureBinding(material.extensions) || containsTextureBinding(material.extras))
    throw new UnsupportedTexturePaging("additional material texture bindings require the original layout");
  if (material.alphaMode === "MASK") throw new UnsupportedTexturePaging("the source mip chain preserves cutout coverage");
  if ((wrapS === 33648 || wrapT === 33648) && selected.some(s => s.info === material.normalTexture)
      && primitive.attributes.TANGENT === undefined)
    throw new UnsupportedTexturePaging("mirrored normal mapping needs the original derivative tangent frame");
  for (const s of selected) {
    const sourceTexture = json.textures[s.id];
    if (sourceTexture.extensions && (sourceTexture.source !== undefined ||
        Object.keys(sourceTexture.extensions).some(k => !["EXT_texture_webp","KHR_texture_basisu"].includes(k))))
      throw new UnsupportedTexturePaging("an alternate texture representation requires the original binding");
    if (s.meta.depth !== "uchar" || !["png", "jpeg", "webp"].includes(s.meta.format))
      throw new UnsupportedTexturePaging("spatial extraction requires an 8-bit PNG, JPEG or WebP source");
    if (Object.keys(s.info.extensions ?? {}).some(k => k !== "KHR_texture_transform"))
      throw new UnsupportedTexturePaging("texture binding has an unsupported extension");
    if (wraps(s).some((v,i) => v !== [wrapS,wrapT][i]) || JSON.stringify(s.address) !== JSON.stringify(first.address))
      throw new UnsupportedTexturePaging("oversized bindings use different samplers or texture transforms");
    s.scaleX = s.meta.width / width;
    s.scaleY = s.meta.height / height;
    if ([s.scaleX, s.scaleY].some(scale => !Number.isInteger(edge * scale) || !Number.isInteger(border * scale)))
      throw new UnsupportedTexturePaging("oversized binding grids do not share whole-texel page edges and gutters");
  }
  return { ...first.address, wrapS, wrapT, width, height };
}

/** Convert oversized, independently imported standard maps into full-density
 * cropped glTF draws. Source node, placement, untouched slots and UV1 survive.
 * When source semantics prevent subdivision, preserve the original draw and
 * report the specific reason. Warnings belong in the delivery receipt. */
export async function publishImportedTexturePages(json, tail, directory, store, { edge = 1024, threshold = spatialThreshold } = {}) {
  const result = { pages: 0, primitives: 0, warnings: [] };
  const metadata = new Map(), textures = new Map(), materials = new Map(), samplers = new Map(), sources = new Map();
  const fixedMeshes = new Set((json.nodes ?? []).filter(node => node.skin !== undefined || containsIndexedBinding(node.extras)).map(node => node.mesh));
  const report = (mesh, primitive, reason) => {
    result.warnings.push(`Mesh ${mesh}, primitive ${primitive} keeps its full imported texture: ${reason}.`);
  };
  async function infoFor(id) {
    if (!metadata.has(id)) {
      const image = json.images[id];
      const bytes = await imageBytes(json, tail, directory, image);
      metadata.set(id, await imageMetadata(bytes, threshold));
    }
    return metadata.get(id);
  }
  async function textureFor(slot, page) {
    const { id, image, meta } = slot;
    const x = page.x * slot.scaleX, y = page.y * slot.scaleY;
    const width = page.width * slot.scaleX, height = page.height * slot.scaleY;
    const padX = border * slot.scaleX, padY = border * slot.scaleY;
    const key = [id, x, y, width, height, padX, padY].join("/");
    if (textures.has(key)) return textures.get(key);
    const original = json.textures[id], sampler = json.samplers?.[original.sampler] ?? {};
    if (!sources.has(image)) {
      const bytes = await imageBytes(json, tail, directory, json.images[image]);
      sources.set(image, await openPageImage(bytes, meta));
    }
    const pixels = await sources.get(image).crop(x, y, width, height, sampler, padX, padY);
    const uri = await store(pixels, "png"), newImage = json.images.push({ uri, mimeType: "image/png" }) - 1;
    if (!samplers.has(original.sampler)) {
      json.samplers ??= [];
      samplers.set(original.sampler, json.samplers.push({ ...sampler, wrapS: 33071, wrapT: 33071 }) - 1);
    }
    const newTexture = json.textures.push({ source: newImage, sampler: samplers.get(original.sampler) }) - 1;
    textures.set(key, newTexture);
    return newTexture;
  }
  try {
    for (const [meshIndex, mesh] of (json.meshes ?? []).entries()) {
      const replacement = [];
      // A range or alternate material can refer to a sibling's primitive index.
      // Keep the whole mesh in its original order when any such contract exists.
      const indexed = fixedMeshes.has(meshIndex) || containsIndexedBinding(mesh.extras)
        || mesh.primitives.some(p => p.extensions || containsIndexedBinding(p.extras));
      for (const [index, primitive] of mesh.primitives.entries()) {
        const material = json.materials?.[primitive.material], selected = [];
        for (const [slotIndex, info] of (material ? slots(material) : []).entries()) {
          const texture = json.textures?.[info?.index];
          const image = texture?.source ?? texture?.extensions?.KHR_texture_basisu?.source ?? texture?.extensions?.EXT_texture_webp?.source;
          if (image === undefined) continue;
          const meta = await infoFor(image);
          if (Math.max(meta.width, meta.height) > threshold)
            selected.push({ id: info.index, image, meta, info, slotIndex, address: addressing(info) });
        }
        if (!selected.length) { replacement.push(primitive); continue; }
        let geometry;
        try {
          if (indexed) throw new UnsupportedTexturePaging("mesh placement, primitive metadata or a variant depends on its original geometry order");
          const grid = pageGrid(json, material, primitive, selected, edge);
          geometry = await partitionImportedPrimitive(json, tail, directory, primitive, grid, edge);
        } catch (error) {
          if (!(error instanceof UnsupportedTexturePaging)) throw error;
          report(meshIndex, index, error.message);
          replacement.push(primitive);
          continue;
        }
        for (const page of geometry.pages) {
          const key = [primitive.material, geometry.channel, page.x, page.y, page.width, page.height].join("/");
          if (!materials.has(key)) {
            const clone = structuredClone(material), clonedSlots = slots(clone);
            for (const s of selected) {
              const info = clonedSlots[s.slotIndex];
              info.index = await textureFor(s, page);
              info.texCoord = geometry.channel;
              delete info.extensions;
            }
            materials.set(key, json.materials.push(clone)-1);
          }
          const { indices: _indices, ...rest } = primitive;
          replacement.push({ ...rest, attributes: await writePageGeometry(json, store, geometry, page), material: materials.get(key) });
        }
        result.pages += geometry.pages.length;
        result.primitives++;
      }
      mesh.primitives = replacement;
    }
    return result;
  } finally {
    await Promise.all([...sources.values()].map(source => source.close()));
  }
}
