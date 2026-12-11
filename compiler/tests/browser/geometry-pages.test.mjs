import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { entryBytes, readCityEntry } from "../../tools/world-delivery/city-data-textures.mjs";
import { GeometryPageResidency, geometryPageResidency, registerGeometryPages } from "../../adapters/three/src/geometryPages.ts";
import { publishGeometryPages } from "../../tools/world-delivery/geometry-pages.mjs";

globalThis.ProgressEvent ??= class extends Event { constructor(type, init) { super(type); Object.assign(this, init); } };

test("camera movement reuses fixed region and placement bounds, including rotated root transforms", t => {
  const root = new THREE.Group(), mesh = new THREE.Mesh(new THREE.BoxGeometry());
  root.add(mesh);
  const box = new THREE.Box3(new THREE.Vector3(-.5, -.5, -.5), new THREE.Vector3(.5, .5, .5));
  const placement = { mesh, group: { levels: [{ mesh: 0 }] }, node: 0, coarse: mesh.geometry,
    box, world: new THREE.Box3(), requested: 0, selected: 0, desired: 0, allowed: 0 };
  const tree = { min: [-2,-2,-2], max: [2,2,2], nodes: [0] };
  const pages = new GeometryPageResidency({ root, tree, placements: [placement] });
  t.after(() => { pages.dispose(); mesh.geometry.dispose(); mesh.material.dispose(); });
  const transforms = t.mock.method(THREE.Box3.prototype, "applyMatrix4");
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 100);
  const frame = (fixed = true) => {
    root.updateMatrixWorld(); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    pages.frame(camera, 720, fixed);
  };
  camera.position.z = 5;
  frame();
  const initial = transforms.mock.callCount();
  assert.equal(initial, 2);
  camera.position.x = 1; frame();
  assert.equal(transforms.mock.callCount(), initial);
  root.position.x = 1; root.rotation.z = Math.PI / 2; mesh.position.x = .5; frame();
  assert.equal(transforms.mock.callCount(), initial + 2);
  assert.ok(placement.world.getCenter(new THREE.Vector3()).distanceTo(new THREE.Vector3(1, .5, 0)) < 1e-6);
  mesh.position.x = 1; frame(false);
  assert.equal(transforms.mock.callCount(), initial + 3);
  assert.ok(placement.world.getCenter(new THREE.Vector3()).distanceTo(new THREE.Vector3(1, 1, 0)) < 1e-6);
});

function grid() {
  const side = 33, positions = [], normals = [], uv = [], ix = [];
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    positions.push(x / (side - 1), y / (side - 1), 0); normals.push(0, 0, 1); uv.push(x / (side - 1), y / (side - 1));
    if (x && y) {
      const a = y * side + x;
      ix.push(a - side - 1, a - side, a, a - side - 1, a, a - 1);
    }
  }
  const bytes = [], bufferViews = [], accessors = []; let offset = 0;
  function attribute(data, type, width, bounds) {
    const values = type === "SCALAR" ? Uint16Array.from(data) : Float32Array.from(data);
    const buf = Buffer.from(values.buffer);
    const bufferView = bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.length }) - 1;
    bytes.push(buf); offset += buf.length;
    return accessors.push({
      bufferView,
      count: data.length / width,
      componentType: values.BYTES_PER_ELEMENT === 2 ? 5123 : 5126,
      type,
      ...bounds
    }) - 1;
  }
  const prim = {
    attributes: {
      POSITION: attribute(positions, "VEC3", 3, { min: [0, 0, 0], max: [1, 1, 0] }),
      NORMAL: attribute(normals, "VEC3", 3),
      TEXCOORD_0: attribute(uv, "VEC2", 2)
    },
    indices: attribute(ix, "SCALAR", 1)
  };
  const other = structuredClone(prim);
  other.attributes.TEXCOORD_0 = attribute(uv.map((x, i) => i % 2 === 0 ? 1 - x : x), "VEC2", 2);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2], extras: { worldSpec: true } }],
    nodes: [
      { mesh: 0, name: "near" },
      { mesh: 0, name: "rotated", translation: [14, 2, 0], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] },
      { mesh: 1, name: "remote", translation: [80, 0, 0] }
    ],
    meshes: [{ primitives: [prim] }, { primitives: [other] }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: offset }]
  };
  const payload = Buffer.concat(bytes), header = Buffer.alloc(8); header.writeUInt32LE(payload.length); header.write("BIN\0", 4);
  return entryBytes(json, Buffer.concat([header, payload]));
}

test("ordinary glTF retains full geometry; world renderer streams the visible placement and retains canonical shadows", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ss-geometry-pages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "scene.glb");
  await writeFile(path, grid());
  const report = await publishGeometryPages(path);
  assert.equal(report.geometries, 2);
  assert.equal(report.placements, 3);
  const bytes = await readFile(path), { json } = readCityEntry(bytes), group = json.scenes[0].extras.worldSpecGeometryPages.groups[0];
  assert.equal(json.nodes[0].mesh, 0);
  assert.ok(group.overview);
  const remoteGroup = json.scenes[0].extras.worldSpecGeometryPages.groups.find(g => g.nodes.includes(2));
  function uvUri(mesh) {
    const primitive = json.meshes[mesh].primitives[0];
    return json.buffers[json.bufferViews[json.accessors[primitive.attributes.TEXCOORD_0].bufferView].buffer].uri;
  }
  const baseUri = uvUri(group.levels.at(-1).mesh);
  const remoteBase = uvUri(remoteGroup.levels.at(-1).mesh);
  const remoteNear = uvUri(remoteGroup.levels[0].mesh);
  assert.notEqual(baseUri, remoteBase);
  const p = json.meshes[0].primitives[0];
  const nearUv = json.buffers[json.bufferViews[json.accessors[p.attributes.TEXCOORD_0].bufferView].buffer].uri;
  assert.match(nearUv, /^geometry-pages\//);
  const requests = [];
  let fail = false;
  const server = createServer(async (req, res) => {
    requests.push(req.url.slice(1));
    if (fail && req.url === "/" + nearUv) { res.writeHead(503).end(); return; }
    try { res.end(await readFile(join(dir, req.url.slice(1)))); } catch { res.writeHead(404).end(); }
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
  const url = "http://127.0.0.1:" + server.address().port + "/";
  const make = async (stream) => {
    const loader = new GLTFLoader(); if (stream) registerGeometryPages(loader);
    return loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), url);
  };
  const scene = await make(true), near = scene.scene.getObjectByName("near"), far = scene.scene.getObjectByName("rotated");
  const coarse = near.geometry.index.count;
  assert.ok(coarse < 6144); assert.equal(requests.includes(nearUv), false); assert.equal(requests.includes(baseUri), false);
  const stream = geometryPageResidency(scene);
  stream.prepareWebGpuLayouts();
  far.castShadow = true; await stream.prepareShadows(true);
  t.after(() => stream.dispose());
  const vertexLayout = geometry => Object.entries(geometry.attributes).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, a]) => [name, a.itemSize, a.array.constructor.name, a.normalized, !!a.isInterleavedBufferAttribute]);
  const initialLayout = vertexLayout(near.geometry);
  const overviewPosition = near.geometry.getAttribute("position");
  assert.ok(overviewPosition instanceof THREE.BufferAttribute);
  assert.deepEqual([overviewPosition.getX(1), overviewPosition.getY(1), overviewPosition.getZ(1)],
    [1 / 32, 0, 0]);
  function frame(x, y, z) {
    const c = new THREE.PerspectiveCamera(60, 1, .0001, 1000);
    c.position.set(x, y, z); c.lookAt(x, y, 0); c.updateMatrixWorld();
    stream.frame(c, 1080);
  }
  frame(.5, .5, .0004); await stream.settle();
  assert.equal(near.geometry.index.count, 6144); assert.equal(far.geometry.index.count, coarse);
  const debug = new Map();
  stream.visitLods((mesh, level) => debug.set(mesh, level));
  assert.equal(debug.get(near), 0);
  assert.equal(debug.get(far), "overview");
  assert.deepEqual(vertexLayout(near.geometry), initialLayout, "WebGPU promotions reuse the same vertex layout");
  assert.ok(near.geometry.index.array instanceof Uint32Array);
  const expandedBytes = [group.levels[0], group.levels.at(-1)].reduce((sum, { mesh }) => {
    const primitive = json.meshes[mesh].primitives[0];
    const vertices = json.accessors[primitive.attributes.POSITION].count;
    const indices = json.accessors[primitive.indices].count;
    return sum + 4 * (vertices * (3 + 3 + 2) + indices);
  }, 0);
  assert.equal(stream.stats().residentBytes - stream.stats().baselineBytes, expandedBytes);
  stream.setLodPolicy({ mode: "distance", distances: [0, .0002] });
  frame(.5, .5, .0004); await stream.settle();
  assert.equal(stream.inspect(near).resident, 1, "metric policy overrides generated pixel-error thresholds");
  stream.setLodPolicy(undefined);
  frame(.5, .5, .0004); await stream.settle();
  assert.equal(requests.filter(uri => uri === nearUv).length, 1);
  assert.ok(requests.indexOf(baseUri) >= 0 && requests.indexOf(baseUri) < requests.indexOf(nearUv));
  assert.equal(requests.includes(remoteBase), false); assert.equal(requests.includes(remoteNear), false);
  assert.ok(stream.stats().candidatePlacements < 3);
  stream.restoreCanonical(); assert.equal(far.geometry.index.count, 6144); stream.restoreView();
  assert.equal(far.geometry.index.count, coarse);
  frame(13.5, 2.5, .0004); await stream.settle();
  assert.equal(far.geometry.index.count, 6144); assert.equal(near.geometry.index.count, coarse);
  assert.equal(requests.filter(uri => uri === nearUv).length, 1);
  for (let i = 0; i < 35; i++)frame(120, 120, 6);
  fail = true; frame(.5, .5, .0004); await assert.rejects(stream.settle(), /Failed to load buffer/);
  assert.equal(near.geometry.index.count, coarse);
  fail = false; frame(120, 120, 6); frame(.5, .5, .0004); await stream.settle();
  assert.equal(near.geometry.index.count, 6144);
  frame(80.5, .5, .0004); await stream.settle();
  assert.ok(requests.includes(remoteBase)); assert.ok(requests.includes(remoteNear));
  const full = await make(false);
  assert.equal(full.scene.getObjectByName("near").geometry.index.count, 6144);
  assert.ok(group.levels.length >= 2);
});

test("a scene loaded upfront fetches every mesh level before the first frame and keeps it", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ss-geometry-upfront-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "scene.glb");
  await writeFile(path, grid());
  await publishGeometryPages(path);
  const bytes = await readFile(path);
  const requests = [];
  const server = createServer(async (req, res) => {
    requests.push(req.url.slice(1));
    try { res.end(await readFile(join(dir, req.url.slice(1)))); } catch { res.writeHead(404).end(); }
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
  const loader = new GLTFLoader(); registerGeometryPages(loader);
  const scene = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    "http://127.0.0.1:" + server.address().port + "/");
  const near = scene.scene.getObjectByName("near"), far = scene.scene.getObjectByName("rotated");
  const coarse = near.geometry.index.count;
  // A budget too small for any page: the same scene streamed could not show its near level.
  const stream = geometryPageResidency(scene, undefined, 0, false, 1e-6);
  t.after(() => stream.dispose());
  await stream.preload();
  const loaded = requests.length, held = stream.stats().residentBytes;
  assert.ok(loaded > 0);
  function frame(x, y, z) {
    const c = new THREE.PerspectiveCamera(60, 1, .0001, 1000);
    c.position.set(x, y, z); c.lookAt(x, y, 0); c.updateMatrixWorld();
    stream.frame(c, 1080);
  }
  frame(.5, .5, .0004);
  assert.ok(near.geometry.index.count > coarse, "the near level shows in the frame that asks for it");
  frame(13.5, 2.5, .0004);
  assert.ok(far.geometry.index.count > coarse);
  for (let i = 0; i < 40; i++) frame(120, 120, 6);
  frame(80.5, .5, .0004); frame(.5, .5, .0004);
  assert.ok(near.geometry.index.count > coarse, "levels out of view for many frames stay in memory");
  await stream.settle();
  assert.equal(requests.length, loaded, "camera movement requests nothing more");
  assert.equal(stream.stats().residentBytes, held);
  assert.equal(stream.stats().warning, undefined);
});

test("a published geometry ceiling is applied once and becomes the portable glTF level", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ss-geometry-cap-")); t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "scene.glb"); await writeFile(path, grid());
  await publishGeometryPages(path, { meshLevelOffset: 1, preset: "low" });
  const { json } = readCityEntry(await readFile(path)), g = json.scenes[0].extras.worldSpecGeometryPages.groups[0];
  assert.equal(g.offset, 1);
  assert.equal(g.levels[0].mesh, json.nodes[0].mesh);
  assert.ok(json.accessors[json.meshes[json.nodes[0].mesh].primitives[0].indices].count < 6144);
});
test("regional and near geometry decode from a meshopt delivery with shared compressed buffers", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ss-geometry-meshopt-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { MeshoptEncoder } = await import("meshoptimizer");
  const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
  await MeshoptEncoder.ready;
  const { json, tail } = readCityEntry(grid()), packed = [];
  let offset = 0;
  for (const [i, v] of json.bufferViews.entries()) {
    const a = json.accessors.find(a => a.bufferView === i), stride = v.byteLength / a.count;
    const bytes = tail.subarray(8 + (v.byteOffset ?? 0), 8 + (v.byteOffset ?? 0) + v.byteLength);
    const mode = a.type === "SCALAR" ? "TRIANGLES" : "ATTRIBUTES";
    const compressed = MeshoptEncoder.encodeGltfBuffer(bytes, a.count, stride, mode);
    v.extensions = {
      EXT_meshopt_compression: { buffer: 1, byteOffset: offset, byteLength: compressed.length, count: a.count, byteStride: stride, mode }
    };
    offset += compressed.length; packed.push(compressed);
  }
  json.extensionsUsed = ["EXT_meshopt_compression"];
  json.buffers[0].uri = "original.bin"; json.buffers.push({ uri: "mobile.bin", byteLength: offset });
  const path = join(dir, "scene.glb");
  await Promise.all([writeFile(join(dir, "original.bin"), tail.subarray(8)), writeFile(join(dir, "mobile.bin"), Buffer.concat(packed)),
  writeFile(path, entryBytes(json, Buffer.alloc(0)))]);
  const report = await publishGeometryPages(path);
  assert.ok(report.placements >= 2);
  const bytes = await readFile(path);
  const server = createServer(async (req, res) => {
    try { res.end(await readFile(join(dir, req.url.slice(1)))); } catch { res.writeHead(404).end(); }
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  registerGeometryPages(loader);
  const scene = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
    "http://127.0.0.1:" + server.address().port + "/");
  const streaming = geometryPageResidency(scene);
  const camera = new THREE.PerspectiveCamera(60, 1, .0001, 1000);
  camera.position.set(.5, .5, .0004); camera.lookAt(.5, .5, 0); camera.updateMatrixWorld();
  streaming.frame(camera, 1080);
  await streaming.settle();
  const near = scene.scene.getObjectByName("near");
  assert.equal(near.geometry.index.count, 6144);
  assert.equal(near.geometry.getAttribute("uv").getX(32), 1);
  streaming.dispose();
});

test("publishing a reduced authored chain applies its default ceiling once and honors an explicit project selection", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ss-geometry-authored-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { selectEntityLevels } = await import("../../tools/delivery/profiled-visual.mjs");
  const document = () => {
    const { json, tail } = readCityEntry(grid());
    json.scenes[0].nodes = [0];
    json.nodes = [
      {
        mesh: 0,
        name: "source",
        extras: { objectId: "part", worldSpecLod: { version: 1, distances: [0, 12, 50] } },
        extensions: { MSFT_lod: { ids: [1, 2] } }
      },
      { mesh: 1, name: "middle", extras: { objectId: "part" } },
      { mesh: 2, name: "far", extras: { objectId: "part" } }
    ];
    json.meshes.push(structuredClone(json.meshes[1]));
    return { json, tail };
  };
  for (const [name, policy, expected] of [
    ["new", undefined, [1, 2]], ["packed", { automaticGeometry: true, geometryLevelOffset: { skip: 1, keepAtLeast: 1 } }, [1, 2]],
    ["project", { geometryLevels: [0, 2] }, [0, 2]]
  ]) {
    const { json, tail } = document();
    if (policy) selectEntityLevels(json, () => policy);
    const path = join(dir, name + ".glb");
    await writeFile(path, entryBytes(json, tail));
    await publishGeometryPages(path, { meshLevelOffset: 1 });
    const { json: result } = readCityEntry(await readFile(path));
    const near = result.nodes[result.scenes[0].nodes[0]];
    assert.deepEqual(near.extras.worldSpecGeometrySourceLevels, expected);
    assert.equal(near.mesh, expected[0]);
    assert.equal(near.extensions.MSFT_lod.ids.length, 1);
  }
});

test("a project distance policy survives publication of a single-level world without any mesh pages", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ss-geometry-policy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "scene.glb");
  const { json, tail } = readCityEntry(grid());
  json.scenes[0].nodes = [0];
  json.accessors[json.meshes[0].primitives[0].indices].count = 3;
  await writeFile(path, entryBytes(json, tail));
  const lodPolicy = { mode: "distance", distances: [0, 10, 30] };
  await publishGeometryPages(path, { lodPolicy });
  const first = await readFile(path);
  const extras = readCityEntry(first).json.scenes[0].extras;
  assert.deepEqual(extras.worldSpecLodPolicy, lodPolicy);
  assert.equal(extras.worldSpecGeometryPages, undefined);
  await publishGeometryPages(path, { lodPolicy });
  assert.deepEqual(await readFile(path), first);
});
