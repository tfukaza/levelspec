import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { selectEntityLevels } from "../delivery/profiled-visual.mjs";
import { geometryRegions } from "./geometry-regions.mjs";
import { makeGeometryOverview } from "./geometry-overview.mjs";
import { packShadingLevel } from "./geometry-shading.mjs";
import { MeshoptSimplifier } from "meshoptimizer";
import { writeImmutable, renameForPublication } from "../delivery/immutable-file.mjs";
import { readDecodedGeometryView } from "./geometry-reader.mjs";
import { readGeometryAccessor } from "../delivery/geometry-accessor.mjs";
import { cityCompanionUris, entryBytes, imageBytes, localPath, readCityEntry, settlePublishedFiles } from "./city-data-textures.mjs";
import { externalizeBufferViews } from "./external-views.mjs";
import { parseLodSelectionPolicy } from "../../adapters/three/src/lodPolicy.ts";
import { assemblyNodeRoots } from "../../adapters/three/src/assemblyNodes.ts";

const widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const sizes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const align = n => Math.ceil(n / 4) * 4;
const allowed = /^(POSITION|NORMAL|COLOR_0|TANGENT|TEXCOORD_[0-3]|_SUPERSPEC_LIGHT_UV)$/;
function compatible(json, meshId) {
  const mesh = json.meshes?.[meshId], p = mesh?.primitives?.[0];
  if (mesh?.primitives?.length !== 1 || !p || p.targets || p.extensions || mesh.extensions || mesh.weights
    || (p.mode ?? 4) !== 4 || p.indices === undefined || p.attributes.POSITION === undefined
    || !Object.keys(p.attributes).every(name => allowed.test(name))
    || /faceRange|staticBatch|triangleRange|drawRange/i.test(JSON.stringify([p.extras, mesh.extras]))) return false;
  const material = json.materials?.[p.material];
  if ((material?.alphaMode ?? "OPAQUE") !== "OPAQUE" || material?.extensions?.MSFT_lod) return false;
  return [p.indices, ...Object.values(p.attributes)].every(id => {
    const a = json.accessors[id], v = json.bufferViews[a?.bufferView];
    return a && sizes[a.componentType] && widths[a.type] && !a.sparse && !a.extensions && v
      && Object.keys(v.extensions ?? {}).every(k => k === "EXT_meshopt_compression");
  });
}

async function reduce(json, p, read, store) {
  const indices = json.accessors[p.indices];
  if (indices.count < 768 || indices.count > 3_000_000) return [];
  const inputs = new Map();
  for (const id of new Set([p.indices, ...Object.values(p.attributes)])) {
    const a = json.accessors[id], v = json.bufferViews[a.bufferView], bytes = await read(a.bufferView);
    inputs.set(id, { a, v, bytes, data: new DataView(bytes.buffer, bytes.byteOffset, bytes.length) });
  }
  function values(id, Type) {
    const { a, v, data } = inputs.get(id);
    return readGeometryAccessor(a, v, data, Type);
  }
  const original = values(p.indices, Uint32Array), positions = values(p.attributes.POSITION, Float32Array);
  const scale = MeshoptSimplifier.getScale(positions, 3);
  if (!(scale > 0)) return [];
  const fields = [...new Set(Object.values(p.attributes).filter(id => id !== p.attributes.POSITION))];
  const count = positions.length / 3, stride = fields.reduce((s, id) => s + widths[json.accessors[id].type], 0);
  if (stride > 32 || fields.some(id => json.accessors[id].count !== count)) return [];
  const attributes = new Float32Array(count * stride), weights = [];
  for (const id of fields) {
    const width = widths[json.accessors[id].type], field = values(id, Float32Array), offset = weights.length;
    for (let i = 0; i < count; i++) attributes.set(field.subarray(i * width, i * width + width), i * stride + offset);
    for (let c = 0; c < width; c++) weights.push(1);
  }
  // Native ItemSpec exporters may split every triangle into private corners.
  // Collapse only byte-identical shading vertices so the simplifier can see
  // continuous topology while UV, normal, tangent and lightmap seams stay locked.
  if (count >= original.length * .8) {
    const seen = new Map(), ids = [...new Set(Object.values(p.attributes))];
    const r = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      const key = ids.map(id => {
        const { a, v, bytes } = inputs.get(id), width = widths[a.type] * sizes[a.componentType];
        const start = (a.byteOffset ?? 0) + i * (v.byteStride ?? width);
        return bytes.toString("latin1", start, start + width);
      }).join("");
      const first = seen.get(key);
      if (first === undefined) seen.set(key, i);
      r[i] = first ?? i;
    }
    for (let i = 0; i < original.length; i++) original[i] = r[original[i]];
  }
  const result = [];
  for (const [fraction, tolerance] of [[.5, .001], [.125, .005]]) {
    const limit = scale * tolerance, target = Math.max(3, 3 * Math.floor(original.length * fraction / 3));
    const [reduced, error] = stride
      ? MeshoptSimplifier.simplifyWithAttributes(
        original, positions, 3, attributes, stride, weights, null, target, limit, ["LockBorder", "ErrorAbsolute"]
      )
      : MeshoptSimplifier.simplify(original, positions, 3, target, limit, ["LockBorder", "ErrorAbsolute"]);
    if (!reduced.length || reduced.length > (result.at(-1)?.count ?? original.length) * .75 || error > limit) continue;
    const remap = new Map();
    const remapped = reduced.map(index => {
      if (!remap.has(index)) remap.set(index, remap.size);
      return remap.get(index);
    });
    const compact = structuredClone(p), blocks = [], offsets = [], buffer = json.buffers.length;
    let length = 0;
    function append(bytes, accessor, target, byteStride) {
      const view = json.bufferViews.push({
        buffer,
        byteOffset: length,
        byteLength: bytes.length,
        target,
        ...(byteStride && { byteStride })
      }) - 1;
      offsets.push(length); blocks.push(bytes); length += align(bytes.length);
      return json.accessors.push({ ...accessor, bufferView: view, byteOffset: 0 }) - 1;
    }
    const converted = new Map();
    for (const [name, id] of Object.entries(p.attributes)) {
      if (!converted.has(id)) {
        const { a, v, bytes } = inputs.get(id), size = sizes[a.componentType] * widths[a.type];
        const packedStride = align(size), output = Buffer.alloc(packedStride * remap.size);
        for (const [old, index] of remap) {
          const start = (a.byteOffset ?? 0) + (v.byteStride ?? size) * old;
          bytes.copy(output, index * packedStride, start, start + size);
        }
        const { min, max, ...rest } = a;

        // glTF accessors require the true extrema of the remaining vertices.
        const bounds = {};
        if (min || max) {
          const raw = readGeometryAccessor({ ...a, normalized: false }, v, inputs.get(id).data, Float64Array);
          const w = widths[a.type], lo = Array(w).fill(Infinity), hi = Array(w).fill(-Infinity);
          for (const old of remap.keys()) for (let c = 0; c < w; c++) {
            lo[c] = Math.min(lo[c], raw[old * w + c]); hi[c] = Math.max(hi[c], raw[old * w + c]);
          }
          if (min) bounds.min = lo;
          if (max) bounds.max = hi;
        }
        converted.set(id, append(output, { ...rest, ...bounds, count: remap.size }, 34962, packedStride !== size && packedStride));
      }
      compact.attributes[name] = converted.get(id);
    }
    const short = remap.size < 65536, payload = short ? Uint16Array.from(remapped) : remapped;
    compact.indices = append(Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength), {
      componentType: short ? 5123 : 5125, type: "SCALAR", count: remapped.length,
    }, 34963);
    const bytes = Buffer.alloc(length);
    blocks.forEach((block, i) => block.copy(bytes, offsets[i]));
    json.buffers.push({ uri: await store(bytes), byteLength: length });
    const mesh = json.meshes.push({ primitives: [compact] }) - 1;
    result.push({ mesh, error: Math.max(error, limit * .05), count: reduced.length });
  }
  return result.length ? result : packShadingLevel(json, p, inputs, store);
}

function nodesFor(json) {
  const list = [], protectedNodes = new Set();
  function protect(id) {
    if (protectedNodes.has(id)) return;
    protectedNodes.add(id); for (const child of json.nodes[id]?.children ?? []) protect(child);
  }
  // Authored groups switch together. Only the same single-material leaf can
  // transfer its geometry into the original draw while retaining that ownership.
  for (const node of json.nodes ?? []) if (node.extensions?.MSFT_lod) {
    for (const id of node.children ?? []) protect(id);
    for (const id of node.extensions.MSFT_lod.ids ?? []) protect(id);
  }
  for (const a of json.animations ?? []) for (const c of a.channels ?? []) if (c.target?.node !== undefined) protect(c.target.node);
  for (const id of assemblyNodeRoots(json)) protect(id);
  function visit(id, dynamic) {
    const n = json.nodes[id];
    dynamic ||= n.skin !== undefined || n.extras?.dynamic || n.extras?.superspecDynamicInstances || protectedNodes.has(id);
    if (!dynamic && n.mesh !== undefined && !n.extras?.worldSpecStaticBatch && !n.extras?.worldSpecGeometryLod
      && Object.keys(n.extensions ?? {}).every(key => key === "MSFT_lod") && compatible(json, n.mesh)) list.push(id);
    for (const child of n.children ?? []) visit(child, dynamic);
  }
  for (const root of json.scenes[json.scene ?? 0].nodes ?? []) visit(root, false);
  return list;
}

export async function publishGeometryPages(path, { meshLevelOffset = 0, lodPolicy } = {}) {
  const original = await readFile(path), { json, tail, compactProvenance } = readCityEntry(original);
  const scene = json.scenes[json.scene ?? 0], directory = dirname(path);
  async function replaceEntry(output) {
    const tmp = path + "." + randomUUID() + ".tmp";
    try { await writeFile(tmp, output, { flag: "wx" }); await renameForPublication(tmp, path); }
    finally { await rm(tmp, { force: true }); }
    // A buffer an earlier step stored and this one replaced is no longer referenced. The entry's
    // companion record lets it go unless a sibling entry still references it.
    return settlePublishedFiles(path, json);
  }
  if (lodPolicy !== undefined) {
    const policy = parseLodSelectionPolicy(lodPolicy);
    if (JSON.stringify(scene.extras?.worldSpecLodPolicy) !== JSON.stringify(policy)) {
      (scene.extras ??= {}).worldSpecLodPolicy = policy;
    } else lodPolicy = undefined;
  }
  const existing = Boolean(scene.extras?.worldSpecGeometryPages);
  if (existing && lodPolicy === undefined) return { existing: true, additionalBytes: 0 };
  if (existing) {
    const output = entryBytes(json, tail, { compactProvenance });
    await replaceEntry(output);
    return { existing: true, additionalBytes: output.length - original.length };
  }
  const pruned = meshLevelOffset ? selectEntityLevels(json, () => ({}), { minimumSourceLevel: meshLevelOffset }).prunedLevels : 0;
  const beforeFiles = cityCompanionUris(json), files = new Map(), moved = new Map(), chains = [], groups = new Map(), generated = new Map();
  const store = async bytes => {
    const uri = "geometry-pages/" + createHash("sha256").update(bytes).digest("hex") + ".bin";
    if (!files.has(uri)) { await writeImmutable(join(directory, uri), bytes); files.set(uri, bytes.length); }
    return uri;
  };
  const compressed = new Map();
  async function compressedView(id) {
    if (!compressed.has(id)) {
      const e = json.bufferViews[id].extensions.EXT_meshopt_compression;
      const view = json.bufferViews.push({ buffer: e.buffer, byteOffset: e.byteOffset ?? 0, byteLength: e.byteLength }) - 1;
      compressed.set(id, view);
    }
    return compressed.get(id);
  }
  const read = id => readDecodedGeometryView(json, tail, directory, id);
  await MeshoptSimplifier.ready;
  for (const id of nodesFor(json)) {
    const n = json.nodes[id], p = json.meshes[n.mesh].primitives[0], alternatives = n.extensions?.MSFT_lod?.ids;
    let levels, hint, offset = 0;
    if (alternatives) {
      const pose = node => JSON.stringify([node.matrix, node.translation, node.rotation, node.scale]);
      if (n.children?.length || !alternatives.length || !alternatives.every(i => {
        const a = json.nodes[i];
        if (!a || a.children?.length || a.skin !== undefined || a.extensions || pose(n) !== pose(a) || !compatible(json, a.mesh)) return false;
        const other = json.meshes[a.mesh].primitives[0];
        return p.material === other.material && JSON.stringify(p.extras) === JSON.stringify(other.extras)
          && Object.keys(p.attributes).sort().join() === Object.keys(other.attributes).sort().join();
      })) continue;
      levels = [n.mesh, ...alternatives.map(i => json.nodes[i].mesh)].map(mesh => ({ mesh }));
      const authored = n.extras?.worldSpecLod;
      const coverage = n.extras?.MSFT_screencoverage, distance = authored?.useProjectDistance ? undefined : authored?.distances;
      const values = coverage ?? distance;
      if (values !== undefined) {
        if (!Array.isArray(values) || values.length !== levels.length || !values.every(Number.isFinite)) continue;
        hint = { kind: coverage ? "coverage" : "distance", values, ...(coverage && distance && { distances: distance }),
          ...(authored?.useProjectDistance && { useProjectDistance: true }) };
      }
      // These authored chains already passed the tier's project-specific selection.
      offset = n.extras?.worldSpecGeometrySourceLevels?.[0] ?? 0;
    } else {
      if (n.extras?.worldSpecGeometrySourceLevels) continue;
      if (!generated.has(n.mesh)) generated.set(n.mesh, await reduce(json, p, read, store));
      const variants = generated.get(n.mesh);
      if (!variants.length && json.accessors[p.indices].count < 192) continue;
      levels = [{ mesh: n.mesh, error: 0 }, ...variants.map(({ mesh, error, shadingPrecision }) => ({ mesh, error, shadingPrecision }))];
      if (variants[0]?.shadingPrecision) hint = { kind: "coverage", values: [.14, 0] };
      offset = Math.min(meshLevelOffset, levels.length - 1);
      if (hint && offset) hint.values = hint.values.slice(offset);
      levels = levels.slice(offset);
      n.mesh = levels[0].mesh;
    }
    const key = JSON.stringify([levels, hint, offset]);
    let group = groups.get(key);
    if (!group) {
      const overview = await makeGeometryOverview(json, levels.at(-1).mesh, read);
      if (levels.length === 1 && !overview) continue;
      group = { nodes: [], levels, offset, ...(hint && { hint }), ...(overview && { overview }) };
      groups.set(key, group); chains.push(group);
      for (const { mesh } of (overview ? levels : levels.slice(0, -1))) {
        const prim = json.meshes[mesh].primitives[0];
        for (const a of [prim.indices, ...Object.values(prim.attributes)]) {
          const v = json.accessors[a].bufferView;
          if (moved.has(v) || json.buffers[json.bufferViews[v].buffer].uri?.startsWith("geometry-pages/")) continue;
          const e = json.bufferViews[v].extensions?.EXT_meshopt_compression;
          if (e) {
            const raw = await compressedView(v);
            if (!moved.has(raw)) {
              const uri = await store(await imageBytes(json, tail, directory, { bufferView: raw }));
              moved.set(raw, uri);
              e.buffer = json.buffers.push({ uri, byteLength: e.byteLength }) - 1;
              e.byteOffset = 0;
            }
          } else moved.set(v, await store(await read(v)));
        }
      }
    }
    group.nodes.push(id);
  }
  if (!chains.length && !pruned && lodPolicy === undefined) return { geometries: 0, placements: 0, additionalBytes: 0 };
  const compact = await externalizeBufferViews(json, tail, directory, moved, store);
  if (chains.length) (scene.extras ??= {}).worldSpecGeometryPages = { version: 1, groups: chains, tree: geometryRegions(json, chains) };
  const output = entryBytes(json, compact, { compactProvenance });
  const afterFiles = cityCompanionUris(json);
  let additionalBytes = output.length - original.length;
  for (const [uri, size] of files) if (!beforeFiles.has(uri) && afterFiles.has(uri)) additionalBytes += size;
  for (const uri of beforeFiles) if (!afterFiles.has(uri)) additionalBytes -= (await stat(localPath(directory, uri))).size;
  const removedFiles = await replaceEntry(output);
  return {
    geometries: chains.length,
    prunedAuthoredLevels: pruned,
    placements: chains.reduce((n, g) => n + g.nodes.length, 0),
    additionalBytes,
    removedFiles
  };
}
