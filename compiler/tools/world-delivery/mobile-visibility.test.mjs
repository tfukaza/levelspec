import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createRenderGltfLoader } from "../../adapters/three/src/gltfLoader.ts";
import { applyGraphicsVisibility, graphicsAllows } from "../../adapters/three/src/graphicsVisibility.ts";
import { entryBytes, readCityEntry } from "./city-data-textures.mjs";
import { mobileTextureSize, stageMobileCity } from "./city-mobile-delivery.mjs";
import { pruneMobileResources, sharePackedGeometryViews } from "./mobile-resources.mjs";

test("unprofiled mobile maps batch nearby surfaces and share streams without losing owners", async t => {
  const root = await mkdtemp(join(tmpdir(), "superspec-mobile-map-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const json = { asset: { version: "2.0" }, scene: 0,
    scenes: [{ nodes: [0], extras: { worldSpec: true } }, { name: "Empty scene" }],
    nodes: [{ children: [1, 2, 3, 4, 5] }], meshes: [], materials: [{ name: "panel" }],
    buffers: [{ uri: "geometry.bin", byteLength: 0 }], bufferViews: [], accessors: [] };
  const chunks = [];
  function accessor(data, type, bounds = {}) {
    const bufferView = json.bufferViews.push({ buffer: 0, byteOffset: json.buffers[0].byteLength,
      byteLength: data.byteLength, target: type === "SCALAR" ? 34963 : 34962 }) - 1;
    chunks.push(Buffer.from(data.buffer));
    json.buffers[0].byteLength += data.byteLength;
    return json.accessors.push({ bufferView, count: 3, type, ...bounds,
      componentType: type === "SCALAR" ? 5125 : 5126 }) - 1;
  }
  // Two nearby surfaces, two independently placed copies and a distant surface.
  const localWidth = Math.fround(0.12345);
  for (const [mesh, x] of [1, 3, 0, 0, 500].entries()) {
    const name = "panel-" + mesh;
    const right = x === 0 ? localWidth : x + 1;
    json.nodes.push({ name, mesh, extras: { objectId: name, meshId: name },
      ...(x === 0 && { translation: [100 * mesh, 0, 0], scale: [100, 1, 1] }) });
    const POSITION = accessor(new Float32Array([x, 0, 0, right, 0, 0, x, 1, 0]), "VEC3",
      { min: [x, 0, 0], max: [right, 1, 0] });
    const NORMAL = accessor(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), "VEC3");
    const indices = accessor(new Uint32Array([0, 1, 2]), "SCALAR");
    json.meshes.push({ primitives: [{ material: 0, attributes: { POSITION, NORMAL }, indices }] });
  }
  const source = join(root, "standard.glb"), geometry = join(root, "geometry.bin");
  const entry = entryBytes(json, Buffer.alloc(0)), bytes = Buffer.concat(chunks);
  await writeFile(source, entry);
  await writeFile(geometry, bytes);
  for (const preset of ["very-low", "low"]) {
    const destination = join(root, preset, "map.glb");
    const report = await stageMobileCity(source, destination, preset, { });
    assert.equal(report.batchedDraws, 1);
    assert.ok(report.sharedGeometryViews > 0);
    const { json: packed } = readCityEntry(await readFile(destination));
    assert.deepEqual(packed.scenes[1], { name: "Empty scene" });
    const nodes = packed.nodes.filter(node => node.mesh !== undefined);
    assert.equal(nodes.length, 4);
    assert.ok(nodes.some(node => node.extras.objectId === "panel-4"));
    const batch = nodes.find(node => node.extras.worldSpecStaticBatch);
    assert.deepEqual(batch.extras.worldSpecStaticBatch.sources, [
      { objectId: "panel-0", endTriangle: 1 }, { objectId: "panel-1", endTriangle: 2 },
    ]);
    const streams = [2, 3].map(i => {
      const node = nodes.find(node => node.extras.objectId === "panel-" + i);
      assert.deepEqual(node.translation, [100 * i, 0, 0]);
      assert.deepEqual(node.scale, [100, 1, 1]);
      const [part] = packed.meshes[node.mesh].primitives;
      // Compaction computes the bounds from the final float32 vertex bytes.
      assert.equal(packed.accessors[part.attributes.POSITION].max[0], localWidth);
      return [part.attributes.POSITION, part.indices].map(index => packed.accessors[index].bufferView);
    });
    assert.deepEqual(streams[0], streams[1]);
    assert.ok(streams[0].every(index => packed.bufferViews[index]));
  }
  assert.deepEqual(await readFile(source), entry);
  assert.deepEqual(await readFile(geometry), bytes);
});

test("repeated mesh streams share bytes only within compatible delivery buffers", () => {
  const view = { buffer: 0, byteLength: 12, target: 34962, byteStride: 4 };
  const json = { bufferViews: [view, { ...view }, { ...view }, { ...view, buffer: 1 }, { ...view }, { ...view }],
    accessors: Array.from({ length: 6 }, (_, i) => ({ bufferView: i, name: "part-" + i })) };
  const replacements = new Map(json.bufferViews.slice(0, 5).map((_, i) =>
    [i, { mode: "ATTRIBUTES", stride: i === 4 ? 12 : 4, bytes: Buffer.alloc(12, i === 2 ? 1 : 0) }]));
  assert.equal(sharePackedGeometryViews(json, replacements), 1);
  assert.deepEqual(json.accessors.map(a => a.bufferView), [0, 0, 2, 3, 4, 5]);
  assert.equal(json.accessors[1].name, "part-1");
});

test("a renderer filters tagged entities before creating GLTF dependencies", async () => {
  const scene = JSON.stringify({ asset: { version: "2.0" }, scenes: [{ nodes: [0, 1] }], nodes: [
    { name: "structure" },
    { name: "decorations", children: [2], extras: { worldSpecMinGraphics: "low" } },
    { name: "unlabelled-prop" },
  ] });
  const low = await createRenderGltfLoader(undefined, { graphicsPreset: "very-low" }).parseAsync(scene, "");
  assert.ok(low.scene.getObjectByName("structure"));
  assert.equal(low.scene.getObjectByName("unlabelled-prop"), undefined);
  const full = await createRenderGltfLoader(undefined, { graphicsPreset: "medium" }).parseAsync(scene, "");
  assert.ok(full.scene.getObjectByName("unlabelled-prop"));
  assert.throws(() => graphicsAllows("unlisted", "low"), /minimum graphics preset/);
});

test("reduced foliage swaps members at the authored distances before glTF loading", async () => {
  const authored = { asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [
    { name: "crown", children: [2, 3], extras: { worldSpecReducedChildren: [2, 4],
      worldSpecLod: { version: 1, distances: [0, 12] } }, extensions: { MSFT_lod: { ids: [1] } } },
    { name: "crown-far", children: [5], extras: { worldSpecReducedChildren: [6] } },
    { name: "bark" }, { name: "brush" }, { name: "pattern" }, { name: "brush-far" }, { name: "pattern-far" },
  ] };
  for (const [preset, reduced] of [["high", false], ["medium", false], ["low", true], ["very-low", true]]) {
    const filtered = structuredClone(authored);
    applyGraphicsVisibility(filtered, preset);
    assert.deepEqual(filtered.nodes[0].children, [2, reduced ? 4 : 3]);
    assert.deepEqual(filtered.nodes[1].children, [reduced ? 6 : 5]);
    assert.deepEqual(filtered.nodes[0].extras.worldSpecLod.distances, [0, 12]);
    assert.ok(filtered.nodes.slice(0, 2).every(node => !Object.hasOwn(node.extras, "worldSpecReducedChildren")));
    const loaded = await createRenderGltfLoader(undefined, { graphicsPreset: preset }).parseAsync(JSON.stringify(authored), "");
    assert.ok(loaded.scene.getObjectByName("bark"));
    assert.ok(loaded.scene.getObjectByName(reduced ? "pattern" : "brush"));
    assert.equal(loaded.scene.getObjectByName(reduced ? "brush" : "pattern"), undefined);
  }
});

const tieredChain = (extras = {}) => ({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [
  { name: "placement", children: [1], translation: [4, 0, 0] },
  { name: "near", extras: { worldSpecMinGraphics: "medium", ...extras }, extensions: { MSFT_lod: { ids: [2, 3, 4] } } },
  { name: "middle", extras: { worldSpecMinGraphics: "low" }, scale: [2, 2, 2] },
  { name: "coarse" },
  { name: "far" },
] });

test("top-tier visibility and LOD records resolve on the high preset", () => {
  const extras = { worldSpecMinGraphics: "high", worldSpecLod: {
    distances: [0, 10, 20, 30], presetDistances: { high: [0, 5, 15, 25] },
  } };
  const lower = tieredChain(extras);
  applyGraphicsVisibility(lower, "medium");
  assert.deepEqual(lower.nodes[0].children, [2]);
  const top = tieredChain(extras);
  applyGraphicsVisibility(top, "high");
  assert.deepEqual(top.nodes[0].children, [1]);
  assert.deepEqual(top.nodes[1].extras.worldSpecLod.distances, [0, 5, 15, 25]);
});

test("a chain whose near level is above the preset continues from its first delivered level", async () => {
  const authored = { worldSpecLod: { version: 1, distances: [0, 10, 20, 30] } };
  const medium = tieredChain(authored);
  assert.deepEqual(applyGraphicsVisibility(medium, "medium"), { omittedNodes: 0, omittedPrimitives: 0 });
  assert.deepEqual(medium, tieredChain(authored));

  // Levels are near, middle, coarse, far starting at 0, 10, 20, 30 m. Without
  // the near level the middle one starts at the eye and the others keep theirs.
  const low = tieredChain(authored);
  applyGraphicsVisibility(low, "low");
  assert.deepEqual(low.nodes[0].children, [2]);
  assert.deepEqual(low.nodes[2].extensions.MSFT_lod.ids, [3, 4]);
  assert.deepEqual(low.nodes[2].extras.worldSpecLod, { version: 1, distances: [0, 20, 30] });
  assert.deepEqual(low.nodes[2].scale, [2, 2, 2]);
  assert.equal(low.nodes[1].extensions.MSFT_lod, undefined);
  const again = structuredClone(low);
  applyGraphicsVisibility(again, "low");
  assert.deepEqual(again, low);

  const lowest = tieredChain(authored);
  applyGraphicsVisibility(lowest, "very-low");
  assert.deepEqual(lowest.nodes[0].children, [3]);
  assert.deepEqual(lowest.nodes[3].extensions.MSFT_lod.ids, [4]);
  assert.deepEqual(lowest.nodes[3].extras.worldSpecLod.distances, [0, 30]);

  const root = tieredChain(authored);
  root.scenes[0].nodes = [1];
  applyGraphicsVisibility(root, "very-low");
  assert.deepEqual(root.scenes[0].nodes, [3]);

  const coverage = tieredChain({ MSFT_screencoverage: [.5, .2, .1, 0] });
  applyGraphicsVisibility(coverage, "very-low");
  assert.deepEqual(coverage.nodes[3].extras.MSFT_screencoverage, [.1, 0]);

  // A renderer draws the tier's own near level where the omitted one stood.
  const loaded = await createRenderGltfLoader(undefined, { graphicsPreset: "very-low" }).parseAsync(JSON.stringify(tieredChain(authored)), "");
  assert.equal(loaded.scene.getObjectByName("near"), undefined);
  assert.equal(loaded.scene.getObjectByName("coarse").parent.name, "placement");
  assert.equal(loaded.scene.getObjectByName("far"), undefined);

  const single = tieredChain(authored);
  single.nodes[1].extensions.MSFT_lod.ids = [2];
  applyGraphicsVisibility(single, "very-low");
  assert.deepEqual(single.nodes[0].children, []);
});

test("a preset can state its own switch distances for the levels it delivers", () => {
  const authored = { worldSpecLod: { version: 1, distances: [0, 10, 20, 30],
    presetDistances: { low: [0, 7, 9], "very-low": [0, 5] } } };
  const medium = tieredChain(authored);
  applyGraphicsVisibility(medium, "medium");
  assert.deepEqual(medium.nodes[1].extras.worldSpecLod.distances, [0, 10, 20, 30]);
  const low = tieredChain(authored);
  applyGraphicsVisibility(low, "low");
  assert.deepEqual(low.nodes[2].extras.worldSpecLod.distances, [0, 7, 9]);
  // A staged low pack opened at a lower preset still finds that preset's entry.
  applyGraphicsVisibility(low, "very-low");
  assert.deepEqual(low.nodes[0].children, [3]);
  assert.deepEqual(low.nodes[3].extras.worldSpecLod.distances, [0, 5]);
  // The whole chain is delivered here, so the entry applies to all four levels.
  const whole = () => {
    const doc = tieredChain({ worldSpecLod: { version: 1, distances: [0, 10, 20, 30], presetDistances: { low: [0, 2, 4], "very-low": [0, 2, 4] } } });
    delete doc.nodes[1].extras.worldSpecMinGraphics;
    return doc;
  };
  assert.throws(() => applyGraphicsVisibility(whole(), "low"), /one value per delivered level/);
  // Only the middle level is above very low: near, coarse and far remain.
  const three = whole();
  applyGraphicsVisibility(three, "very-low");
  assert.deepEqual([three.nodes[1].extensions.MSFT_lod.ids, three.nodes[1].extras.worldSpecLod.distances], [[3, 4], [0, 2, 4]]);
  for (const distances of [[1, 5], [0, 5, 5], [0, "9"]]) {
    const invalid = tieredChain({ worldSpecLod: { version: 1, distances: [0, 10, 20, 30], presetDistances: { "very-low": distances } } });
    assert.throws(() => applyGraphicsVisibility(invalid, "very-low"), /presetDistances/);
  }
});

test("a mobile pack discards resources exclusive to omitted primitives and keeps shared and LOD resources", () => {
  const doc = {
    scenes: [{ nodes: [0], extras: { paintedLawn: { buffer: 3 }, superspec: { lighting: { version: 1,
      probes: { version: 1, encoding: "rgb16f", bufferView: 8 }, lightmapPages: [{ id: 0, version: 1, transport: 7, shadow: 9 }] } } } }],
    nodes: [{ mesh: 0, extensions: { MSFT_lod: { ids: [1] } } }, { mesh: 1 }],
    meshes: [{ primitives: [
      { attributes: { POSITION: 0 }, indices: 1, material: 0, extras: { superspecLightmapPage: 0 } },
      { attributes: { POSITION: 0 }, indices: 2, material: 1, extras: { worldSpecMinGraphics: "low" } },
    ] }, { primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 2 }] }],
    materials: [
      { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
      { normalTexture: { index: 1 } },
      { normalTexture: { index: 2 }, extras: { worldSpecSurface: { detailTexture: 0 } } },
    ],
    accessors: [{ bufferView: 0 }, { bufferView: 1 }, { bufferView: 2 }],
    textures: [{ source: 0 }, { source: 1 }, { source: 2 }],
    images: [{ bufferView: 3 }, { bufferView: 4 }, { bufferView: 5 }],
  };
  assert.deepEqual(applyGraphicsVisibility(doc, "very-low"), { omittedNodes: 0, omittedPrimitives: 1 });
  const resources = pruneMobileResources(doc);
  assert.equal(resources.prunedImages, 1);
  assert.deepEqual(doc.meshes[1].primitives[0], { attributes: { POSITION: 0 }, indices: 1, material: 1 });
  assert.equal(doc.materials[1].normalTexture.index, 1);
  assert.deepEqual(resources.views.map(view => view.bufferView).sort(), [0, 1, 3, 5, 7, 8, 9]);
  const indices = new Map([0, 1, 3, 5, 7, 8, 9].map((view, index) => [view, index]));
  for (const view of resources.views) view.bufferView = indices.get(view.bufferView);
  assert.deepEqual(doc.scenes[0].extras.superspec.lighting.probes, { version: 1, encoding: "rgb16f", bufferView: 5 });
  assert.deepEqual(doc.scenes[0].extras.superspec.lighting.lightmapPages[0], { id: 0, version: 1, transport: 4, shadow: 6 });
  assert.deepEqual(resources.raw, [{ buffer: 3 }]);
});

test("a mobile pack keeps every lightmap page a merged primitive's light coordinates name", () => {
  const page = id => ({ id, version: 1, transport: id, shadow: 10 + id });
  const doc = {
    scenes: [{ nodes: [0], extras: { superspec: { lighting: { version: 1, lightmapPages: [0, 1, 2, 3].map(page) } } } }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [
      { attributes: { POSITION: 0 }, indices: 1, extras: { superspecLightmapPages: [1, 2] } },
      { attributes: { POSITION: 0 }, indices: 1, extras: { superspecLightmapPage: 3 } },
    ] }],
    accessors: [{ bufferView: 20 }, { bufferView: 21 }],
  };
  pruneMobileResources(doc);
  // Page 0 is read by nothing; pages 1 and 2 are read through the merged primitive's third light coordinate.
  assert.deepEqual(doc.scenes[0].extras.superspec.lighting.lightmapPages.map(entry => entry.id), [1, 2, 3]);
});

test("a mobile pack keeps a material table's members and renumbers them with the materials", () => {
  const doc = {
    extras: { superspecMaterialTables: { version: 1, tables: [{ materials: [1, 3] }] } },
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 1, extras: { superspecMaterialTable: 0 } }] }],
    accessors: [{ bufferView: 20 }, { bufferView: 21 }],
    materials: [{ name: "unused" }, { name: "paint" }, { name: "unused too" }, { name: "stain" }],
  };
  pruneMobileResources(doc);
  // Material 3 is named only by the table; it stays, and the table follows the new numbering.
  assert.deepEqual(doc.materials.map(material => material.name), ["paint", "stain"]);
  assert.deepEqual(doc.extras.superspecMaterialTables.tables, [{ materials: [0, 1] }]);
  assert.equal(doc.meshes[0].primitives[0].material, 0);
});

test("mobile textures scale with their authored size and keep small images and strip edges legible", () => {
  const half = { textureScale: .5, maxDimension: 1024 }, quarter = { textureScale: .25, maxDimension: 512 };
  assert.deepEqual(mobileTextureSize(2048, 2048, half), { width: 1024, height: 1024 });
  assert.deepEqual(mobileTextureSize(2048, 2048, quarter), { width: 512, height: 512 });
  assert.deepEqual(mobileTextureSize(4096, 4096, half), { width: 1024, height: 1024 });
  assert.deepEqual(mobileTextureSize(4096, 32, quarter), { width: 512, height: 16 });
  assert.deepEqual(mobileTextureSize(196, 101, quarter), { width: 128, height: 66 });
  assert.deepEqual(mobileTextureSize(109, 19, quarter), { width: 109, height: 19 });
});
