// Append each requested distance rendition for every static source scene. Existing scene, material,
// animation-phase and texture indices stay stable across ItemSpec renditions.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { MeshoptSimplifier } from "meshoptimizer";
import { readCityEntry, entryBytes } from "../world-delivery/city-data-textures.mjs";
import { readGeometryAccessor } from "./geometry-accessor.mjs";
import { writeImmutable } from "./immutable-file.mjs";

const [source, output, fractionText, errorText, mode, ...rest] = process.argv.slice(2);
const fractions = (fractionText ?? "").split(",").map(Number);
const errors = (errorText ?? "").split(",").map(Number);
if (!source || !output || resolve(source) === resolve(output) || rest.length || (mode && !["--geometry", "--distance-only"].includes(mode))
    || fractions.length > 8 || fractions.some((f, i) => !(f > 0 && f < (i ? fractions[i - 1] : 1)))
    || (errors.length !== 1 && errors.length !== fractions.length) || errors.some(e => !(e > 0 && e <= 0.1))
    || (mode === "--distance-only" && fractions.length !== 1))
  throw Error("Expected source.glb destination.glb decreasingTriangleFractions maxRelativeErrors [--geometry | --distance-only]. Use comma-separated values for up to eight levels, or a single fraction for --distance-only.");
const { json, tail } = readCityEntry(await readFile(source));
if (json.buffers?.length !== 1 || json.buffers[0].uri || tail.toString("ascii", 4, 7) !== "BIN"
    || json.animations?.length || json.skins?.length || json.extensionsRequired?.length
    || json.images?.some(i => i.uri) || json.extras?.worldSpecAssemblyLods || json.scenes.some(s => s.extras?.worldSpecGeometryPages)
    || (mode === "--distance-only" && json.nodes?.some(node => node.extensions?.EXT_mesh_gpu_instancing))
    || json.nodes?.some(node => node.extensions?.MSFT_lod)
    || json.scenes.some(scene => scene.extras?.itemDistanceScene))
  throw Error("Expected a static, self-contained source GLB without existing distance scenes.");
await MeshoptSimplifier.ready;
const chunks = [tail.subarray(8)];
let byteLength = chunks[0].length;
const widths = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const sizes = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
function sourceRows(index) {
  const accessor = json.accessors[index], view = json.bufferViews[accessor.bufferView];
  if (!view || accessor.sparse || view.buffer !== 0 || view.extensions || !widths[accessor.type] || !sizes[accessor.componentType])
    throw Error("Expected a dense, embedded vertex stream.");
  const buffer = chunks[0].subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  const bytes = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return { accessor, view, buffer, bytes };
}
function append(bytes, target) {
  const index = json.bufferViews.length;
  json.bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length, target });
  const padding = (4 - bytes.length % 4) % 4;
  chunks.push(bytes, Buffer.alloc(padding));
  byteLength += bytes.length + padding;
  return index;
}
function numbers(index, Type) {
  const { accessor, view, bytes } = sourceRows(index);
  return readGeometryAccessor(accessor, view, bytes, Type);
}
function compact(index, used) {
  const { accessor, view, buffer } = sourceRows(index);
  const width = widths[accessor.type], rowSize = sizes[accessor.componentType] * width;
  const packed = Buffer.alloc(used.size * rowSize);
  for (const [old, next] of used) {
    const offset = (accessor.byteOffset ?? 0) + old * (view.byteStride ?? rowSize);
    buffer.copy(packed, next * rowSize, offset, offset + rowSize);
  }
  const copy = { ...accessor, count: used.size, byteOffset: 0, bufferView: append(packed, 34962) };
  // All extrema in these assets are floating-point attributes.
  if (copy.min || copy.max) {
    if (copy.componentType !== 5126) throw Error("Cannot compute integer attribute extrema.");
    const values = new Float32Array(packed.buffer, packed.byteOffset, packed.length / 4);
    copy.min = Array(width).fill(Infinity);
    copy.max = Array(width).fill(-Infinity);
    for (let i = 0; i < values.length; i++) {
      copy.min[i % width] = Math.min(copy.min[i % width], values[i]);
      copy.max[i % width] = Math.max(copy.max[i % width], values[i]);
    }
  }
  return json.accessors.push(copy) - 1;
}
function primitive(p, fraction, maxRelativeError, reduced) {
  if ((p.mode ?? 4) !== 4 || p.targets || p.extensions)
    throw Error("Expected static triangles.");
  const key = JSON.stringify([p.indices, p.attributes]);
  if (!reduced.has(key)) {
    const positions = numbers(p.attributes.POSITION, Float32Array);
    const indices = p.indices === undefined ? Uint32Array.from({ length: positions.length / 3 }, (_, i) => i)
      : numbers(p.indices, Uint32Array);
    const streams = [], weights = [];
    for (const [name, weight] of [["NORMAL", .15], ["TEXCOORD_0", .2]]) {
      const index = p.attributes[name];
      if (index === undefined) continue;
      const width = widths[json.accessors[index].type];
      streams.push({ data: numbers(index, Float32Array), width, offset: weights.length });
      weights.push(...Array(width).fill(weight));
    }
    const fields = new Float32Array(positions.length / 3 * weights.length);
    for (const { data, width, offset } of streams)
      for (let i = 0; i < data.length; i++) fields[Math.floor(i / width) * weights.length + offset + i % width] = data[i];
    const targetIndices = Math.max(3, 3 * Math.floor(indices.length * fraction / 3));
    const [simplified] = weights.length
      ? MeshoptSimplifier.simplifyWithAttributes(indices, positions, 3, fields, weights.length, weights, null, targetIndices, maxRelativeError, ["Permissive"])
      : MeshoptSimplifier.simplify(indices, positions, 3, targetIndices, maxRelativeError, ["Permissive"]);
    let geometry = { indices: p.indices, attributes: p.attributes };
    if (simplified.length && simplified.length < indices.length) {
      const used = new Map();
      const local = Uint32Array.from(simplified, i => {
        if (!used.has(i)) used.set(i, used.size);
        return used.get(i);
      });
      const indicesView = append(Buffer.from(local.buffer), 34963);
      geometry = {
        indices: json.accessors.push({ bufferView: indicesView, componentType: 5125, type: "SCALAR", count: local.length }) - 1,
        attributes: Object.fromEntries(Object.entries(p.attributes).map(([name, index]) => [name, compact(index, used)])),
      };
    }
    reduced.set(key, geometry);
  }
  return { ...p, ...reduced.get(key) };
}
const sourceMeshes = json.meshes.slice(), sourceNodes = json.nodes.slice(), sourceScenes = json.scenes.slice();
function reduceMeshes(level) {
  const cache = new Map();
  return sourceMeshes.map(mesh => ({ ...mesh, primitives: mesh.primitives.map(p =>
    primitive(p, fractions[level], errors[level] ?? errors[0], cache)) }));
}
if (mode === "--distance-only") {
  json.meshes = reduceMeshes(0);
  const used = new Map();
  function remap(index) {
    if (!used.has(index)) used.set(index, used.size);
    return used.get(index);
  }
  for (const mesh of json.meshes) for (const p of mesh.primitives) {
    if (p.indices !== undefined) p.indices = remap(p.indices);
    p.attributes = Object.fromEntries(Object.entries(p.attributes).map(([name, index]) => [name, remap(index)]));
  }
  json.accessors = [...used.keys()].map(id => ({ ...json.accessors[id] }));
  const bin = Buffer.concat(chunks), views = json.bufferViews;
  json.bufferViews = [];
  chunks.length = 0;
  byteLength = 0;
  const viewIds = new Map();
  for (const resource of [...json.accessors, ...(json.images ?? [])]) {
    const id = resource.bufferView;
    if (id === undefined) continue;
    if (!viewIds.has(id)) {
      const view = views[id], offset = view.byteOffset ?? 0;
      const next = append(bin.subarray(offset, offset + view.byteLength), view.target);
      if (view.byteStride) json.bufferViews[next].byteStride = view.byteStride;
      viewIds.set(id, next);
    }
    resource.bufferView = viewIds.get(id);
  }
} else {
  for (let level = 0; level < fractions.length; level++) {
    const meshOffset = json.meshes.length, nodeOffset = json.nodes.length;
    for (const mesh of reduceMeshes(level)) json.meshes.push(mesh);
    for (const node of sourceNodes) json.nodes.push({ ...node,
      ...(node.mesh !== undefined && { mesh: node.mesh + meshOffset }),
      ...(node.children && { children: node.children.map(i => i + nodeOffset) }),
    });
    for (const scene of sourceScenes) json.scenes.push({ ...scene,
      name: (scene.name ?? "Item") + (fractions.length === 1 ? " · distance" : " · LOD" + (level + 1)),
      nodes: (scene.nodes ?? []).map(i => i + nodeOffset), extras: { ...scene.extras, itemDistanceScene: true } });
  }
}
json.buffers[0].byteLength = byteLength;
const header = Buffer.alloc(8);
header.writeUInt32LE(byteLength);
header.write("BIN", 4);
await mkdir(dirname(output), { recursive: true });
const encoded = entryBytes(json, Buffer.concat([header, ...chunks]));
if (mode === "--geometry") {
  const stem = basename(output, extname(output)), near = json.scene ?? 0;
  const item = { format: "studiospec-geometry", version: 1, id: "import-" + stem.replace(/[^A-Za-z0-9_-]+/g, "-"),
    parameters: { modelScene: { type: "integer", role: "geometry", default: near, min: 0, max: json.scenes.length - 1 } },
    parts: [{ id: "model", generator: { kind: "glb", asset: "./" + basename(output), scene: { parameter: "modelScene" } } }],
    slots: {}, lods: fractions.map((_, level) => ({ parameters: { modelScene: near + (level + 1) * sourceScenes.length } })) };
  await writeImmutable(output, encoded);
  const path = join(dirname(output), stem + ".geometry.json");
  await writeImmutable(path, Buffer.from(JSON.stringify(item, null, 2) + "\n"));
  console.log(path);
} else {
  await writeFile(output, encoded);
}
