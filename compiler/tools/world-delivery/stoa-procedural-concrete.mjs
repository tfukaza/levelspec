import { createHash } from "node:crypto";
import { copyFile, link, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { bakedLightingBufferViews } from "../../adapters/three/src/lighting/bakedResources.ts";
import { materialResources, omitRuntimeProgram } from "../delivery/material-resources.mjs";
import { cityCompanionUris, entryBytes, localPath, readCityEntry } from "./city-data-textures.mjs";

const programId = "cast-concrete-v1";
const imageCodecs = new Set(["EXT_texture_webp", "KHR_texture_basisu"]);

function visit(record, fn) {
  if (!record || typeof record !== "object") return;
  for (const [key, value] of Object.entries(record)) {
    if (fn(record, key, value) !== false) visit(value, fn);
  }
}

function textureReferences(json, fn) {
  visit(json, (owner, key, value) => {
    if (key === "textures" || key === "worldSpecTextureLod" || key === "sharedMaterialPrograms") return false;
    if (!/texture/i.test(key)) return;
    if (Number.isInteger(value)) fn(owner, key);
    else if (Number.isInteger(value?.index)) fn(value, "index");
  });
}

function compact(values, keep) {
  const ids = new Map();
  const entries = values.filter((value, id) => keep(id, value) && ids.set(id, ids.size));
  return [entries, id => {
    if (!ids.has(id)) throw Error(`Removed resource ${id} still has a reference.`);
    return ids.get(id);
  }];
}

function stoaTint(material) {
  const spec = material.extras?.materialSpec;
  const [edge, detail, pigment] = spec?.live ?? [];
  // The frozen trailer's painterly concrete and gallery concrete use this exact live signature.
  if ((material.alphaMode ?? "OPAQUE") !== "OPAQUE" || material.occlusionTexture || material.emissiveTexture
      || spec?.wgsl || spec?.wgslLive || spec?.live?.length !== 3
      || edge?.id !== "edgeGlint" || !edge.arguments.screenWidth || !edge.arguments.directDiffuse
      || detail?.id !== "surfaceDetail" || pigment?.id !== "pigmentLod" || !pigment.arguments.edgeDistance
      || Object.keys(material.extensions ?? {}).some(key => key !== "MSFT_lod")
      || !material.pbrMetallicRoughness?.baseColorTexture) return;
  const tint = pigment.arguments.color?.components?.map(channel => channel?.value);
  if (tint?.length === 3 && tint.every(value => Number.isFinite(value) && value >= 0 && value <= 1)) return tint;
}

function surfaceProgram({ json: recipe, tail }) {
  const spec = recipe.materials?.[0]?.extras?.materialSpec;
  const program = spec?.wgsl;
  const imageViews = Object.entries(spec?.wgslImageViews ?? {});
  const imageIds = new Set(Object.values(program?.images ?? {}));
  const names = new Set(["parameter", "seed", "receiver"]);
  if (imageViews.length === 1) names.add("image");
  if (recipe.materials?.length !== 1 || program?.version !== 1 || (!program.procedural && !imageViews.length) || !program.values?.tint
      || program.shader.painted || program.shader.live?.length || program.shader.shadowMask
      || !program.shader.relief || imageViews.length > 1 || imageIds.size !== imageViews.length
      || [program.shader, program.shader.relief].some(entry => entry.inputs.some(input =>
        !names.has(input.kind) || input.kind === "receiver" && !["surface", "footprint"].includes(input.name)))) {
    throw Error("Expected a compact concrete recipe or a linked recipe with one shared diffuse image.");
  }
  let diffuse;
  if (imageViews.length) {
    const [[id, index]] = imageViews, view = recipe.bufferViews[index];
    const start = 8 + (view?.byteOffset ?? 0);
    if (!imageIds.has(id) || view?.buffer !== 0 || start + view.byteLength > tail.length)
      throw Error("Invalid embedded diffuse view in the linked recipe.");
    diffuse = { id, bytes: tail.subarray(start, start + view.byteLength) };
  }
  return { program: { ...program, mapping: "metric" }, diffuse };
}

export function replaceStoaConcrete(json, program) {
  const textures = new Set();
  const gltfTextures = json.textures, gltfImages = json.images;
  const scenes = json.scenes.filter(scene => scene.extras?.worldSpecTextureLod);
  if (scenes.length !== 1 || scenes[0].extras.worldSpecTextureLod.exclusive !== true
    || gltfTextures.some(texture => Object.keys(texture.extensions ?? {}).some(key => !imageCodecs.has(key)))) {
    throw Error("Expected the frozen Stoa High texture-page contract.");
  }
  const lod = scenes[0].extras.worldSpecTextureLod;
  const replaced = new Set();
  for (const [index, material] of json.materials.entries()) {
    const tint = stoaTint(material);
    if (!tint) continue;
    const pbr = material.pbrMetallicRoughness;
    for (const info of [pbr.baseColorTexture, pbr.metallicRoughnessTexture, material.normalTexture]) {
      if (info) textures.add(info.index);
    }
    for (const argument of materialResources(material).textures) textures.add(argument.texture);
    delete material.normalTexture;
    material.pbrMetallicRoughness = { baseColorFactor: [...tint, 1], metallicFactor: 0, roughnessFactor: program.values.roughness };
    // Keep how the surface is drawn (faces, coverage, shadows, outline); replace only its program.
    omitRuntimeProgram(material);
    material.extras.materialSpec = { ...material.extras.materialSpec, version: 2, surfaceMaps: "procedural", wgslRef: programId, values: { tint } };
    replaced.add(index);
  }
  if (!replaced.size) throw Error("The Stoa cast concrete material signature was absent.");
  for (const [index, material] of json.materials.entries()) {
    if (material.extensions?.MSFT_lod?.ids.some(id => replaced.has(id) !== replaced.has(index))) {
      throw Error(`The cast concrete replacement splits the material LOD chain for ${material.name ?? index}.`);
    }
  }
  const superspec = json.extras.superspec ??= {};
  if (superspec.sharedMaterialPrograms?.[programId]) throw Error("This entry already contains the concrete pilot.");
  (superspec.sharedMaterialPrograms ??= {})[programId] = program;

  const retained = new Set();
  textureReferences(json, (owner, key) => retained.add(owner[key]));
  const levels = ["near", "middle", "far", "base"];
  // Keep the entire chain when a remaining material samples its near texture.
  lod.pairs = lod.pairs.filter(pair => {
    if (!textures.has(pair.near) || retained.has(pair.near)) return true;
    for (const key of levels) if (pair[key] !== undefined) textures.add(pair[key]);
    return false;
  });
  for (const pair of lod.pairs) for (const key of levels) if (pair[key] !== undefined) retained.add(pair[key]);
  const [keptTextures, textureId] = compact(gltfTextures, index => !textures.has(index) || retained.has(index));
  textureReferences(json, (owner, key) => { owner[key] = textureId(owner[key]); });
  for (const pair of lod.pairs) for (const key of levels) if (pair[key] !== undefined) pair[key] = textureId(pair[key]);
  json.textures = keptTextures;

  const liveImages = new Set(), removedImages = new Set();
  function sources(texture) {
    return [texture, ...Object.values(texture.extensions ?? {})].filter(binding => binding.source !== undefined);
  }
  for (const texture of keptTextures) for (const binding of sources(texture)) liveImages.add(binding.source);
  for (const id of textures) if (!retained.has(id)) {
    for (const binding of sources(gltfTextures[id])) if (!liveImages.has(binding.source)) removedImages.add(binding.source);
  }
  const [images, imageId] = compact(gltfImages, id => !removedImages.has(id));
  for (const texture of keptTextures) for (const binding of sources(texture)) binding.source = imageId(binding.source);
  json.images = images;
  const views = new Set([...removedImages].map(id => gltfImages[id].bufferView).filter(Number.isInteger));
  const primitives = json.meshes.reduce((count, mesh) =>
    count + mesh.primitives.filter(primitive => replaced.has(primitive.material)).length, 0);
  return { views, materials: replaced.size, primitives, removedTextures: gltfTextures.length - keptTextures.length,
    removedImages: removedImages.size };
}

async function pruneImageViews(json, tail, discarded, input, output) {
  const live = new Set(), raw = new Set();
  visit(json, (owner, key, value) => {
    if (key === "bufferView" && Number.isInteger(value)) live.add(value);
    if (key === "bufferViews") return false;
    if (key === "buffer" && Number.isInteger(value)) raw.add(value);
  });
  const extra = [...json.materials.flatMap(material => materialResources(material).views),
    ...json.scenes.flatMap(scene => bakedLightingBufferViews(scene.extras))];
  for (const ref of extra) live.add(ref.bufferView);
  const removed = new Map(), kept = new Map(), deleted = new Set();
  for (const [index, view] of json.bufferViews.entries()) {
    const drop = discarded.has(index) && !live.has(index) && !view.extensions && !raw.has(view.buffer);
    if (drop) deleted.add(index);
    const groups = drop ? removed : kept;
    for (const range of [view, view.extensions?.EXT_meshopt_compression].filter(Boolean)) {
      if (!groups.has(range.buffer)) groups.set(range.buffer, []);
      groups.get(range.buffer).push({ range, index });
    }
  }
  const written = new Set();
  const offset = ({ range }) => range.byteOffset ?? 0;
  for (const [id, candidates] of removed) {
    const buffer = json.buffers[id], uri = buffer.uri;
    if (buffer.extensions || (!uri && (id !== 0 || tail.readUInt32LE(4) !== 0x004e4942))) continue;
    const surviving = (kept.get(id) ?? []).sort((a, b) => offset(a) - offset(b));
    const source = uri ? await readFile(localPath(input, uri)) : tail.subarray(8, 8 + buffer.byteLength);
    if (source.length !== buffer.byteLength) throw Error("A material page has an unexpected byte length.");
    const parts = [];
    let cursor = 0, shift = 0, next = 0, occupiedUntil = 0;
    // Walk both ranges in source order to protect aliases and preserve four-byte alignment.
    for (const candidate of candidates.sort((a, b) => offset(a) - offset(b))) {
      const begin = offset(candidate), end = begin + candidate.range.byteLength;
      if (begin < cursor || end > source.length) continue;
      while (next < surviving.length && offset(surviving[next]) < end) {
        const row = surviving[next++], start = offset(row);
        occupiedUntil = Math.max(occupiedUntil, start + row.range.byteLength);
        if (shift) row.range.byteOffset = start - shift;
      }
      if (begin < occupiedUntil) continue;
      const size = Math.floor((end - begin) / 4) * 4;
      if (size) {
        parts.push(source.subarray(cursor, begin));
        cursor = begin + size;
        shift += size;
      }
    }
    if (!shift) continue;
    for (const { range } of surviving.slice(next)) range.byteOffset = (range.byteOffset ?? 0) - shift;
    parts.push(source.subarray(cursor));
    const bytes = source.length === shift ? Buffer.alloc(4) : Buffer.concat(parts);
    buffer.byteLength = bytes.length;
    if (uri) {
      const digest = createHash("sha256").update(bytes).digest("hex");
      buffer.uri = `procedural-pages/${digest}.bin`;
      if (!written.has(buffer.uri)) await writeFile(localPath(output, buffer.uri), bytes);
      written.add(buffer.uri);
    } else {
      const header = Buffer.alloc(8);
      const padded = Math.ceil(bytes.length / 4) * 4;
      header.writeUInt32LE(padded);
      header.writeUInt32LE(0x004e4942, 4);
      tail = Buffer.concat([header, bytes, Buffer.alloc(padded - bytes.length)]);
    }
  }
  const [views, viewId] = compact(json.bufferViews, id => !deleted.has(id));
  json.bufferViews = views;
  const special = new Set(extra);
  visit(json, (owner, key, value) => {
    if (key === "bufferView" && Number.isInteger(value) && !special.has(owner)) owner[key] = viewId(value);
  });
  for (const ref of extra) if (ref.bufferView !== undefined) ref.bufferView = viewId(ref.bufferView);
  return { tail, written, removedViews: deleted.size };
}

export async function stageStoaConcrete(source, recipe, destination) {
  source = await realpath(source);
  const input = dirname(source), output = resolve(destination);
  const original = readCityEntry(await readFile(source));
  const { json } = original;
  const originalUris = cityCompanionUris(json);
  const { program, diffuse } = surfaceProgram(readCityEntry(await readFile(recipe)));
  const { views, ...changes } = replaceStoaConcrete(json, program);
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  await mkdir(resolve(output, "procedural-pages"));
  const { tail, written, removedViews } = await pruneImageViews(json, original.tail, views, input, output);
  if (diffuse) {
    const uri = "procedural-pages/concrete-diffuse.bin";
    const buffer = json.buffers.push({ uri, byteLength: diffuse.bytes.length }) - 1;
    const bufferView = json.bufferViews.push({ buffer, byteLength: diffuse.bytes.length }) - 1;
    (json.extras.superspec.sharedMaterialImageViews ??= {})[programId] = { [diffuse.id]: bufferView };
    await writeFile(localPath(output, uri), diffuse.bytes);
    written.add(uri);
  }
  const uris = cityCompanionUris(json);
  const directories = new Set();
  const sizes = new Map();
  for (const uri of originalUris) sizes.set(uri, (await stat(localPath(input, uri))).size);
  for (const uri of uris) {
    if (written.has(uri)) continue;
    const target = localPath(output, uri), directory = dirname(target);
    if (!directories.has(directory)) await mkdir(directory, { recursive: true });
    directories.add(directory);
    const path = localPath(input, uri);
    try { await link(path, target); }
    catch (error) { if (error.code !== "EXDEV") throw error; await copyFile(path, target); }
  }
  const bytes = entryBytes(json, tail, original);
  const before = (await stat(source)).size + [...sizes.values()].reduce((sum, size) => sum + size, 0);
  let after = bytes.length;
  for (const uri of uris) after += sizes.get(uri) ?? (await stat(localPath(output, uri))).size;
  const report = { ...changes, removedViews, before, after, savedBytes: before - after,
    filesBefore: originalUris.size + 1, filesAfter: uris.size + 1, entryAfter: bytes.length,
    programBytes: Buffer.byteLength(JSON.stringify(program)), ...(diffuse && { diffuseBytes: diffuse.bytes.length }) };
  await writeFile(resolve(output, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
  await writeFile(resolve(output, "scene.glb"), bytes);
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [source, recipe, target] = process.argv.slice(2);
  if (!source || !recipe || !target) throw Error("Usage: node stoa-procedural-concrete.mjs HIGH.glb CONCRETE.glb NEW_DIRECTORY");
  console.log(JSON.stringify(await stageStoaConcrete(source, recipe, target), null, 2));
}
