import { readFile } from "node:fs/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { NodeIO } from "@gltf-transform/core";
import { KHRMaterialsEmissiveStrength } from "@gltf-transform/extensions";
import sharp from "sharp";

const channels = ["red", "green", "blue", "alpha"];

async function load(path) {
  const bytes = await readFile(path);
  const io = new NodeIO().registerExtensions([KHRMaterialsEmissiveStrength]);
  const source = await io.binaryToJSON(bytes);
  const { json } = source;
  const root = (await io.readJSON(source)).getRoot();
  const images = root.listTextures();
  const byImage = new Map();
  for (const [material, entry] of (json.materials ?? []).entries()) {
    const roles = {
      baseColor: entry.pbrMetallicRoughness?.baseColorTexture,
      metallicRoughness: entry.pbrMetallicRoughness?.metallicRoughnessTexture,
      normal: entry.normalTexture,
      emissive: entry.emissiveTexture,
      [entry.extras?.materialSpecEdge ? "edge" : "occlusion"]: entry.occlusionTexture,
    };
    for (const [role, binding] of Object.entries(roles)) {
      if (!binding) continue;
      const image = json.textures[binding.index]?.source;
      const texture = images[image];
      const bytes = texture?.getImage(), mime = texture?.getMimeType();
      if (!bytes || !["image/png", "image/jpeg"].includes(mime))
        throw Error(`The ${role} map for material ${material} in ${path} must be a baked PNG or JPEG.`);
      const key = `${role}:${image}`;
      if (!byImage.has(key)) byImage.set(key, { role, materials: [], bytes, mime });
      byImage.get(key).materials.push(material);
    }
  }
  const geometry = root.listAccessors().map((accessor, index) => {
    const array = accessor.getArray();
    if (!array) throw Error(`Accessor ${index} in ${path} has no geometry data.`);
    const { min, max } = json.accessors[index];
    return { type: accessor.getType(), componentType: accessor.getComponentType(), normalized: accessor.getNormalized(),
      min, max, bytes: Buffer.from(array.buffer, array.byteOffset, array.byteLength) };
  });
  const pages = new Map([...byImage.values()].map(page => [`${page.role}:${page.materials.join(",")}`, page]));
  return { json, geometry, pages, bytes: bytes.length };
}

async function rgba(bytes) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== channels.length) throw Error("Building bake comparison needs RGBA-compatible pages.");
  return { data, width: info.width, height: info.height };
}

async function comparePage(reference, candidate) {
  const { role, materials } = reference ?? candidate;
  if (!reference || !candidate) return { role, materials, missing: reference ? "candidate" : "reference" };
  const [a, b] = await Promise.all([rgba(reference.bytes), rgba(candidate.bytes)]);
  if (a.width !== b.width || a.height !== b.height)
    return { role, materials, sizeMismatch: { reference: [a.width, a.height], candidate: [b.width, b.height] } };

  let changedPixels = 0, totalDelta = 0, maxDelta = 0, worst;
  const channelMaxima = [0, 0, 0, 0];
  for (let pixel = 0; pixel < a.width * a.height; pixel++) {
    let changed = false;
    for (let channel = 0; channel < channels.length; channel++) {
      const at = pixel * channels.length + channel;
      const delta = Math.abs(a.data[at] - b.data[at]);
      if (!delta) continue;
      changed = true;
      totalDelta += delta;
      channelMaxima[channel] = Math.max(channelMaxima[channel], delta);
      if (delta > maxDelta) {
        maxDelta = delta;
        worst = { x: pixel % a.width, y: Math.floor(pixel / a.width), channel: channels[channel],
          reference: a.data[at], candidate: b.data[at] };
      }
    }
    if (changed) changedPixels++;
  }
  return { role, materials, width: a.width, height: a.height, encodings: [reference.mime, candidate.mime], changedPixels, maxByteDelta: maxDelta,
    meanByteDelta: totalDelta / a.data.length, channelMaxima: Object.fromEntries(channels.map((name, index) => [name, channelMaxima[index]])),
    worst, encodedEqual: Buffer.compare(reference.bytes, candidate.bytes) === 0 };
}

/** Compare authored building pages before game texture encoding, keeping geometry and binding checks explicit. */
export async function compareBuildingBakes(reference, candidate) {
  const [a, b] = await Promise.all([load(reference), load(candidate)]);
  const geometryChanges = ["scene", "scenes", "nodes", "meshes"].filter(key => !isDeepStrictEqual(a.json[key], b.json[key]));
  const accessorChanges = [];
  for (let i = 0; i < Math.max(a.geometry.length, b.geometry.length); i++)
    if (!isDeepStrictEqual(a.geometry[i], b.geometry[i])) accessorChanges.push(i);
  const bindingChanges = ["materials", "textures", "samplers"].filter(key => !isDeepStrictEqual(a.json[key], b.json[key]));
  const pages = [];
  for (const key of new Set([...a.pages.keys(), ...b.pages.keys()])) pages.push(await comparePage(a.pages.get(key), b.pages.get(key)));
  const structureMatches = !geometryChanges.length && !accessorChanges.length && !bindingChanges.length
    && pages.every(page => !page.missing && !page.sizeMismatch);
  return { referenceBytes: a.bytes, candidateBytes: b.bytes, geometryChanges, accessorChanges, bindingChanges, structureMatches,
    pixelsMatch: structureMatches && pages.every(page => page.changedPixels === 0), pages };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { exact: { type: "boolean" } } });
  if (positionals.length !== 2) throw Error("Usage: node compare-building-bakes.mjs [--exact] reference.glb candidate.glb");
  const report = await compareBuildingBakes(...positionals);
  console.log(JSON.stringify(report, null, 2));
  if (!report.structureMatches || values.exact && !report.pixelsMatch) process.exitCode = 1;
}
