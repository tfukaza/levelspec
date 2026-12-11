import test from "node:test";
import assert from "node:assert/strict";
import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";
import { mobileGeometry, mobileLodSidecar, prepareMobilePartitions, selectMobileIndexTier } from "./mobile-geometry.mjs";

test("the near stream stays within one small error bound for every material and keeps protected detail", () => {
  const fine = { bytes: 10, count: 300, errorMeters: .02 };
  const cheap = { bytes: 10, count: 120, errorMeters: .035 };
  const broken = { bytes: 10, count: 30, errorMeters: .11 };
  const record = { levels: [fine, broken], detailLevels: [broken, cheap] };
  const hardware = { family: "Building atlases", surface: "Mixed surfaces with metal", recipe: "weathered-steel" };
  const budget = { nearErrorMeters: .035 };
  assert.equal(selectMobileIndexTier({}, { extras: { worldSpecSurface: hardware } }, record, budget), cheap);
  assert.equal(selectMobileIndexTier({}, { name: "Awning cloth" }, record, budget), cheap);
  assert.equal(selectMobileIndexTier({}, {}, record, { nearErrorMeters: 0 }), undefined);
  assert.equal(selectMobileIndexTier({}, { extras: { cityDetailKeep: true } }, record, budget), undefined);
  assert.equal(selectMobileIndexTier({}, { emissiveFactor: [1, 1, 1] }, record, budget), undefined);
});

test("a weed's shadowless wash takes its own bound and other blended surfaces keep every triangle", () => {
  const soft = { bytes: 10, count: 300, errorMeters: .013 }, softer = { bytes: 10, count: 90, errorMeters: .042 };
  const sparse = { bytes: 10, count: 30, errorMeters: .079 };
  const record = { levels: [soft, softer, sparse] };
  const wash = { alphaMode: "BLEND", extras: { castsShadow: false,
    worldSpecSurface: { family: "Vegetation", recipe: "Weed underpainting" } } };
  // 1.3 cm fits a 2 cm bound; 4.2 cm needs the 5 cm one; 7.9 cm fits neither.
  assert.equal(selectMobileIndexTier({}, wash, record, { nearErrorMeters: 0, washErrorMeters: .02 }), soft);
  assert.equal(selectMobileIndexTier({}, wash, record, { nearErrorMeters: .035, washErrorMeters: .05 }), softer);
  assert.equal(selectMobileIndexTier({}, wash, record, { nearErrorMeters: .035 }), undefined);
  const budget = { nearErrorMeters: .1, washErrorMeters: .1 };
  assert.equal(selectMobileIndexTier({}, { alphaMode: "BLEND" }, record, budget), undefined);
  assert.equal(selectMobileIndexTier({}, { ...wash, extras: { ...wash.extras, castsShadow: true } }, record, budget), undefined);
  assert.equal(selectMobileIndexTier({}, { ...wash, extras: { ...wash.extras, grassField: true } }, record, budget), undefined);
  assert.equal(selectMobileIndexTier({}, { ...wash, alphaMode: "MASK" }, record, budget), undefined);
  // An opaque surface is not widened by the wash bound.
  assert.equal(selectMobileIndexTier({}, {}, record, { nearErrorMeters: .02, washErrorMeters: .1 }), soft);
});

test("a compacted mobile primitive keeps its farther levels, addressed at its final position", async () => {
  await MeshoptEncoder.ready;
  const encode = indices => MeshoptEncoder.encodeIndexBuffer(new Uint8Array(Uint16Array.from(indices).buffer), indices.length, 2);
  // Six vertices; the near promotion uses 0-3, the far level reaches vertex 5.
  const promoted = encode([0, 1, 2, 0, 2, 3]), far = encode([0, 1, 5]);
  const payload = Buffer.concat([promoted, far]);
  const level = (offset, stream, count, errorMeters) => ({ offset, bytes: stream.length, count, componentBytes: 2, errorMeters });
  const lod = { payload, manifest: { primitives: [{ mesh: 1, primitive: 0, vertexCount: 6, nearCount: 9,
    levels: [level(0, promoted, 6, .03), level(promoted.length, far, 3, .3)] }] } };
  const vertices = Buffer.alloc(6 * 12), indices = Buffer.from(Uint16Array.from([0, 1, 2, 0, 2, 3, 0, 3, 4]).buffer);
  for (let vertex = 0; vertex < 6; vertex++) vertices.writeFloatLE(vertex, vertex * 12);
  const json = {
    meshes: [{ primitives: [] }, { primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{}],
    accessors: [{ bufferView: 0, componentType: 5126, type: "VEC3", count: 6 }, { bufferView: 1, componentType: 5123, type: "SCALAR", count: 9 }],
    bufferViews: [{ buffer: 0, byteLength: vertices.length, byteStride: 12, target: 34962 }, { buffer: 0, byteLength: indices.length, target: 34963 }],
  };
  const candidate = structuredClone(json), read = async view => [vertices, indices][view];
  const budget = { nearErrorMeters: .035 };
  const { lods, trianglesRemoved, verticesRemoved, replacement } = await mobileGeometry(json, lod, read, budget);
  if (process.env.SUPERSPEC_CITY_LOD_CLI) {
    const native = await mobileGeometry(candidate, lod, read, budget, process.env.SUPERSPEC_CITY_LOD_CLI);
    assert.deepEqual(candidate, json);
    assert.deepEqual([...native.replacement].map(([view, data]) => [view, Buffer.from(data.bytes)]),
      [...replacement].map(([view, data]) => [view, Buffer.from(data.bytes)]));
    const sidecar = mobileLodSidecar(candidate, native.lods);
    assert.deepEqual(sidecar, mobileLodSidecar(json, lods));
  }
  assert.deepEqual([trianglesRemoved, verticesRemoved], [1, 1]);
  // Vertex 5 survives because the far level needs it; vertex 4 does not.
  assert.deepEqual([...new Float32Array(new Uint8Array(replacement.get(0).bytes).buffer)].filter((_, i) => i % 3 === 0), [0, 1, 2, 3, 5]);
  json.meshes.shift();
  const sidecar = mobileLodSidecar(json, lods);
  const [record] = sidecar.manifest.primitives;
  assert.deepEqual([record.mesh, record.primitive, record.vertexCount, record.nearCount], [0, 0, 5, 6]);
  // The promoted stream is now the drawn geometry itself, so it carries no bytes.
  assert.deepEqual(record.levels[0], { offset: 0, bytes: 0, count: 6, componentBytes: 2, errorMeters: .03 });
  await MeshoptDecoder.ready;
  const decoded = new Uint16Array(3);
  MeshoptDecoder.decodeIndexBuffer(new Uint8Array(decoded.buffer), 3, 2, sidecar.payload.subarray(record.levels[1].offset, record.levels[1].offset + record.levels[1].bytes));
  assert.deepEqual([...decoded].sort(), [0, 1, 4]);
  assert.equal(record.levels[1].errorMeters, .3);
});

test("mobile compaction keeps shared color and index accessors in their authored vertex order", async t => {
  await MeshoptEncoder.ready;
  const colors = [[11, 12, 13], [21, 22, 23], [31, 32, 33], [41, 42, 43]];
  const vertices = Buffer.alloc(16 * colors.length);
  for (const [row, value] of colors.entries()) {
    vertices.writeFloatLE(row, row * 16);
    vertices.set(value, row * 16 + 12);
  }
  const indices = Buffer.from(Uint16Array.of(0, 1, 2, 0, 2, 3, 3, 1, 2).buffer);
  const distant = Uint16Array.of(3, 1, 2);
  const stream = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(distant.buffer), distant.length, 2);
  const level = { offset: 0, bytes: stream.length, count: distant.length, componentBytes: 2, errorMeters: .03 };
  const lod = { payload: Buffer.from(stream), manifest: { primitives: [{ mesh: 0, primitive: 0, vertexCount: 4, nearCount: 6, levels: [level] }] } };
  const document = () => ({
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{}],
    accessors: [
      { bufferView: 0, componentType: 5126, type: "VEC3", count: 4 },
      { bufferView: 0, byteOffset: 12, componentType: 5121, normalized: true, type: "VEC3", count: 4 },
      { bufferView: 1, componentType: 5123, type: "SCALAR", count: 6 },
      { bufferView: 2, componentType: 5126, type: "VEC3", count: 4 },
      { bufferView: 1, byteOffset: 12, componentType: 5123, type: "SCALAR", count: 3 },
    ],
    bufferViews: [{ buffer: 0, byteLength: vertices.length, byteStride: 16 }, { buffer: 0, byteLength: indices.length },
      { buffer: 0, byteLength: 48, byteStride: 12 }],
  });
  const addPrimitive = (json, primitive) => json.meshes.push({ primitives: [{ material: 0, ...primitive }] });
  const shared = [
    ["a primitive with a different position view shares the color", json => addPrimitive(json, { attributes: { POSITION: 3, COLOR_0: 1 }, indices: 4 })],
    ["an unindexed primitive shares the vertex view", json => addPrimitive(json, { attributes: { POSITION: 0, COLOR_0: 1 } })],
    ["line geometry shares the index accessor", json => addPrimitive(json, { mode: 1, attributes: { POSITION: 3 }, indices: 2 })],
    ["a morph target shares the position accessor", json => addPrimitive(json, { attributes: { POSITION: 3 }, indices: 4, targets: [{ POSITION: 0 }] })],
    ["an instance binding shares the color", json => {
      addPrimitive(json, { attributes: { POSITION: 3 }, indices: 4 });
      json.nodes.push({ mesh: 1, extensions: { EXT_mesh_gpu_instancing: { attributes: { _COLOR_0: 1 } } } });
    }],
    ["the proposed index accessor is sparse", json => {
      json.accessors[2].sparse = { count: 1, indices: { bufferView: 3, componentType: 5121 }, values: { bufferView: 4 } };
      json.bufferViews.push({ buffer: 0, byteLength: 1 }, { buffer: 0, byteLength: 2 });
    }],
  ];
  const read = async id => [vertices, indices, Buffer.alloc(48)][id];
  const budget = { nearErrorMeters: .035 };
  for (const [name, share] of shared) await t.test(name, async () => {
    const json = document();
    share(json);
    const original = structuredClone(json);
    const { replacement, lods, trianglesRemoved, verticesRemoved } = await mobileGeometry(json, lod, read, budget);
    assert.deepEqual(json, original);
    assert.deepEqual([replacement.size, trianglesRemoved, verticesRemoved], [0, 0, 0]);
    const retained = mobileLodSidecar(json, lods);
    assert.deepEqual(retained.manifest.primitives, lod.manifest.primitives);
    assert.deepEqual(retained.payload, lod.payload);
  });

  const pooled = document();
  addPrimitive(pooled, { attributes: { POSITION: 0, COLOR_0: 1 }, indices: 4 });
  const compact = await mobileGeometry(pooled, lod, read, budget);
  assert.deepEqual([compact.trianglesRemoved, compact.verticesRemoved], [1, 1]);
  assert.equal(pooled.accessors[1].count, 3);
  const bytes = compact.replacement.get(0).bytes;
  assert.deepEqual([12, 28, 44].map(offset => [...bytes.subarray(offset, offset + 3)]), [colors[3], colors[1], colors[2]]);

  const mixed = document();
  mixed.accessors[4].count = 2;
  addPrimitive(mixed, { mode: 1, attributes: { POSITION: 3 }, indices: 4 });
  const line = structuredClone(mixed.accessors[4]);
  const checked = await mobileGeometry(mixed, lod, read, budget);
  assert.equal(checked.trianglesRemoved, 1);
  assert.deepEqual(mixed.accessors[4], line);
  assert.equal(checked.replacement.has(line.bufferView), false);
});

test("mobile draw memberships address the final primitive and both encoded streams", {
  skip: !process.env.SUPERSPEC_CITY_LOD_CLI,
}, async () => {
  await MeshoptEncoder.ready;
  const vertices = Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0);
  const indices = Uint16Array.from({ length: 36003 }, (_, index) => index % 3);
  const far = indices.subarray(0, 6000);
  const stream = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(far.buffer, far.byteOffset, far.byteLength), far.length, 2);
  const part = { attributes: { POSITION: 0 }, indices: 1, material: 0 };
  const json = { meshes: [{ primitives: [part] }], materials: [{}],
    accessors: [{ count: 3, componentType: 5126, bufferView: 0, type: "VEC3" },
      { count: indices.length, componentType: 5123, bufferView: 1, type: "SCALAR" }],
    bufferViews: [{ byteStride: 12 }, {}] };
  const entry = { vertexCount: 3, nearCount: indices.length, levels: [
    { count: indices.length, componentBytes: 2, errorMeters: 0 },
    { count: far.length, componentBytes: 2, errorMeters: .3, stream },
  ] };
  const lods = new Map([[part, entry]]), bytes = [Buffer.from(vertices.buffer), Buffer.from(indices.buffer)];
  await prepareMobilePartitions(json, lods, async view => bytes[view], process.env.SUPERSPEC_CITY_LOD_CLI);
  const sidecar = mobileLodSidecar(json, lods), [record] = sidecar.manifest.primitives;
  assert.equal(record.partition.independent, false);
  assert.deepEqual(record.partition.streams.map(draw => draw.triangles), [12001, 12001, 2000]);
  assert.equal(record.partition.streams[0].offset, stream.length);
  assert.ok(record.partition.streams.every(draw => draw.runs));
  assert.equal(sidecar.payload[record.partition.streams[0].offset] & 15, 0);
});

