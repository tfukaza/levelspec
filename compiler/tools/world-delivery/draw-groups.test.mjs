import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entryBytes, readBufferRange, readCityEntry } from "./city-data-textures.mjs";
import { publishDrawGroups } from "./draw-groups.mjs";
import { stageMobileCity } from "./city-mobile-delivery.mjs";
import { checkLosslessTechniques } from "../delivery/lossless-steps.mjs";
import { readDecodedGeometryView } from "./geometry-reader.mjs";

const triangle = offset => Buffer.from(new Float32Array([offset, 0, 0, offset + 1, 0, 0, offset, 1, 0]).buffer);
const normals = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]).buffer);
const indices = Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer);

/** A published entry: a lighting blob between the geometry of `count` triangles, planned as one group. */
async function entry(directory, count, { plan = true, placed = false, owner = () => "wall", stained = false } = {}) {
  const blob = Buffer.from("probe volume bytes that stay");
  const blocks = [], bufferViews = [], accessors = [], meshes = [], nodes = [];
  let length = 0;
  const view = bytes => {
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - bytes.length % 4) % 4)]);
    blocks.push(padded);
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    length += padded.length;
    return bufferViews.length - 1;
  };
  for (let i = 0; i < count; i++) {
    if (i === 1) view(blob);
    const position = accessors.push({ bufferView: view(triangle(i * 2)), type: "VEC3", componentType: 5126, count: 3, min: [i * 2, 0, 0], max: [i * 2 + 1, 1, 0] }) - 1;
    const normal = accessors.push({ bufferView: view(normals), type: "VEC3", componentType: 5126, count: 3 }) - 1;
    const index = accessors.push({ bufferView: view(indices), type: "SCALAR", componentType: 5123, count: 3 }) - 1;
    meshes.push({ primitives: [{ attributes: { POSITION: position, NORMAL: normal }, indices: index, material: stained && i === count - 1 ? 1 : 0 }] });
    nodes.push({ name: `wall/${i}`, mesh: i, extras: { meshId: `wall/${i}`, objectId: owner(i) }, ...(placed && { translation: [0, i, 0] }) });
  }
  nodes.push({ name: "root", children: nodes.map((_, i) => i) });
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [count], extras: { worldSpec: { lighting: { bufferView: 3 } } } }],
    buffers: [{ byteLength: length }], bufferViews, accessors, meshes, nodes,
    materials: [{ name: "paint", pbrMetallicRoughness: { roughnessFactor: .8 } }, ...(stained ? [{ name: "stain", pbrMetallicRoughness: { roughnessFactor: .3 } }] : [])],
    extras: plan ? { superspecDrawPlan: { version: 1, cellMeters: 16,
      summary: { sourceDraws: count, plannedDraws: stained ? 2 : 1, materialClassDraws: 1, owners: [] },
      groups: stained ? [
        { id: "draw-0", strategy: "merged", pass: "opaque", materialClass: "c", triangles: count - 1, cell: [0, 0, 0],
          members: nodes.slice(0, count - 1).map(node => node.name), bounds: [[0, 0, 0], [count * 2 - 1, 1, 0]] },
        { id: "draw-1", strategy: "single", pass: "opaque", materialClass: "c", triangles: 1, cell: [0, 0, 0], blocker: "unique-material",
          members: [nodes[count - 1].name], bounds: [[count * 2 - 2, 0, 0], [count * 2 - 1, 1, 0]] },
      ] : [{ id: "draw-0", strategy: "merged", pass: "opaque", materialClass: "c", triangles: count,
        members: nodes.slice(0, count).map(node => node.name), bounds: [[0, 0, 0], [count * 2, 1, 0]] }] } } : {},
  };
  const header = Buffer.alloc(8);
  header.writeUInt32LE(length);
  header.write("BIN\0", 4);
  const path = join(directory, "scene.glb");
  await writeFile(path, entryBytes(json, Buffer.concat([header, ...blocks])));
  return { path, blob };
}

async function floats(json, tail, directory, accessor) {
  const { bufferView, count } = json.accessors[accessor];
  const bytes = await readBufferRange(json, tail, directory, json.bufferViews[bufferView]);
  return Array.from({ length: count * 3 }, (_, i) => bytes.readFloatLE(i * 4));
}

test("a published tier ships each planned group as one draw and drops the geometry it replaced", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path, blob } = await entry(directory, 3);
  const before = (await readFile(path)).length;
  const report = await publishDrawGroups(path);
  assert.deepEqual([report.groups, report.mergedDraws, report.sourceDraws], [1, 3, 3]);

  const { json, tail } = readCityEntry(await readFile(path));
  const root = json.nodes[json.scenes[0].nodes[0]];
  assert.equal(root.children.length, 1);
  const merged = json.nodes[root.children[0]], [part] = json.meshes[merged.mesh].primitives;
  assert.equal(merged.extras.objectId, "wall");
  assert.equal(merged.extras.superspecDrawGroup.sourceDraws, 3);
  assert.deepEqual(await floats(json, tail, directory, part.attributes.POSITION),
    [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0, 4, 0, 0, 5, 0, 0, 4, 1, 0]);
  assert.deepEqual(json.accessors[part.attributes.POSITION].max, [5, 1, 0]);
  assert.equal(json.accessors[part.indices].count, 9);

  // The lighting record still finds its bytes, now earlier in a smaller embedded chunk.
  const lighting = json.bufferViews[json.scenes[0].extras.worldSpec.lighting.bufferView];
  assert.deepEqual(await readBufferRange(json, tail, directory, lighting), blob);
  assert.ok(json.buffers[0].byteLength <= Math.ceil(blob.length / 4) * 4);
  const stored = await readdir(join(directory, "draw-groups"));
  assert.equal(stored.length, 1);
  const total = (await readFile(path)).length + (await readFile(join(directory, "draw-groups", stored[0]))).length;
  assert.equal(total - before, report.additionalBytes);

  // The delivered plan keeps its summary and no longer lists members.
  assert.equal(json.extras.superspecDrawPlan.summary.sourceDraws, 3);
  assert.equal(json.extras.superspecDrawPlan.groups, undefined);
  assert.equal(json.scenes[0].extras.worldSpecDrawGroups.groups, 1);
});

test("a published tier draws materials of one structure as one table unless the tier opts out", async t => {
  const drawn = async opt => {
    const directory = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const { path } = await entry(directory, 3, { stained: true });
    await publishDrawGroups(path, opt);
    const { json } = readCityEntry(await readFile(path));
    return json.nodes[json.scenes[0].nodes[0]].children.map(child => json.meshes[json.nodes[child].mesh].primitives[0]);
  };
  const [table, ...rest] = await drawn();
  assert.equal(rest.length, 0, "paint and stain share one draw by default");
  assert.equal(table.extras.superspecMaterialTable, 0);
  assert.equal((await drawn({ materialTables: false })).length, 2, "an opted-out tier keeps a draw per material");
});

test("the stage is repeatable and leaves a scene without a plan untouched", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path } = await entry(directory, 2);
  await publishDrawGroups(path);
  const published = await readFile(path);
  assert.ok((await publishDrawGroups(path)).existing);
  assert.deepEqual(await readFile(path), published);

  const plain = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
  t.after(() => rm(plain, { recursive: true, force: true }));
  const unplanned = await entry(plain, 2, { plan: false });
  const original = await readFile(unplanned.path);
  assert.deepEqual(await publishDrawGroups(unplanned.path), { planned: false, additionalBytes: 0 });
  assert.deepEqual(await readFile(unplanned.path), original);
});

test("a staged tier executes the plan for placed draws its own batching leaves apart", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path } = await entry(directory, 3, { placed: true });
  const output = join(directory, "low", "scene.glb");
  const report = await stageMobileCity(path, output, "low");
  assert.deepEqual([report.drawGroups.groups, report.drawGroups.mergedDraws], [1, 3]);
  const { json } = readCityEntry(await readFile(output));
  const drawable = json.nodes.filter(node => node.mesh !== undefined);
  assert.equal(drawable.length, 1);
  assert.equal(drawable[0].extras.superspecDrawGroup.sourceDraws, 3);
  assert.equal(drawable[0].translation, undefined);
  assert.equal(json.accessors[json.meshes[drawable[0].mesh].primitives[0].indices].count, 9);
  // The later publication stage finds the plan already executed.
  assert.ok((await publishDrawGroups(output)).existing);

  // An entity that opts out of batching on the tier keeps its draws.
  const apart = join(directory, "apart", "scene.glb");
  await stageMobileCity(path, apart, "low", { graphicsDelivery: { version: 1, tiers: {}, entities: {},
    profiles: { default: { low: { batchStatic: false } } } } });
  assert.equal(readCityEntry(await readFile(apart)).json.nodes.filter(node => node.mesh !== undefined).length, 3);
});

test("an authored tier packs with its draws and vertices unchanged and refuses an atlas", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path } = await entry(directory, 3, { plan: false, placed: true });
  const source = readCityEntry(await readFile(path)).json;
  for (const preset of ["medium", "high"]) {
    const output = join(directory, preset, "scene.glb");
    await stageMobileCity(path, output, preset);
    const { json } = readCityEntry(await readFile(output));
    const drawable = json.nodes.filter(node => node.mesh !== undefined);
    assert.equal(drawable.length, 3);
    assert.deepEqual(drawable.map(node => node.translation), source.nodes.filter(node => node.mesh !== undefined).map(node => node.translation));
    for (const mesh of json.meshes) for (const primitive of mesh.primitives) {
      const position = json.accessors[primitive.attributes.POSITION];
      assert.deepEqual([position.componentType, position.type, position.count], [5126, "VEC3", 3]);
    }
    await assert.rejects(stageMobileCity(path, join(directory, preset + "-atlas", "scene.glb"), preset, { atlas: true }), /reduced or minimal packing tier|needs reduced textures/);
  }
});

test("every tier stages its plan with material tables and accounts for each lossless step", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path } = await entry(directory, 3, { stained: true });
  for (const preset of ["ultra", "high", "medium", "low", "very-low"]) {
    const output = join(directory, preset, "scene.glb");
    const report = await stageMobileCity(path, output, preset);
    const { json, tail } = readCityEntry(await readFile(output));
    const drawable = json.nodes.filter(node => node.mesh !== undefined);
    assert.equal(drawable.length, 1, `${preset} draws paint and stain as one table`);
    const [table] = json.meshes[drawable[0].mesh].primitives;
    assert.equal(table.extras.superspecMaterialTable, 0);
    // Each material's triangles still end where its range says, whatever the tier quantizes.
    const view = async accessor => {
      const { bufferView, componentType, count, byteOffset = 0 } = json.accessors[accessor];
      const bytes = await readDecodedGeometryView(json, tail, join(directory, preset), bufferView);
      const stride = json.bufferViews[bufferView].byteStride ?? (componentType === 5123 ? 2 : 4);
      return Array.from({ length: count }, (_, i) => componentType === 5123 ? bytes.readUInt16LE(i * stride + byteOffset)
        : componentType === 5125 ? bytes.readUInt32LE(i * stride + byteOffset) : bytes.readFloatLE(i * stride + byteOffset));
    };
    const [slots, indices] = [await view(table.attributes._SUPERSPEC_MATERIAL_SLOT), await view(table.indices)];
    let start = 0;
    for (const [slot, end] of table.extras.superspecMaterialRanges) {
      assert.ok(indices.slice(start, end).every(index => slots[index] === slot), `${preset} keeps slot ${slot}'s triangles in its range`);
      start = end;
    }
    assert.equal(start, indices.length);
    if (report.techniques.lossy.geometry !== "full")
      assert.equal(json.accessors[table.attributes.NORMAL].componentType, 5120, `${preset} quantizes the table's normals`);
    assert.equal(report.techniques.lossless.drawPlan, "applied");
    assert.equal(report.techniques.lossless.materialTables, "applied");
    assert.match(report.techniques.lossless.lightmapCompression, /^not-applicable: /, "the fixture has no lightmap pages");
    assert.doesNotThrow(() => checkLosslessTechniques(report.techniques, preset));
    assert.equal(report.techniques.lossy.level, preset);
  }
  // A diagnosis may leave a step out; the report says so and the check accepts it.
  const skipped = await stageMobileCity(path, join(directory, "diagnosis", "scene.glb"), "high", { skipLossless: ["materialTables"] });
  assert.equal(skipped.techniques.lossless.materialTables, "opted-out");
  assert.equal(readCityEntry(await readFile(join(directory, "diagnosis", "scene.glb"))).json.nodes.filter(node => node.mesh !== undefined).length, 2);
  assert.doesNotThrow(() => checkLosslessTechniques(skipped.techniques, "high"));
  // A report that leaves a step out without the opt-out fails, naming the tier and step.
  const { meshopt, ...partial } = skipped.techniques.lossless;
  assert.throws(() => checkLosslessTechniques({ lossless: partial }, "High (high)"), { message: "High (high) skipped the lossless meshopt step without an opt-out." });
  await assert.rejects(stageMobileCity(path, join(directory, "unknown", "scene.glb"), "high", { skipLossless: ["guesswork"] }), /Unknown lossless step guesswork/);
});

test("entities of one delivery profile share a planned draw unless the tier still reduces each", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-draw-groups-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path } = await entry(directory, 4, { placed: true, owner: i => i < 2 ? "bay-a" : "bay-b" });
  const staged = async (name, bays) => {
    const output = join(directory, name, "scene.glb");
    await stageMobileCity(path, output, "low", { graphicsDelivery: { version: 1, tiers: {}, entities: { "bay-*": "bays" },
      profiles: { default: { low: {} }, bays: { low: bays } } } });
    return readCityEntry(await readFile(output)).json.nodes.filter(node => node.mesh !== undefined);
  };
  const [joined] = await staged("joined", { batchSpatialMeters: 40 });
  assert.equal(joined.extras.superspecDrawGroup.sourceDraws, 4);
  assert.deepEqual(joined.extras.superspecDrawGroup.sources.map(source => source.objectId), ["bay-a", "bay-a", "bay-b", "bay-b"]);
  // A profile that thins triangles per entity keeps each entity's draw to itself.
  const reduced = await staged("reduced", { batchSpatialMeters: 40, triangleFraction: 0.5, simplifyErrorMeters: 0.01 });
  assert.deepEqual(reduced.map(node => node.extras.objectId).sort(), ["bay-a", "bay-b"]);
  // A flat finish on the tier leaves the entities in one draw.
  const flat = await staged("flat", { surface: "flat", batchStatic: true });
  assert.equal(flat.length, 1);
  assert.deepEqual([...new Set(flat[0].extras.worldSpecStaticBatch.sources.map(source => source.objectId))], ["bay-a", "bay-b"]);
});
