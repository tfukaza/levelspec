import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { Document, NodeIO } from "@gltf-transform/core";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import sharp from "sharp";
import { entryBytes, readCityEntry } from "./city-data-textures.mjs";
import { stageMobileCity } from "./city-mobile-delivery.mjs";
import { stageCityTextureLods } from "./city-texture-lod.mjs";
import { stageCityWebDelivery } from "./city-web-delivery.mjs";
import { attachPaintedLawns } from "./painted-lawn-pack.mjs";
import { attachPublishedCamera } from "./published-camera.mjs";
import { preparePaintedLawns, readPreparedLawn } from "./painted-lawn-prep.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test("prepared lawn layers keep their order and reject changed receiver companions", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-lawn-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = "lawn.glb", companion = Buffer.from("staged receiver");
  const marks = Buffer.alloc(3 * 52);
  marks.writeFloatLE(3, 0);
  marks.writeFloatLE(5, 104);
  const dataSha256 = hash(marks), data = `lawn-marks-${dataSha256}.bin`;
  await Promise.all([writeFile(join(directory, source), companion), writeFile(join(directory, data), marks)]);
  const template = { source, sourceSha256: hash(companion), data, dataSha256, layers: [2, 0, 1] };
  const layers = await readPreparedLawn(directory, template);
  assert.deepEqual(layers.map(layer => layer.length), [104, 0, 52]);
  assert.equal(layers[0].readFloatLE(0), 3);
  assert.equal(layers[2].readFloatLE(0), 5);
  await writeFile(join(directory, source), "edited receiver");
  await assert.rejects(readPreparedLawn(directory, template), /recompile the stage/i);
});

const cli = process.env.SUPERSPEC_PAINT_LAWN_CLI;

test("authored brush patches survive delivery without changing brush bytes or stock glTF geometry", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-lawn-delivery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prototype = "grass-field-0", source = "lawn.glb";
  const receiver = Buffer.from("staged receiver"), marks = Buffer.alloc(3 * 52, 16);
  const stamp = await sharp({ create: { width: 1, height: 1, channels: 4, background: "#b1c147" } }).png().toBuffer();
  const dataSha256 = hash(marks), data = `lawn-marks-${dataSha256}.bin`;
  const sha256 = hash(stamp), atlas = `lawn-stamps-${sha256}.png`;
  const templates = { [prototype]: { source, sourceSha256: hash(receiver), data, dataSha256, layers: [2, 0, 1] } };
  await Promise.all([
    writeFile(join(directory, source), receiver), writeFile(join(directory, data), marks), writeFile(join(directory, atlas), stamp),
    writeFile(join(directory, "lawn-sources.json"), JSON.stringify({ version: 2, templates, atlas: { data: atlas, sha256 } })),
  ]);
  const positions = Buffer.from(Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0).buffer);
  const placements = [
    { prototype, position: [7, 2, 3], heading: 90, patch: "lawn-a" },
    { prototype, position: [8, 2, 3], heading: 90, patch: "lawn-a" },
    { prototype, position: [9, 2, 3], heading: 0, scale: 2, patch: "lawn-b" },
    { prototype, position: [6, 2, 3], heading: 45 },
  ];
  const publish = async (folder, authoredPlacements, camera) => {
    const path = join(directory, folder, "city.glb");
    const json = {
      asset: { version: "2.0" }, scenes: [{ nodes: [0], extras: { worldSpec: true } }],
      nodes: [{ name: "Stock turf", mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }], materials: [{ extras: { grassField: true } }],
      buffers: [{ uri: "geometry.bin", byteLength: positions.length }],
      bufferViews: [{ buffer: 0, byteLength: positions.length }],
      accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] }],
    };
    if (camera) attachPublishedCamera(json.scenes[0].extras, camera);
    await attachPaintedLawns(json, directory, join(directory, folder, "data"), "data", authoredPlacements);
    await writeFile(join(directory, folder, "geometry.bin"), positions);
    await writeFile(path, entryBytes(json, Buffer.alloc(0)));
    return path;
  };
  const camera = { grassBlur: { radiusPixels: 2.6, patch: "lawn-a" } };
  assert.throws(() => attachPublishedCamera({}, { grassBlur: { radiusPixels: 25 } }), /camera\.grassBlur\.radiusPixels/);
  const original = await publish("core", placements, camera);
  const legacy = await publish("anonymous", placements.map(({ patch, ...props }) => props));
  const readLawn = async path => {
    const { json } = readCityEntry(await readFile(path));
    const record = json.scenes[0].extras.paintedLawn, uri = record && json.buffers[record.buffer].uri;
    return { json, record, uri, bytes: uri && await readFile(join(dirname(path), uri)) };
  };
  const named = await readLawn(original), unnamed = await readLawn(legacy);
  assert.equal(named.record.version, 1);
  assert.equal(named.uri, unnamed.uri);
  assert.deepEqual(named.bytes, unnamed.bytes);
  assert.deepEqual(named.record.beds[0].placements.map(placement => placement.patch), ["lawn-a", "lawn-a", "lawn-b", undefined]);
  const bin = Buffer.alloc(8 + positions.length);
  bin.writeUInt32LE(positions.length);
  bin.write("BIN\0", 4);
  positions.copy(bin, 8);
  for (const { json, record } of [named, unnamed]) {
    const stockGltf = structuredClone(json);
    delete stockGltf.buffers[0].uri;
    const stock = await new GLTFLoader().parseAsync(Uint8Array.from(entryBytes(stockGltf, bin)).buffer, "");
    assert.deepEqual(Array.from(stock.scene.children[0].geometry.getAttribute("position").array),
      Array.from(new Float32Array(positions.buffer, positions.byteOffset, 9)));
    // A v1 reader projects only the original transform fields when it instantiates brushes.
    assert.deepEqual(record.beds[0].placements.map(({ position, heading, scale }) => ({ position, heading, scale })),
      unnamed.record.beds[0].placements);
  }
  const web = join(directory, "web", "city.glb"), streaming = join(directory, "stream", "city.glb");
  const low = join(directory, "low", "city.glb"), veryLow = join(directory, "very-low", "city.glb");
  const cacheDirectory = join(directory, "cache");
  await mkdir(cacheDirectory);
  const retained = [web, streaming, low], fallback = [veryLow];
  const stages = [
    stageCityWebDelivery(original, web),
    stageCityTextureLods({ source: original, destination: streaming, cacheDirectory }),
    stageMobileCity(original, low, "low", { prepareClusters: false }),
    stageMobileCity(original, veryLow, "very-low", { prepareClusters: false }),
  ];
  const native = process.env.SUPERSPEC_TEXTURE_TEST_CLI;
  if (native) for (const [preset, output] of [["low", retained], ["very-low", fallback]]) {
    const path = join(directory, preset + "-ktx2", "city.glb");
    output.push(path);
    stages.push(stageMobileCity(original, path, preset, {
      prepareClusters: false, gpuTextures: { cli: native, cacheDirectory },
    }));
  }
  await Promise.all(stages);
  for (const path of retained) {
    const { record, bytes, json } = await readLawn(path);
    assert.deepEqual(record.beds, named.record.beds);
    assert.deepEqual(record.atlas, named.record.atlas);
    assert.deepEqual(bytes, named.bytes);
    assert.deepEqual(json.scenes[0].extras.superspec.camera, camera);
  }
  for (const path of fallback) {
    const { record, json } = await readLawn(path);
    assert.equal(record, undefined);
    assert.ok(json.nodes.some(node => node.name === "Stock turf" && node.mesh === 0));
  }
});

test("native and previous staged lawn routes produce the same draw rows and raster channels", { skip: !cli }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-lawn-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = "lawn.glb", prototype = "grass-field-test";
  const doc = new Document(), buffer = doc.createBuffer();
  const primitive = doc.createPrimitive();
  for (const [name, vectors] of Object.entries({
    POSITION: [0, 0, 0, 0.06, 0, 0.03, 0, 0.06, 0.02, 0.06, 0.06, 0.01],
    NORMAL: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    COLOR_0: [0.25, 0.5, 0, 0, 0.25, 0, 0.25, 0.5, 0.25, 0, 0.25, 0.25],
  })) {
    primitive.setAttribute(name, doc.createAccessor().setType("VEC3").setArray(Float32Array.from(vectors)).setBuffer(buffer));
  }
  const scene = doc.createScene().setExtras({ treeSpecPaintedLawn: { version: 1, width: 0.06, depth: 0.06 } });
  scene.addChild(doc.createNode().setMesh(doc.createMesh().addPrimitive(primitive)));
  doc.getRoot().setDefaultScene(scene);
  await writeFile(join(directory, source), await new NodeIO().writeBinary(doc));
  const legacy = { [prototype]: source }, native = await preparePaintedLawns(directory, cli, legacy);
  const placements = [{ prototype, position: [4, 2, 3], heading: 90 }];
  async function publish(sources) {
    const json = { scenes: [{ extras: {} }], buffers: [] };
    await writeFile(join(directory, "lawn-sources.json"), JSON.stringify(sources));
    await attachPaintedLawns(json, directory, join(directory, "resources"), "resources", placements);
    return { json, bytes: await readFile(join(directory, json.buffers[0].uri)) };
  }
  const read = (bytes, range) => bytes.subarray(range.byteOffset, range.byteOffset + range.byteLength);
  const old = await publish(legacy), prepared = await publish(native);
  const expose = async ({ json, bytes }) => {
    const record = json.scenes[0].extras.paintedLawn;
    return {
      version: record.version,
      atlas: await sharp(read(bytes, record.atlas)).raw().toBuffer(),
      beds: record.beds.map(bed => ({ placements: bed.placements, layers: bed.layers.map(range => read(bytes, range)) })),
    };
  };
  assert.deepEqual(await expose(prepared), await expose(old));
});
