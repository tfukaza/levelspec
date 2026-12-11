import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { nativeGeometryLane } from "../../../../tools/delivery/native-geometry-lane.mjs";
import { readGeometryAccessor } from "../../../../tools/delivery/geometry-accessor.mjs";
import { partitionDraws, partitionEligible, placePartition } from "./spatial-partitions.mjs";

const componentBytes = { 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const readers = { 5121: "getUint8", 5122: "getInt16", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" };
const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const chains = ["levels", "detailLevels", "distantLevels"];
const compactible = (primitive, material) => !primitive.targets && (material?.alphaMode ?? "OPAQUE") === "OPAQUE"
  && !material?.extras?.cityDetailKeep && !material?.emissiveTexture
  && !material?.emissiveFactor?.some(value => value > 0) && !material?.extensions?.KHR_materials_emissive_strength;
/** The shadowless weed underpainting the viewer's vegetation LOD also selects (cityVegetationLod.ts). */
const paintedWash = (primitive, material) => !primitive.targets && material?.alphaMode === "BLEND"
  && material.extras?.castsShadow === false && material.extras?.worldSpecSurface?.family === "Vegetation"
  && material.extras.worldSpecSurface.recipe === "Weed underpainting" && !material.extras.grassField;

/** The stream a pack draws at arm's length. A player can walk up to any city
 * surface, so its error has one small bound for every material family. The
 * coarser streams remain distance levels selected by the viewer. */
export function selectMobileIndexTier(primitive, material, record, budget) {
  // A weed's soft underpainting is a blended wash without edges of its own, so
  // it takes a wider bound than surfaces a player reads up close.
  const bound = paintedWash(primitive, material) ? budget.washErrorMeters
    : compactible(primitive, material) ? budget.nearErrorMeters : 0;
  if (!record || !(bound > 0)) return;
  let best;
  for (const level of [...record.levels ?? [], ...record.detailLevels ?? []]) {
    if (!level.bytes || level.count <= 0 || !Number.isFinite(level.errorMeters)
        || level.errorMeters > bound) continue;
    if (!best || level.count < best.count) best = level;
  }
  return best;
}

function readIndices(accessor, bytes) {
  const Type = accessor.componentType === 5123 ? Uint16Array : Uint32Array;
  const offset = accessor.byteOffset ?? 0, size = componentBytes[accessor.componentType];
  if (!size || accessor.count * size + offset > bytes.length) throw Error("Invalid city index accessor.");
  const data = new DataView(bytes.buffer, bytes.byteOffset + offset, accessor.count * size);
  return Type.from({ length: accessor.count }, (_, index) => data[readers[accessor.componentType]](index * size, true));
}

function updateBounds(accessor, bytes, stride) {
  if (!accessor.min && !accessor.max) return;
  const width = components[accessor.type], size = componentBytes[accessor.componentType];
  const get = readers[accessor.componentType], data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Array(width).fill(Infinity), max = Array(width).fill(-Infinity);
  const offset = accessor.byteOffset ?? 0;
  for (let vertex = 0; vertex < accessor.count; vertex++) for (let component = 0; component < width; component++) {
    const value = data[get](vertex * stride + offset + component * size, true);
    min[component] = Math.min(min[component], value);
    max[component] = Math.max(max[component], value);
  }
  if (accessor.min) accessor.min = min;
  if (accessor.max) accessor.max = max;
}

function decodeLevel(lod, level) {
  if (![2, 4].includes(level.componentBytes) || !Number.isSafeInteger(level.count) || level.count <= 0 || level.count % 3
      || level.offset + level.bytes > lod.payload.length) throw Error("Invalid city LOD triangle stream.");
  const data = new (level.componentBytes === 2 ? Uint16Array : Uint32Array)(level.count);
  MeshoptDecoder.decodeIndexBuffer(new Uint8Array(data.buffer), data.length, level.componentBytes,
    lod.payload.subarray(level.offset, level.offset + level.bytes));
  return data;
}

function compactLocal(source, stride, streams) {
  const vertexCount = source.length / stride, remap = new Int32Array(vertexCount).fill(-1);
  const packed = Buffer.allocUnsafe(source.length);
  let next = 0;
  const mapped = streams.map(({ indices }) => {
    const result = new Uint32Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
      const vertex = indices[i];
      if (vertex >= vertexCount) throw Error("Invalid city vertex reference.");
      if (remap[vertex] === -1) {
        remap[vertex] = next++;
        source.copy(packed, remap[vertex] * stride, vertex * stride, (vertex + 1) * stride);
      }
      result[i] = remap[vertex];
    }
    return result;
  });
  const indices = mapped.map((remapped, index) => {
    const { compress } = streams[index];
    const componentBytes = (compress ? next > 65536 : remapped.some(value => value > 65535)) ? 4 : 2;
    const data = componentBytes === 2 ? Uint16Array.from(remapped) : remapped;
    const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    return { componentBytes, bytes: compress ? MeshoptEncoder.encodeIndexBuffer(bytes, data.length, componentBytes) : bytes };
  });
  return { vertices: packed.subarray(0, next * stride), indices };
}

/** Promote bounded, authored index LODs and compact their shared vertex streams.
 * Every remaining distance level is carried onto the compacted vertices. */
export async function mobileGeometry(json, lod, read, budget, cli) {
  if (!cli) {
    await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);
    return geometry(json, lod, read, budget, compactLocal);
  }
  await MeshoptDecoder.ready;
  let native;
  const compact = (...args) => (native ??= nativeGeometryLane(cli, "compact-delivery")).compact(...args);
  try {
    const result = await geometry(json, lod, read, budget, compact);
    await native?.close();
    return result;
  } catch (error) {
    await native?.close(true);
    throw error;
  }
}

async function geometry(json, lod, read, budget, compact) {
  const groups = new Map(), references = new Map(), triangleIndices = new Map(), byView = new Map();
  const sparseViews = new Set();
  const countUse = (map, id) => map.set(id, (map.get(id) ?? 0) + 1);
  const replacement = new Map(), lods = new Map();
  const records = new Map((lod?.manifest.primitives ?? []).map(record => [record.mesh + "/" + record.primitive, record]));
  for (const [index, accessor] of json.accessors.entries()) {
    if (!byView.has(accessor.bufferView)) byView.set(accessor.bufferView, []);
    byView.get(accessor.bufferView).push(index);
    if (accessor.sparse) {
      sparseViews.add(accessor.sparse.indices.bufferView);
      sparseViews.add(accessor.sparse.values.bufferView);
    }
  }
  const recorded = [];
  for (const [mesh, { primitives }] of json.meshes.entries()) for (const [index, primitive] of primitives.entries()) {
    const record = records.get(mesh + "/" + index);
    if (record) recorded.push({ primitive, record });
    for (const attributes of [primitive.attributes, ...(primitive.targets ?? [])])
      for (const id of Object.values(attributes)) countUse(references, id);
    if (primitive.indices === undefined) continue;
    countUse(references, primitive.indices);
    if (primitive.mode !== undefined && primitive.mode !== 4) continue;
    countUse(triangleIndices, primitive.indices);
    const view = json.accessors[primitive.attributes.POSITION]?.bufferView;
    if (view === undefined) continue;
    if (!groups.has(view)) groups.set(view, []);
    groups.get(view).push({ primitive, record });
  }
  for (const node of json.nodes ?? [])
    for (const id of Object.values(node.extensions?.EXT_mesh_gpu_instancing?.attributes ?? {})) countUse(references, id);
  const oldIndexViews = new Set();
  let trianglesRemoved = 0, verticesRemoved = 0;
  for (const [viewId, group] of groups) {
    const view = json.bufferViews[viewId], stride = view.byteStride;
    if (!stride || stride % 4 || view.byteLength % stride || sparseViews.has(viewId)) continue;
    const vertexCount = view.byteLength / stride;
    const attributes = new Map();
    for (const { primitive } of group)
      for (const id of Object.values(primitive.attributes)) countUse(attributes, id);
    // Every reader of a remapped accessor must follow this view's vertex order.
    if (group.some(({ primitive }) => {
      const index = json.accessors[primitive.indices];
      return primitive.targets || references.get(primitive.indices) !== 1 || index.sparse || ![5123, 5125].includes(index.componentType);
    }) ||
        byView.get(viewId).some(id => !attributes.has(id)) || [...attributes].some(([id, uses]) => {
          const a = json.accessors[id];
          return a.bufferView !== viewId || a.count !== vertexCount || a.sparse || references.get(id) !== uses;
        })) continue;
    const selected = [];
    let changed = false;
    for (const { primitive, record } of group) {
      const accessor = json.accessors[primitive.indices];
      const matches = record && record.vertexCount === vertexCount && record.nearCount === accessor.count;
      const tier = matches ? selectMobileIndexTier(primitive, json.materials[primitive.material], record, budget) : undefined;
      if (tier && tier.count < accessor.count) {
        selected.push({ matches, indices: decodeLevel(lod, tier), errorMeters: tier.errorMeters });
        changed = true;
      } else selected.push({ matches });
    }
    if (!changed) continue;
    const near = [];
    for (const [index, { primitive }] of group.entries()) {
      const accessor = json.accessors[primitive.indices];
      near.push({ indices: selected[index].indices ?? readIndices(accessor, await read(accessor.bufferView)), compress: false });
    }
    // Distance levels were simplified independently from the original vertices,
    // so each one can reference vertices the promoted near stream does not.
    const carried = [], pending = [];
    for (const [index, { primitive, record }] of group.entries()) {
      if (!selected[index].matches) continue;
      const nearCount = near[index].indices.length, nearError = selected[index].errorMeters ?? 0;
      const entry = { vertexCount: 0, nearCount };
      for (const chain of chains) if (record[chain]) entry[chain] = record[chain].map(level => {
        if (!level.bytes || level.count >= nearCount)
          return { count: nearCount, componentBytes: level.componentBytes, errorMeters: Math.max(nearError, level.errorMeters ?? 0) };
        const carriedLevel = { count: level.count, errorMeters: level.errorMeters };
        pending.push({ level: carriedLevel, indices: decodeLevel(lod, level), compress: true });
        return carriedLevel;
      });
      carried.push({ primitive, entry });
    }
    const original = await read(viewId);
    if (original.length !== view.byteLength) throw Error("Invalid city vertex view length.");
    const { vertices: bytes, indices } = await compact(original, stride, [...near, ...pending]);
    const newCount = bytes.length / stride;
    for (const [index, { primitive }] of group.entries()) {
      const accessor = json.accessors[primitive.indices], oldView = accessor.bufferView;
      const packed = indices[index], count = near[index].indices.length;
      trianglesRemoved += (accessor.count - count) / 3;
      accessor.bufferView = json.bufferViews.length;
      accessor.byteOffset = 0;
      accessor.count = count;
      accessor.componentType = packed.componentBytes === 2 ? 5123 : 5125;
      delete accessor.min;
      delete accessor.max;
      json.bufferViews.push({ buffer: json.bufferViews[oldView].buffer, byteLength: packed.bytes.length, target: 34963 });
      replacement.set(accessor.bufferView, { bytes: packed.bytes, mode: "TRIANGLES", stride: packed.componentBytes });
      oldIndexViews.add(oldView);
    }
    for (const [index, { level }] of pending.entries()) {
      const packed = indices[index + near.length];
      level.stream = packed.bytes;
      level.componentBytes = packed.componentBytes;
    }
    for (const { primitive, entry } of carried) {
      entry.vertexCount = newCount;
      lods.set(primitive, entry);
    }
    verticesRemoved += vertexCount - newCount;
    for (const id of attributes.keys()) {
      const accessor = json.accessors[id];
      accessor.count = newCount;
      updateBounds(accessor, bytes, stride);
    }
    replacement.set(viewId, { bytes, mode: "ATTRIBUTES", stride });
  }
  // Unchanged geometry keeps its published distance streams byte for byte.
  for (const { primitive, record } of recorded) {
    if (lods.has(primitive)) continue;
    if (record.nearCount !== json.accessors[primitive.indices]?.count
        || record.vertexCount !== json.accessors[primitive.attributes.POSITION]?.count) continue;
    const entry = { vertexCount: record.vertexCount, nearCount: record.nearCount };
    for (const chain of chains) if (record[chain]) entry[chain] = record[chain].map(level => ({
      count: level.count, componentBytes: level.componentBytes, errorMeters: level.errorMeters,
      stream: level.bytes ? lod.payload.subarray(level.offset, level.offset + level.bytes) : undefined,
    }));
    lods.set(primitive, entry);
  }
  // Unchanged primitives can still use a shared old index view. Split their
  // accessors as well so the unused portions of the stream are never shipped.
  for (const old of oldIndexViews) {
    const pending = (byView.get(old) ?? []).filter(id => references.has(id) && json.accessors[id].bufferView === old);
    if (!pending.length || pending.some(id => {
      const a = json.accessors[id];
      return a.sparse || a.type !== "SCALAR" || ![5123, 5125].includes(a.componentType) || references.get(id) !== triangleIndices.get(id);
    })) continue;
    const source = await read(old);
    for (const id of pending) {
      const accessor = json.accessors[id];
      const stride = componentBytes[accessor.componentType], offset = accessor.byteOffset ?? 0;
      const bytes = source.subarray(offset, offset + accessor.count * stride);
      accessor.bufferView = json.bufferViews.length;
      accessor.byteOffset = 0;
      json.bufferViews.push({ buffer: json.bufferViews[old].buffer, byteLength: bytes.length, target: 34963 });
      replacement.set(accessor.bufferView, { bytes, mode: "TRIANGLES", stride });
    }
  }
  return { replacement, trianglesRemoved, verticesRemoved, lods };
}

/** Build membership after the atlas, visibility and vertex remaps have selected the published streams. */
export async function prepareMobilePartitions(json, lods, read, cli) {
  if (!cli) throw Error("A native geometry CLI is required to prepare spatial draw partitions.");
  let lane;
  async function accessor(id, Type) {
    const record = json.accessors[id], index = record.bufferView;
    const bytes = await read(index);
    return readGeometryAccessor(record, json.bufferViews[index], new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), Type);
  }
  try {
    for (const mesh of json.meshes) for (const part of mesh.primitives) {
      const entry = lods.get(part);
      if (!entry || !partitionEligible(part, json.materials[part.material], entry.nearCount)) continue;
      const levels = entry.detailLevels ?? [...entry.levels, ...entry.distantLevels ?? []];
      if (!levels.some(level => level.count < entry.nearCount)) continue;
      lane ??= nativeGeometryLane(cli, "partition-delivery");
      const [positions, indices] = await Promise.all([accessor(part.attributes.POSITION, Float64Array), accessor(part.indices, Uint32Array)]);
      if (positions.length !== entry.vertexCount * 3 || indices.length !== entry.nearCount) {
        throw Error("Mobile draw partition does not match the final geometry ranges.");
      }
      entry.partition = await partitionDraws(lane, positions, indices, levels);
    }
    await lane?.close();
  } catch (error) {
    await lane?.close(true);
    throw error;
  }
}

/** Address the carried distance levels by the pack's final mesh and primitive
 * positions. Call after visibility filtering and resource pruning. */
export function mobileLodSidecar(json, lods) {
  const primitives = [], payload = [];
  let offset = 0;
  for (const [mesh, { primitives: parts }] of json.meshes.entries()) for (const [primitive, part] of parts.entries()) {
    const entry = lods.get(part);
    if (!entry || !chains.some(chain => entry[chain]?.some(level => level.count < entry.nearCount))) continue;
    const record = { mesh, primitive, vertexCount: entry.vertexCount, nearCount: entry.nearCount };
    for (const chain of chains) if (entry[chain]) record[chain] = entry[chain].map(level => {
      const bytes = level.stream?.length ?? 0, placed = { offset, bytes, count: level.count,
        componentBytes: level.componentBytes, errorMeters: level.errorMeters };
      if (bytes) payload.push(level.stream);
      offset += bytes;
      return placed;
    });
    if (entry.partition) {
      record.partition = placePartition(entry.partition.record, offset);
      payload.push(entry.partition.payload);
      offset += entry.partition.payload.length;
    }
    primitives.push(record);
  }
  if (primitives.length) return { manifest: { primitives }, payload: Buffer.concat(payload, offset) };
}
