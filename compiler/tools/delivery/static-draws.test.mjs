import assert from "node:assert/strict";
import test from "node:test";
import { PNG } from "pngjs";
import { compactProfileGeometry } from "./compact-visual.mjs";
import { readGeometryAccessor } from "./geometry-accessor.mjs";
import { entityDelivery, readGraphicsDelivery } from "./graphics-delivery.mjs";
import { batchStaticDraws } from "./static-draws.mjs";
import { inspectSurfaceDecals } from "./surface-decal-batches.mjs";

function fixture() {
  const bytes = [];
  const json = { scenes: [{ nodes: [] }], nodes: [], meshes: [], accessors: [], bufferViews: [],
    materials: [{ name: "opaque finish" }, { name: "other finish" }] };
  function add(data, view) {
    bytes.push(Buffer.from(data));
    return json.bufferViews.push({ ...view, byteLength: data.byteLength }) - 1;
  }
  function vector(value, type, bounds) {
    const bufferView = add(Buffer.from(new Float32Array(value).buffer));
    return json.accessors.push({ bufferView, componentType: 5126, type, count: 3, ...bounds }) - 1;
  }
  function leaf(objectId, x, page = 1, material = 0, span = 1) {
    const position = vector([x, 0, 0, x + span, 0, 0, x, 1, 0], "VEC3", { min: [x, 0, 0], max: [x + span, 1, 0] });
    const normal = vector([0, 0, 1, 0, 0, 1, 0, 0, 1], "VEC3");
    // Every placement has a different lightmap chart.
    const u = x % 8 / 8;
    const uv = vector([u, 0, u + .03125, 0, u, .03125], "VEC2");
    const bufferView = add(Buffer.from(new Uint16Array([0, 1, 2]).buffer));
    const indices = json.accessors.push({ bufferView, componentType: 5123, type: "SCALAR", count: 3 }) - 1;
    const mesh = json.meshes.push({ primitives: [{ attributes: { POSITION: position, NORMAL: normal, TEXCOORD_1: uv,
      _SUPERSPEC_LIGHT_UV: uv }, material, indices, extras: { superspecLightmapPage: page } }] }) - 1;
    return json.nodes.push({ name: objectId, mesh, extras: { objectId, meshId: objectId, meshArtifactId: "prototype" } }) - 1;
  }
  const read = async id => bytes[id];
  function accessor(id, Type = Float32Array) {
    const spec = json.accessors[id], view = json.bufferViews[spec.bufferView], buffer = bytes[spec.bufferView];
    return readGeometryAccessor(spec, view, new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength), Type);
  }
  return { json, add, read, leaf, accessor };
}

function decalFixture({
  minFilter = 9729,
  overlap = false,
  glass = false,
  separateLod = false,
  maxEdge = 64,
  existingPage = false,
  policyOverrides = {}
} = {}) {
  const { json, leaf, add, read, accessor } = fixture();
  json.samplers = [{ minFilter, magFilter: 9729, wrapS: 33071, wrapT: 33071 }];
  const colors = [
    [0, 14, 210, 0],
    [243, 37, 4, 127]
  ];
  json.images = colors.map((color) => {
    const png = new PNG({ width: 12, height: 12 });
    for (let i = 0; i < png.data.length; i += 4) png.data.set(color, i);
    return { mimeType: "image/png", bufferView: add(PNG.sync.write(png), {}) };
  });
  json.textures = json.images.map((_, source) => ({ source, sampler: 0 }));
  json.materials = colors.map((_, i) => ({
    alphaMode: "BLEND",
    pbrMetallicRoughness: {
      baseColorTexture: existingPage
        ? { index: 0, extensions: { KHR_texture_transform: { offset: [i / 2, 0], scale: [0.5, 1] } } }
        : { index: i }
    }
  }));
  const left = leaf("left decal", 0),
    right = leaf("right decal", overlap ? 0.5 : 2, 1, 1);
  for (const id of [left, right]) {
    const n = json.nodes[id],
      p = json.meshes[n.mesh].primitives[0];
    Object.assign(n.extras, { worldSpecSurfaceDecal: true, collidable: false });
    const bufferView = add(Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1]).buffer), {});
    p.attributes.TEXCOORD_0 = json.accessors.push({ type: "VEC2", componentType: 5126, count: 3, bufferView }) - 1;
  }
  json.scenes[0].nodes = [left, right];
  if (glass) {
    const material = json.materials.push({ alphaMode: "BLEND" }) - 1;
    json.scenes[0].nodes.push(leaf("separate glazing", 8, 1, material));
  }
  if (separateLod) {
    const root = json.nodes.push({ children: [left], extensions: { MSFT_lod: { ids: [json.nodes.length + 1] } } }) - 1;
    json.nodes.push({ children: [right] });
    json.scenes[0].nodes = [root];
  }
  const policy = objectId => ({
    batchStatic: true,
    batchSurfaceDecals: true,
    batchSpatialMeters: 8,
    decalAtlasMaxEdge: maxEdge,
    ...policyOverrides[objectId]
  });
  // One actual triangle with the supplied planar bounds in the parent's frame.
  function addPoster(id, [u0, v0, u1, v1], axis = 2, material = 0) {
    const nodeId = leaf(id, 0, 1, material), node = json.nodes[nodeId];
    const part = json.meshes[node.mesh].primitives[0];
    const point = (u, v) => [u, v].toSpliced(axis, 0, 0);
    const coordinates = [...point(u0, v0), ...point(u1, v0), ...point(u0, v1)];
    Object.assign(json.accessors[part.attributes.POSITION], {
      min: point(u0, v0), max: point(u1, v1), bufferView: add(Buffer.from(new Float32Array(coordinates).buffer), {})
    });
    const normal = [0, 0, 0];
    normal[axis] = axis === 1 ? -1 : 1;
    json.accessors[part.attributes.NORMAL].bufferView = add(Buffer.from(new Float32Array([...normal, ...normal, ...normal]).buffer), {});
    Object.assign(node.extras, { worldSpecSurfaceDecal: true, collidable: false });
    part.attributes.TEXCOORD_0 = json.meshes[json.nodes[left].mesh].primitives[0].attributes.TEXCOORD_0;
    json.scenes[0].nodes.push(nodeId);
    return nodeId;
  }
  return {
    json,
    leaf,
    addPoster,
    read,
    add,
    accessor,
    run: (readView = read) => batchStaticDraws(json, policy, new Set(), readView, add, { packDecalPages: true })
  };
}

test("surface artwork preserves RGBA, the source triangle ranges and the clamped bilinear edge on the page", async () => {
  const { json, read, accessor, run } = decalFixture();
  const { surfaceDecals: stats } = await run();
  assert.deepEqual([stats.beforePrimitives, stats.afterPrimitives, stats.pages], [2, 1, 1]);
  const batch = json.nodes[json.scenes[0].nodes[0]],
    p = json.meshes[batch.mesh].primitives[0];
  assert.deepEqual(batch.extras.worldSpecStaticBatch.sources, [
    { objectId: "left decal", endTriangle: 1 },
    { objectId: "right decal", endTriangle: 2 }
  ]);
  const binding = json.materials[p.material].pbrMetallicRoughness.baseColorTexture.index;
  const bytes = await read(json.images[json.textures[binding].source].bufferView);
  assert.equal(bytes.length, stats.pageBytes);
  const atlas = PNG.sync.read(bytes),
    uv = accessor(p.attributes.TEXCOORD_0);
  for (const [i, expected] of [
    [0, [0, 14, 210, 0]],
    [6, [243, 37, 4, 127]]
  ]) {
    const x = Math.round(uv[i] * atlas.width),
      y = Math.round(uv[i + 1] * atlas.height);
    for (const offset of [-1, 0]) {
      const start = ((y + offset) * atlas.width + x + offset) * 4;
      assert.deepEqual([...atlas.data.subarray(start, start + 4)], expected);
    }
  }
});

test("surface artwork retains original draws for a mip chain, overlap, foreign glass, independent LOD, or an undersized page", async () => {
  for (const options of [
    { minFilter: 9987 },
    { overlap: true },
    { glass: true },
    { separateLod: true },
    { maxEdge: 16 }
  ]) {
    const { json, run } = decalFixture(options);
    const { surfaceDecals: stats } = await run();
    assert.deepEqual(
      [stats.beforePrimitives, stats.afterPrimitives, stats.pageBytes, json.images.length],
      [2, 2, 0, 2],
      JSON.stringify(options)
    );
  }
});

test("disjoint blended posters batch while stacked art, touching edges and opted-out blockers retain their order", async () => {
  for (const axis of [0, 1, 2]) for (const reverse of [false, true]) {
    const { json, addPoster, accessor, run } = decalFixture({ existingPage: true,
      policyOverrides: { "opted out": { batchSurfaceDecals: false } } });
    json.scenes[0].nodes = [];
    const unsupported = json.materials.push({ ...json.materials[0], normalTexture: { index: 0 } }) - 1;
    addPoster("free upper", [3, 1.25, 4, 2.25], axis, 1);
    addPoster("nested print", [0.25, 0.25, 1.25, 1.25], axis);
    addPoster("opted out", [4.5, 2, 5, 3], axis);
    addPoster("touches opted out at corner", [5, 3, 6, 4], axis);
    addPoster("free lower", [3, 0, 4, 1], axis);
    addPoster("under nested print", [0, 0, 2, 2], axis);
    addPoster("unsupported finish", [0, 4, 1, 5], axis, unsupported);
    addPoster("touches unsupported at edge", [1, 4, 2, 5], axis);
    if (reverse) json.scenes[0].nodes.reverse();
    const order = [...json.scenes[0].nodes];
    const free = order.filter(id => json.nodes[id].name.startsWith("free "));
    const retained = order.filter(id => !free.includes(id));
    const sourceMeshes = retained.map(id => json.nodes[id].mesh);
    const positions = id => json.meshes[json.nodes[id].mesh].primitives[0].attributes.POSITION;
    const freePositions = free.flatMap(id => [...accessor(positions(id))]);
    const { surfaceDecals } = await run();
    assert.deepEqual([surfaceDecals.candidates, surfaceDecals.rejected.overlap, surfaceDecals.batchedSources], [7, 5, 2]);
    assert.deepEqual(json.scenes[0].nodes.slice(0, -1), retained);
    assert.deepEqual(retained.map(id => json.nodes[id].mesh), sourceMeshes);
    const batch = json.scenes[0].nodes.at(-1);
    assert.deepEqual(json.nodes[batch].extras.worldSpecStaticBatch.sources,
      free.map((id, i) => ({ objectId: json.nodes[id].name, endTriangle: i + 1 })));
    assert.deepEqual([...accessor(positions(batch))], freePositions);
  }
});

test("mixed walls keep depth ties and externally sorted transparent artwork on their original draws", async () => {
  for (const kind of ["OPAQUE", "MASK", "glass", "transmission", "dynamic", "joint", "points", "other plane"]) {
    const { json, addPoster, run } = decalFixture({ overlap: true, existingPage: true, glass: kind === "glass" });
    addPoster("free lower", [3, 0, 4, 1]);
    addPoster("free upper", [3, 2, 4, 3]);
    if (kind === "OPAQUE" || kind === "MASK") json.materials.forEach(m => { m.alphaMode = kind; });
    if (kind === "transmission") {
      const material = json.materials.push({ extensions: { KHR_materials_transmission: { transmissionFactor: 1 } } }) - 1;
      addPoster("transmission", [5, 0, 6, 1], 2, material);
    }
    if (kind === "dynamic") json.nodes[addPoster("moving", [5, 0, 6, 1])].extras.dynamic = true;
    if (kind === "joint") json.skins = [{ joints: [addPoster("joint", [5, 0, 6, 1])] }];
    if (kind === "points") {
      const node = json.nodes[addPoster("points", [5, 0, 6, 1])];
      json.meshes[node.mesh].primitives[0].mode = 0;
    }
    if (kind === "other plane") addPoster("other plane", [5, 0, 6, 1], 0);
    const original = [...json.scenes[0].nodes];
    const { surfaceDecals } = await run();
    assert.equal(surfaceDecals.batchedSources, 0, kind);
    assert.deepEqual(json.scenes[0].nodes, original, kind);
  }
});

test("poster overlap admission agrees with an inclusive pairwise oracle", () => {
  const { json, addPoster } = decalFixture();
  json.scenes[0].nodes = [];
  const bounds = Array.from({ length: 155 }, (_, i) => {
    const x = i * 13 % 61, y = i * 7 % 73;
    return [x, y, x + 1 + i % 7, y + 1 + i % 3];
  });
  const hits = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
  const isolated = bounds.map((a, i) => !bounds.some((b, j) => i !== j && hits(a, b)));
  assert.ok(isolated.includes(true) && isolated.includes(false));
  const ids = bounds.map((rect, i) => addPoster(String(i), rect));
  const { marks } = inspectSurfaceDecals(json, () => ({ batchSurfaceDecals: true }));
  assert.deepEqual(ids.map(id => marks.get(json.nodes[id]).size === 1), isolated);
});

test("zero decal page cap keeps original textures and batches compatible draws without reading any image", async () => {
  for (const existingPage of [false, true]) {
    const { json, read, run } = decalFixture({ existingPage, maxEdge: 0 });
    const images = new Set(json.images.map(image => image.bufferView));
    const { surfaceDecals } = await run(index => {
      assert.ok(!images.has(index), "Geometry-only grouping must not fetch or decode a source image");
      return read(index);
    });
    assert.deepEqual([surfaceDecals.afterPrimitives, surfaceDecals.pages, surfaceDecals.pageBytes], [existingPage ? 1 : 2, 0, 0]);
  }
});

test("decal page caps inherit by entity and support a geometry-only override and disabled batches", () => {
  const record = { version: 1, tiers: {}, profiles: {
    default: { high: { batchStatic: true, batchSpatialMeters: 4, batchSurfaceDecals: true, decalAtlasMaxEdge: 128 } },
    signs: { high: { decalAtlasMaxEdge: 0 } }, original: { high: { batchSurfaceDecals: false } }
  }, entities: { plaque: "signs", door: "original" } };
  const parse = () => readGraphicsDelivery(Buffer.from(JSON.stringify(record)));
  const policy = entityDelivery(parse(), "high");
  assert.equal(policy("plaque").decalAtlasMaxEdge, 0);
  assert.equal(policy("other").decalAtlasMaxEdge, 128);
  assert.equal(policy("door").batchSurfaceDecals, false);
  for (const invalid of [-1, 1, 15, 2049]) {
    record.profiles.signs.high.decalAtlasMaxEdge = invalid;
    assert.throws(parse, /decalAtlasMaxEdge/);
  }
  record.profiles.signs.high = { batchSurfaceDecals: false, decalAtlasMaxEdge: 0 };
  assert.throws(parse, /requires batchSurfaceDecals/);
});

test("surface-decal ordering accounts for instances, morphs and both marked and unmarked transmission", async () => {
  for (const kind of ["instance", "morph", "marked transmission", "unmarked transmission"]) {
    const { json, leaf, add, run } = decalFixture({ existingPage: true });
    const foreign = leaf(kind, 4);
    const node = json.nodes[foreign];
    const part = json.meshes[node.mesh].primitives[0];
    if (kind !== "unmarked transmission") Object.assign(node.extras, { worldSpecSurfaceDecal: true, collidable: false });
    if (kind === "instance" || kind === "morph") {
      // Its base [4, 5] range is disjoint, but the rendered triangle actually covers the left decal.
      const count = kind === "instance" ? 1 : 3;
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < positions.length; i += 3) positions[i] = -4;
      const bufferView = add(Buffer.from(positions.buffer), {});
      const offset = json.accessors.push({ type: "VEC3", componentType: 5126, count, bufferView, min: [-4, 0, 0], max: [-4, 0, 0] }) - 1;
      if (kind === "instance") {
        node.extensions = { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: offset } } };
      } else {
        part.targets = [{ POSITION: offset }];
        json.meshes[node.mesh].weights = [1];
      }
    } else {
      part.material = json.materials.push({ extensions: { KHR_materials_transmission: { transmissionFactor: 1 } } }) - 1;
    }
    const roots = json.scenes[0].nodes;
    roots.push(foreign);
    const { surfaceDecals: report } = await run();
    assert.deepEqual(json.scenes[0].nodes, roots, kind);
    assert.deepEqual([report.rejected["transparent-order"], report.batchedSources, report.pageBytes], [2, 0, 0], kind);
  }
});

test("mipmapped artwork can use different rectangles of an existing page and keep its original sampler", async () => {
  const { json, accessor, run } = decalFixture({ minFilter: 9987, existingPage: true });
  const { surfaceDecals: stats } = await run();
  assert.deepEqual([stats.afterPrimitives, stats.pages], [1, 0]);
  const batch = json.nodes[json.scenes[0].nodes[0]],
    p = json.meshes[batch.mesh].primitives[0];
  assert.deepEqual([...accessor(p.attributes.TEXCOORD_0)], [0, 0, 0.5, 0, 0, 1, 0.5, 0, 1, 0, 0.5, 1]);
  assert.equal(json.materials[p.material].pbrMetallicRoughness.baseColorTexture.index, 0);
});

test("normalized identity and scaled UVs on one decal page share a float layout in either draw order", async () => {
  for (const [format, componentType, maximum] of [[Uint16Array, 5123, 65535], [Uint8Array, 5121, 255]]) {
    for (const reverse of [false, true]) {
      const { json, add, accessor, run } = decalFixture({ minFilter: 9987, existingPage: true });
      delete json.materials[0].pbrMetallicRoughness.baseColorTexture.extensions;
      const source = new format([0, 0, maximum, 0, 0, maximum]);
      for (const id of json.scenes[0].nodes) {
        const primitive = json.meshes[json.nodes[id].mesh].primitives[0];
        const bufferView = add(Buffer.from(source.buffer), {});
        primitive.attributes.TEXCOORD_0 =
          json.accessors.push({ type: "VEC2", count: 3, normalized: true, componentType, bufferView }) - 1;
      }
      if (reverse) json.scenes[0].nodes.reverse();
      const { surfaceDecals } = await run();
      assert.deepEqual([surfaceDecals.afterPrimitives, surfaceDecals.pages], [1, 0]);
      const batch = json.nodes[json.scenes[0].nodes[0]];
      const uv = json.meshes[batch.mesh].primitives[0].attributes.TEXCOORD_0;
      assert.equal(json.accessors[uv].componentType, 5126);
      assert.equal(json.accessors[uv].normalized ?? false, false);
      const expected = { "left decal": [0, 0, 1, 0, 0, 1], "right decal": [0.5, 0, 1, 0, 0.5, 1] };
      assert.deepEqual([...accessor(uv)], batch.extras.worldSpecStaticBatch.sources.flatMap(({ objectId }) => expected[objectId]));
    }
  }
});

test("nearby opaque placements share a draw and retain each triangle's baked chart and owner after compaction", async () => {
  const { json, add, read, leaf, accessor } = fixture();
  const left = leaf("left", 1), right = leaf("right", 3);
  const differentPage = leaf("other-page", 4, 2), differentMaterial = leaf("other-material", 5, 1, 1);
  const distant = leaf("separate-cell", 20), spanning = leaf("spans-cells", 2, 1, 0, 20);
  const authoredNear = leaf("independent", 2), authoredFar = leaf("independent", 2);
  json.nodes[authoredNear].extensions = { MSFT_lod: { ids: [authoredFar] } };
  const moving = leaf("animation-target", 4);
  json.animations = [{ channels: [{ target: { node: moving, path: "translation" } }] }];
  const siblings = [differentPage, differentMaterial, distant, spanning, authoredNear, moving];
  json.scenes[0].nodes = [left, right, ...siblings];
  const profiles = { version: 1, tiers: {}, profiles: { default: { low: { batchStatic: true, batchSpatialMeters: 8 } } }, entities: {} };
  const report = await batchStaticDraws(json, () => profiles.profiles.default.low, new Set(), read, add);
  assert.equal(report.batchedDraws, 1);
  const roots = json.scenes[0].nodes;
  assert.deepEqual(roots.slice(0, -1), siblings);
  assert.deepEqual(json.nodes[authoredNear].extensions.MSFT_lod.ids, [authoredFar]);
  const batch = json.nodes[roots.at(-1)];
  assert.notEqual(batch.extras.objectId, "left");
  assert.notEqual(batch.extras.objectId, "right");
  assert.equal(batch.extras.meshArtifactId, undefined);
  assert.deepEqual(batch.extras.worldSpecStaticBatch, { version: 1, sources: [
    { objectId: "left", endTriangle: 1 }, { objectId: "right", endTriangle: 2 },
  ] });
  const verify = () => {
    const [primitive] = json.meshes[batch.mesh].primitives;
    assert.equal(primitive.extras.superspecLightmapPage, 1);
    const positions = accessor(primitive.attributes.POSITION);
    const uv = accessor(primitive.attributes._SUPERSPEC_LIGHT_UV);
    const indices = accessor(primitive.indices, Uint32Array);
    assert.equal(indices.length, 6);
    assert.deepEqual([positions[indices[0] * 3], positions[indices[3] * 3]], [1, 3]);
    assert.deepEqual([Math.round(uv[indices[0] * 2] * 8), Math.round(uv[indices[3] * 2] * 8)], [1, 3]);
  };
  verify();
  await compactProfileGeometry(json, "low", profiles, read, add);
  verify();
});

test("flat spatial batches keep per-owner tint, receiver UVs and triangle ranges", async () => {
  const { json, add, read, leaf, accessor } = fixture();
  const red = leaf("red", 1), blue = leaf("blue", 3, 1, 1);
  const otherPage = leaf("other-page", 1, 2), noReceiver = leaf("unlit", 2);
  delete json.meshes[json.nodes[noReceiver].mesh].primitives[0].attributes._SUPERSPEC_LIGHT_UV;
  json.scenes[0].nodes = [red, blue, otherPage, noReceiver];
  for (const [id, rgb] of [[0, [1, 0, 0]], [1, [0, 0, 1]]]) {
    json.materials[id].pbrMetallicRoughness = { baseColorFactor: [...rgb, 1] };
  }
  const policy = () => ({ surface: "flat", batchStatic: true, batchSpatialMeters: 8 });
  const { batchedDraws } = await batchStaticDraws(json, policy, new Set([0, 1]), read, add);
  assert.equal(batchedDraws, 1);
  const [batch] = json.nodes.filter(node => node.extras?.worldSpecStaticBatch);
  assert.deepEqual(batch.extras.worldSpecStaticBatch.sources, [
    { objectId: "red", endTriangle: 1 }, { objectId: "blue", endTriangle: 2 },
  ]);
  const [primitive] = json.meshes[batch.mesh].primitives;
  assert.equal(primitive.extras.superspecLightmapPage, 1);
  const tint = accessor(primitive.attributes.COLOR_0);
  const light = accessor(primitive.attributes._SUPERSPEC_LIGHT_UV);
  assert.deepEqual([...tint.slice(0, 3), ...tint.slice(9, 12)], [1, 0, 0, 0, 0, 1]);
  assert.deepEqual([light[0], light[6]], [1 / 8, 3 / 8]);
  assert.ok(json.scenes[0].nodes.includes(otherPage) && json.scenes[0].nodes.includes(noReceiver));
});

test("spatial batching is opt-in and requires static batching in the tier policy", async () => {
  const { json, add, read, leaf } = fixture();
  json.scenes[0].nodes = [leaf("a", 1), leaf("b", 2)];
  const report = await batchStaticDraws(json, () => ({ batchStatic: true }), new Set(), read, add);
  assert.equal(report.batchedDraws, 0);
  const profile = settings => new TextEncoder().encode(JSON.stringify({ version: 1, tiers: {},
    profiles: { default: { low: settings } }, entities: {} }));
  assert.throws(() => readGraphicsDelivery(profile({ batchSpatialMeters: 8 })), /requires static batching/);
  assert.throws(() => readGraphicsDelivery(profile({ batchStatic: true, batchSpatialMeters: 0 })), /Invalid profiles/);
  assert.equal(readGraphicsDelivery(profile({ batchStatic: true, batchSpatialMeters: 8 })).profiles.default.low.batchSpatialMeters, 8);
});

test("a facade crossing the grid origin batches nearby faces within the same spatial budget", async () => {
  const { json, add, read, leaf } = fixture();
  const faces = [leaf("west", -1), leaf("east", 0), leaf("remote-west", -17), leaf("remote-east", -16)];
  const smaller = leaf("smaller-cell", 0);
  json.scenes[0].nodes = [...faces, smaller];
  const { batchedDraws } = await batchStaticDraws(json,
    id => ({ batchStatic: true, batchSpatialMeters: id === "smaller-cell" ? 4 : 8 }), new Set(), read, add);
  assert.equal(batchedDraws, 2);
  const [unbatched, ...batches] = json.scenes[0].nodes;
  assert.equal(unbatched, smaller);
  assert.deepEqual(batches.map(id => json.nodes[id].extras.worldSpecStaticBatch.sources.map(s => s.objectId)),
    [["west", "east"], ["remote-west", "remote-east"]]);
});

test("a retained single LOD shares spatial draws across static wrappers while live and transformed groups keep their children", async () => {
  const { json, add, read, leaf } = fixture();
  const wrapper = (name, fields = {}) => json.nodes.push({
    name, children: [leaf(name + "-part", 1)], extras: { worldSpecLod: { version: 1, distances: [0] } }, ...fields,
  }) - 1;
  const first = wrapper("first"), second = wrapper("second");
  const placed = wrapper("placed", { translation: [1, 0, 0] }), animated = wrapper("moving");
  const far = wrapper("far"), active = wrapper("active", { extensions: { MSFT_lod: { ids: [far] } } });
  const shared = wrapper("also-in-another-scene");
  const effect = json.materials.push({ extras: { materialSpec: { live: [{ op: "virtualSky" }] } } }) - 1;
  const radial = [leaf("radial-a", 1, 1, effect), leaf("radial-b", 1, 1, effect)];
  json.animations = [{ channels: [{ target: { node: animated, path: "rotation" } }] }];
  json.scenes[0].nodes = [first, second, placed, animated, active, shared, ...radial];
  json.scenes.push({ nodes: [shared] });
  const result = await batchStaticDraws(json, () => ({ batchStatic: true, batchSpatialMeters: 16 }), new Set(), read, add);
  assert.equal(result.batchedDraws, 1);
  assert.ok(radial.every(id => json.scenes[0].nodes.includes(id)));
  for (const id of [placed, animated, active, far, shared]) assert.equal(json.nodes[id].children.length, 1);
  for (const id of [first, second]) assert.equal(json.nodes[id].children, undefined);
  assert.deepEqual(json.nodes[json.scenes[0].nodes.at(-1)].extras.worldSpecStaticBatch.sources,
    [{ objectId: "first-part", endTriangle: 1 }, { objectId: "second-part", endTriangle: 2 }]);
});
