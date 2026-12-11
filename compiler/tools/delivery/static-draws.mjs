import { readGeometryAccessor } from "./geometry-accessor.mjs";
import { decalPageBatches, inspectSurfaceDecals, isSurfaceDecal, surfaceDecalSource } from "./surface-decal-batches.mjs";
import { assemblyNodeRoots } from "../../adapters/three/src/assemblyNodes.ts";
import { visitVisualNodes } from "./visual-graph.mjs";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";

const attributes = new Set(["POSITION", "NORMAL", "TEXCOORD_0", "TEXCOORD_1", "_SUPERSPEC_LIGHT_UV", "COLOR_0", "TANGENT"]);
const partIdentity = new Set(["objectId", "meshId", "meshArtifactId", "source", "collidable"]);
const components = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5126: 4 };
const widths = { VEC2: 2, VEC3: 3, VEC4: 4 };
const blend = (rgb, factor, index) => rgb ? rgb[index] * factor : factor;
const quantize = value => Math.round(value * 4) / 4;

function normalizedCenter(position, meters) {
  const { min, max } = position ?? {};
  if (min?.length !== 3 || max?.length !== 3 || min.some((low, axis) =>
    !Number.isFinite(low) || !Number.isFinite(max[axis]) || max[axis] - low > meters || max[axis] < low)) return;
  const center = min.map((low, axis) => (low + (max[axis] - low) / 2) / meters);
  if (center.every(value => Math.abs(value) < Number.MAX_SAFE_INTEGER)) return center;
}

/** Nearby faces may straddle a grid plane even inside a tiny facade bay.
 * Choose a half-cell shift per axis without increasing the culling cell size. */
function spatialGroups(parts) {
  let best;
  for (let offset = 0; offset < 8; offset++) {
    const cells = new Map();
    for (const part of parts) {
      const key = part.center.map((value, axis) => Math.floor(value + ((offset >> axis) & 1) * .5)).join(",");
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(part);
      // Occupancy can only increase. Keep the world-aligned grid on ties.
      if (best && cells.size >= best.size) break;
    }
    if (!best || cells.size < best.size) best = cells;
    if (best.size === 1) break;
  }
  return best.values();
}

function* batches(groups) {
  for (const { material, parts, spatial } of groups.values()) {
    if (parts.length < 2) continue;
    for (const batch of spatial ? spatialGroups(parts) : [parts]) {
      if (batch.length > 1) yield { material, parts: batch, spatial };
    }
  }
}

async function simplify(vertices, stride, indices, tolerance) {
  await Promise.all([MeshoptEncoder.ready, MeshoptSimplifier.ready]);
  const source = new Float32Array(vertices.buffer, vertices.byteOffset, vertices.byteLength / 4);
  const colors = Float32Array.from({ length: vertices.length / stride * 3 }, (_, i) =>
    vertices[Math.floor(i / 3) * stride + 24 + i % 3] / 255);
  const [result, error] = MeshoptSimplifier.simplifyWithAttributes(indices, source, stride / 4, colors, 3, [0.2, 0.2, 0.2],
    null, 3, tolerance, ["ErrorAbsolute"]);
  if (!result.length || error > tolerance || result.length >= indices.length) return { vertices, indices };
  const [remap, count] = MeshoptEncoder.reorderMesh(result, true, true);
  const compact = Buffer.alloc(count * stride);
  for (let vertex = 0; vertex < remap.length; vertex++) {
    if (remap[vertex] < count) vertices.copy(compact, remap[vertex] * stride, vertex * stride, (vertex + 1) * stride);
  }
  return { vertices: compact, indices: result };
}

/** Join authored attribute streams byte-for-byte. The original material and UVs still
 * sample their own textures, and each primitive retains exactly its original triangles. */
async function batchAuthored(json, parts, read, add, readAccessor) {
  const { attributes, material, extras } = parts[0].part;
  const merged = {}, streams = new Map();
  for (const [name, id] of Object.entries(attributes)) {
    if (!streams.has(id)) {
      const source = parts.map(({ part }) => json.accessors[part.attributes[name]]);
      const { type, componentType, normalized, min, max } = source[0];
      const size = components[componentType] * widths[type];
      const stride = Math.ceil(size / 4) * 4;
      const count = source.reduce((total, accessor) => total + accessor.count, 0);
      const data = Buffer.alloc(count * stride);
      let at = 0;
      for (const accessor of source) {
        const bytes = await read(accessor.bufferView);
        const sourceStride = json.bufferViews[accessor.bufferView].byteStride ?? size;
        const start = accessor.byteOffset ?? 0;
        for (let vertex = 0; vertex < accessor.count; vertex++, at += stride) {
          const offset = start + vertex * sourceStride;
          bytes.copy(data, at, offset, offset + size);
        }
      }
      const bufferView = add(data, { target: 34962, byteStride: stride }, { mode: "ATTRIBUTES", stride });
      const bounds = (values, limit, compare) => values?.map((value, i) =>
        source.reduce((bound, accessor) => compare(bound, accessor[limit][i]), value));
      streams.set(id, json.accessors.push({ bufferView, type, componentType, normalized, count,
        min: bounds(min, "min", Math.min), max: bounds(max, "max", Math.max) }) - 1);
    }
    merged[name] = streams.get(id);
  }
  const count = json.accessors[merged.POSITION].count;
  const Index = count < 65536 ? Uint16Array : Uint32Array;
  const indices = new Index(parts.reduce((total, { part }) => total + json.accessors[part.indices].count, 0));
  let start = 0, at = 0;
  for (const { part } of parts) {
    for (const index of await readAccessor(part.indices, Uint32Array)) indices[at++] = start + index;
    start += json.accessors[part.attributes.POSITION].count;
  }
  const stride = indices.BYTES_PER_ELEMENT;
  const bufferView = add(Buffer.from(indices.buffer), { target: 34963 }, { mode: "TRIANGLES", stride });
  const accessor = json.accessors.push({ bufferView, type: "SCALAR", componentType: stride === 4 ? 5125 : 5123, count: indices.length }) - 1;
  return { attributes: merged, material, extras, indices: accessor };
}

/** Merge opted-in static draws with compatible surface and lighting bindings. */
export async function batchStaticDraws(json, policyFor, flatMaterials, read, add, { packDecalPages = false, combined } = {}) {
  const parents = new Map();
  function groupAt(host) {
    if (!parents.has(host)) parents.set(host, new Map());
    return parents.get(host);
  }
  const animated = new Set(json.animations?.flatMap(animation => animation.channels.map(channel => channel.target.node)));
  const joints = new Set(json.skins?.flatMap(skin => [...skin.joints, skin.skeleton]));
  const references = new Map([...assemblyNodeRoots(json)].map(id => [id, 1]));
  for (const ids of [...json.scenes.map(scene => scene.nodes), ...json.nodes.map(node => node.children),
    ...json.nodes.map(node => node.extensions?.MSFT_lod?.ids)]) {
    for (const id of ids ?? []) references.set(id, (references.get(id) ?? 0) + 1);
  }
  const wrapperParents = new Map(), sourceParents = new Map();
  const decals = json.nodes.some(node => node.extras?.objectId && policyFor(node.extras.objectId).batchSurfaceDecals)
    ? inspectSurfaceDecals(json, policyFor) : undefined;
  const moving = new Set();
  visitVisualNodes(json, (node, id, parent, independentLod) => {
    const { objectId } = node.extras ?? {};
    const mesh = json.meshes[node.mesh];
    const { batchStatic, batchSpatialMeters, batchTransparent, surface, surfaceParts, triangleFraction = 1, simplifyErrorMeters } = policyFor(objectId);
    const dynamic = moving.has(parent) || animated.has(id) || joints.has(id) || node.skin !== undefined
      || node.extras?.dynamic || node.extras?.superspecDynamicInstances;
    if (dynamic) moving.add(node);
    // Mobile pruning leaves a transform-free wrapper when a component has just
    // one rendition. It owns no switch. Its eligible draws can use the same
    // spatial cell as siblings, while authored groups and live chains stay local.
    const hint = node.extras?.worldSpecLod;
    if (parent && !dynamic && !independentLod && references.get(id) === 1 && node.children?.length
      && hint?.version === 1 && hint.distances?.length === 1 && hint.distances[0] === 0
      && Object.keys(node.extras).length === 1 && !Object.keys(node.extensions ?? {}).length
      && Object.keys(node).every(key => ["children", "name", "extras", "extensions"].includes(key))) {
      wrapperParents.set(node, parent);
    }
    if (!parent || !objectId || !batchStatic || !mesh || node.children?.length || dynamic
      || node.matrix || node.translation || node.rotation || node.scale || node.extensions || node.weights
      || references.get(id) !== 1) return;
    sourceParents.set(id, parent);
    for (const part of mesh.primitives) {
      const material = json.materials[part.material];
      const transparent = material?.alphaMode === "BLEND";
      if (!material || part.extensions || part.targets || (part.mode ?? 4) !== 4 || part.indices === undefined || part.attributes.NORMAL === undefined
        || !Object.keys(part.attributes).every(key => attributes.has(key))) continue;
      if (isSurfaceDecal(node, material) && (!decals?.marks.get(node)?.has(part) || flatMaterials.has(part.material))) continue;
      if (!flatMaterials.has(part.material)) {
        if (surface === "flat" && !surfaceParts) continue;
        const candidate = decals?.marks.get(node)?.get(part);
        const decal = candidate && batchSpatialMeters && triangleFraction === 1 && !simplifyErrorMeters
          && !node.extras.collidable && part.attributes.TEXCOORD_0 !== undefined
          && !Object.entries(part.attributes).some(([name, id]) => name !== "TEXCOORD_0" && id === part.attributes.TEXCOORD_0)
          && surfaceDecalSource(json, candidate, packDecalPages);
        if (candidate && !decal) continue;
        if (!Object.keys(node.extras).every(key => partIdentity.has(key) || decal && key === "worldSpecSurfaceDecal")
          || material.alphaMode && material.alphaMode !== "OPAQUE" && !decal || material.extensions ||
            material.extras?.materialSpec?.wgsl || material.extras?.materialSpec?.wgslLive) continue;
        const layout = Object.entries(part.attributes).map(([name, index], _, all) => {
          const { componentType, type, normalized, sparse, min, max, bufferView } = json.accessors[index];
          return sparse || bufferView === undefined || !components[componentType] || !widths[type] ? null
            : [name, componentType, type, normalized, !!min, !!max, all.findIndex(([, id]) => id === index)];
        });
        if (layout.includes(null) || json.accessors[part.indices].sparse) continue;
        // Each retained LOD level keeps its own parts and visibility.
        const center = batchSpatialMeters && (decal || !independentLod) && triangleFraction === 1 && !material.extras?.materialSpec?.live
          && normalizedCenter(json.accessors[part.attributes.POSITION], batchSpatialMeters);
        if (decal && !center) continue;
        const groups = groupAt(!decal && center && wrapperParents.has(parent) ? wrapperParents.get(parent) : parent);
        const key = JSON.stringify([center ? [batchSpatialMeters] : objectId, node.extras.collidable,
          decal ? ["decal", decal.key] : part.material, mesh.extras, part.extras, layout]);
        if (!groups.has(key)) groups.set(key, { parts: [], spatial: Boolean(center) });
        groups.get(key).parts.push({ id, part, center, decal });
        continue;
      }
      if (transparent && !batchTransparent || material.emissiveTexture || material.extensions) continue;
      const { baseColorFactor = [1, 1, 1, 1], roughnessFactor = 1, metallicFactor = 1 } = material.pbrMetallicRoughness;
      if (!transparent && baseColorFactor[3] !== 1) continue;
      const pbr = { roughnessFactor: quantize(roughnessFactor), metallicFactor: quantize(metallicFactor),
        ...(transparent && { baseColorFactor: [1, 1, 1, baseColorFactor[3]] }) };
      const { name, ...properties } = material;
      const shared = { ...properties, alphaMode: transparent ? "BLEND" : "OPAQUE", pbrMetallicRoughness: pbr };
      // Cross-placement source ranges require the original triangle order.
      // Keep blended draws independently sortable and preserve private bindings.
      const a = part.attributes;
      const center = batchSpatialMeters && !independentLod && triangleFraction === 1 && !simplifyErrorMeters
        && (material.alphaMode ?? "OPAQUE") === "OPAQUE" && Object.keys(node.extras).every(key => partIdentity.has(key))
        && a._SUPERSPEC_LIGHT_UV === a.TEXCOORD_1
        && !Object.values(a).some(index => json.accessors[index].sparse) && !json.accessors[part.indices].sparse
        && normalizedCenter(json.accessors[a.POSITION], batchSpatialMeters);
      const key = JSON.stringify(["flat", center ? [batchSpatialMeters] : objectId, node.extras.collidable, shared, mesh.extras, part.extras, a.TEXCOORD_1 !== undefined]);
      const groups = groupAt(center && wrapperParents.has(parent) ? wrapperParents.get(parent) : parent);
      if (!groups.has(key)) groups.set(key, { material: shared, parts: [], spatial: Boolean(center) });
      groups.get(key).parts.push({ id, part, baseColorFactor, center });
    }
  });

  async function readAccessor(id, Type = Float32Array) {
    if (id === undefined) return undefined;
    const spec = json.accessors[id], view = json.bufferViews[spec.bufferView];
    const bytes = await read(spec.bufferView);
    return readGeometryAccessor(spec, view, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), Type);
  }

  let batchedDraws = 0, simplifiedTriangles = 0;
  const flatFinishes = new Map();
  const consumed = new Map(), changedParents = new Set();
  for (const [parent, groups] of parents) {
    const created = [];
    const create = (parts, primitive, spatial = false) => {
      for (const { id, part } of parts) {
        if (!consumed.has(id)) consumed.set(id, new Set());
        consumed.get(id).add(part);
        changedParents.add(sourceParents.get(id));
      }
      const firstNode = json.nodes[parts[0].id];
      const mesh = json.meshes.push({ extras: json.meshes[firstNode.mesh].extras, primitives: [primitive] }) - 1;
      const name = `${firstNode.name}/batch/${mesh}`;
      const extras = { ...firstNode.extras, meshId: name };
      delete extras.meshArtifactId;
      if (spatial && parts.some(({ id }) => json.nodes[id].extras.objectId !== extras.objectId)) {
        let endTriangle = 0;
        extras.objectId = name;
        delete extras.source;
        extras.worldSpecStaticBatch = { version: 1, sources: parts.map(({ id, part }) => {
          endTriangle += json.accessors[part.indices].count / 3;
          return { objectId: json.nodes[id].extras.objectId, endTriangle };
        }) };
      }
      created.push(json.nodes.push({ name, mesh, extras }) - 1);
      // A later stage that knows the sources by mesh finds them in this draw.
      combined?.set(created.at(-1), [...new Set(parts.map(({ id }) => json.nodes[id].extras.meshId).filter(Boolean))]);
      batchedDraws += parts.length - 1;
    };
    for (const { material, parts, spatial } of batches(groups)) {
      if (parts[0].decal) {
        for (const group of await decalPageBatches(json, parts, read, add, readAccessor, decals)) {
          create(group.original, await batchAuthored(json, group.remapped, read, add, readAccessor), spatial);
          for (const member of group.original) member.decal.record.batched = true;
          decals.report.batchedSources += group.original.length;
          decals.report.resultingDraws++;
        }
        continue;
      }
      if (!material) {
        create(parts, await batchAuthored(json, parts, read, add, readAccessor), spatial);
        continue;
      }
      const first = parts[0], firstNode = json.nodes[first.id];
      const vertexCount = parts.reduce((count, { part }) => count + json.accessors[part.attributes.POSITION].count, 0);
      const indexCount = parts.reduce((count, { part }) => count + json.accessors[part.indices].count, 0);
      const lightUv = first.part.attributes.TEXCOORD_1 !== undefined;
      const stride = lightUv ? 36 : 28;
      const interleaved = Buffer.alloc(vertexCount * stride);
      const indices = new Uint32Array(indexCount);
      let vertexOffset = 0, indexOffset = 0;
      for (const { part, baseColorFactor } of parts) {
        const attrs = part.attributes;
        const [position, normal, color, light, triangles] = await Promise.all([
          readAccessor(attrs.POSITION), readAccessor(attrs.NORMAL), readAccessor(attrs.COLOR_0),
          readAccessor(attrs.TEXCOORD_1), readAccessor(part.indices, Uint32Array),
        ]);
        const count = position.length / 3, channels = (color?.length ?? 0) / count;
        for (let vertex = 0; vertex < count; vertex++) {
          const byte = (vertexOffset + vertex) * stride;
          for (let channel = 0; channel < 3; channel++) {
            const value = position[vertex * 3 + channel];
            interleaved.writeFloatLE(value, byte + 4 * channel);
            interleaved.writeFloatLE(normal[vertex * 3 + channel], byte + 12 + 4 * channel);
            const pigment = blend(color, baseColorFactor[channel], vertex * channels + channel);
            interleaved[byte + 24 + channel] = Math.round(Math.max(0, Math.min(1, pigment)) * 255);
          }
          interleaved[byte + 27] = material.alphaMode === "BLEND" && channels === 4
            ? Math.round(Math.max(0, Math.min(1, color[vertex * 4 + 3])) * 255) : 255;
          if (lightUv) for (let channel = 0; channel < 2; channel++)
            interleaved.writeFloatLE(light[2 * vertex + channel], byte + 28 + 4 * channel);
        }
        for (const index of triangles) indices[indexOffset++] = index + vertexOffset;
        vertexOffset += count;
      }
      const policy = policyFor(firstNode.extras.objectId);
      const tolerance = policy.triangleFraction === undefined && policy.simplifyErrorMeters;
      const packed = tolerance && !lightUv && material.alphaMode !== "BLEND" ? await simplify(interleaved, stride, indices, tolerance) : { vertices: interleaved, indices };
      const packedVertices = packed.vertices.length / stride;
      const packedIndices = packedVertices < 65536 ? Uint16Array.from(packed.indices) : packed.indices;
      simplifiedTriangles += (indices.length - packedIndices.length) / 3;
      const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < packed.vertices.length; i += stride) for (let channel = 0; channel < 3; channel++) {
        const value = packed.vertices.readFloatLE(i + 4 * channel);
        min[channel] = Math.min(min[channel], value);
        max[channel] = Math.max(max[channel], value);
      }
      const data = add(packed.vertices, { target: 34962, byteStride: stride }, { mode: "ATTRIBUTES", stride });
      const indexStride = packedIndices.BYTES_PER_ELEMENT;
      const indexView = add(Buffer.from(packedIndices.buffer), { target: 34963 }, { mode: "TRIANGLES", stride: indexStride });
      const accessor = (type, componentType, byteOffset, extras) => json.accessors.push({
        bufferView: data, type, componentType, count: packedVertices, byteOffset, ...extras,
      }) - 1;
      const position = accessor("VEC3", 5126, 0, { min, max });
      const normal = accessor("VEC3", 5126, 12);
      const color = accessor(material.alphaMode === "BLEND" ? "VEC4" : "VEC3", 5121, 24, { normalized: true });
      const uv = lightUv ? accessor("VEC2", 5126, 28) : undefined;
      // Owners with the same flat finish share one material, so later grouping can join them.
      const finish = JSON.stringify(material);
      if (!flatFinishes.has(finish)) flatFinishes.set(finish, json.materials.push({ ...material, name: `flat/${flatFinishes.size}` }) - 1);
      const materialId = flatFinishes.get(finish);
      const index = json.accessors.push({ bufferView: indexView, type: "SCALAR", componentType: indexStride === 4 ? 5125 : 5123, count: packedIndices.length }) - 1;
      create(parts, { material: materialId, indices: index, extras: first.part.extras,
        attributes: { POSITION: position, NORMAL: normal, COLOR_0: color, ...(lightUv && { TEXCOORD_1: uv, _SUPERSPEC_LIGHT_UV: uv }) } }, spatial);
    }
    if (created.length) {
      const key = Array.isArray(parent.children) ? "children" : "nodes";
      parent[key] = parent[key].concat(created);
    }
  }
  for (const parent of changedParents) {
    const key = Array.isArray(parent.children) ? "children" : "nodes";
    parent[key] = parent[key].filter(id => {
      if (!consumed.has(id)) return true;
      const node = json.nodes[id], mesh = json.meshes[node.mesh];
      const primitives = mesh.primitives.filter(part => !consumed.get(id).has(part));
      if (!primitives.length) return false;
      node.mesh = json.meshes.push({ ...mesh, primitives }) - 1;
      return true;
    });
    // An empty node is legal glTF. An explicitly empty children array is not.
    if (key === "children" && !parent.children.length) delete parent.children;
  }
  if (decals) {
    const report = decals.report;
    for (const parts of decals.marks.values()) for (const info of parts.values()) {
      if (info.batched) continue;
      const reason = info.pendingReason ?? "incompatible-or-singleton";
      report.rejected[reason] = (report.rejected[reason] ?? 0) + 1;
    }
    report.beforePrimitives = report.candidates;
    report.afterPrimitives = report.candidates - report.batchedSources + report.resultingDraws;
  }
  return { batchedDraws, simplifiedTriangles, ...(decals && { surfaceDecals: decals.report }) };
}
