import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createRenderGltfLoader } from "../../adapters/three/src/gltfLoader.ts";
import { restoreNodeProvenance } from "../../adapters/three/src/nodeProvenance.ts";
import { cityCompanionUris, entryBytes, readCityEntry } from "../world-delivery/city-data-textures.mjs";
import { stageMobileCity } from "../world-delivery/city-mobile-delivery.mjs";

const source = { column: 3, end: 148, line: 5, offset: 83 };
const part = "part/frame/frame/front";
const artifact = "a08c385a594e24af02f0d8daca0a7e9a05ecce5d42bfeeeb812805ea4fd2df3d";
const left = "office-01/window";
const right = "office-02/window";

function fixture() {
  return {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{
      mesh: 0, translation: [1, 0, 0], extras: { worldSpecMinGraphics: "high", dynamic: true },
    }, { mesh: 0, translation: [2, 0, 0] }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{
      bufferView: 0, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0],
    }],
    buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
    extras: { superspec: { schemaVersion: 1, nodeProvenance: {
      version: 1, strings: [left, part, artifact, right], sources: [source],
      nodes: [[0, 0, 1, 0, 2], [1, 3, 1, 0, 2]],
    } } },
  };
}

function identity(owner) {
  return { objectId: owner, meshId: `${owner}/${part}`, source, meshArtifactId: artifact, collidable: false };
}

function glb(document) {
  const chunk = Buffer.alloc(8 + 36);
  chunk.writeUInt32LE(36, 0);
  chunk.write("BIN\0", 4);
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((value, index) => chunk.writeFloatLE(value, 8 + index * 4));
  return entryBytes(document, chunk);
}

test("restores full source identity in the shared viewer and delivery reader", async () => {
  const bytes = glb(fixture());
  const { json } = readCityEntry(bytes);
  assert.deepEqual(json.nodes.map(node => node.name), [`${left}/${part}`, `${right}/${part}`]);
  assert.deepEqual(json.nodes[0].extras, { ...identity(left), worldSpecMinGraphics: "high", dynamic: true });
  assert.deepEqual(json.nodes[1].extras, identity(right));
  assert.notEqual(json.nodes[0].extras.source, json.nodes[1].extras.source);
  assert.deepEqual(json.extras.superspec, { schemaVersion: 1 });

  const loader = createRenderGltfLoader(undefined, { graphicsPreset: "high" });
  const loaded = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  assert.deepEqual(loaded.scene.children.map(node => node.userData.meshId), [`${left}/${part}`, `${right}/${part}`]);
  assert.deepEqual(loaded.scene.children[1].userData.source, source);

  const low = await createRenderGltfLoader(undefined, { graphicsPreset: "low" }).parseAsync(Uint8Array.from(bytes).buffer, "");
  assert.deepEqual(low.scene.children.map(node => node.userData.objectId), [right]);

  const original = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, "");
  assert.deepEqual(original.scene.children.map(node => node.position.x), [1, 2]);
  assert.ok(original.scene.children.every(node => node.isMesh && node.geometry.attributes.position.count === 3));
});

test("invalid table references and conflicting inline provenance fail before traversal", () => {
  for (const invalid of [99, -1, 0.5, "0"]) {
    const doc = fixture();
    doc.extras.superspec.nodeProvenance.nodes[0][2] = invalid;
    assert.throws(() => restoreNodeProvenance(doc), /node provenance row/);
  }
  const conflict = fixture();
  conflict.nodes[0].extras.objectId = "wrong";
  assert.throws(() => restoreNodeProvenance(conflict), /Conflicting inline/);
  const ordinary = { nodes: [{ name: "unsplit-prop" }] };
  restoreNodeProvenance(ordinary);
  assert.deepEqual(ordinary, { nodes: [{ name: "unsplit-prop" }] });
});

test("delivery rebuilds compact node references after filtering and reordering", () => {
  const { json, tail, compactProvenance } = readCityEntry(glb(fixture()));
  assert.equal(compactProvenance, true);
  json.nodes = [{ name: "inserted group", children: [1] }, json.nodes[1]];
  json.scenes[0].nodes = [0];
  const packed = entryBytes(json, tail, { compactProvenance });
  const inline = entryBytes(json, tail);
  assert.ok(packed.length < inline.length);
  const raw = JSON.parse(packed.toString("utf8", 20, 20 + packed.readUInt32LE(12)));
  const table = raw.extras.superspec.nodeProvenance;
  assert.deepEqual(table.nodes.map(row => row[0]), [1]);
  assert.ok(!table.strings.includes(left));
  assert.deepEqual(readCityEntry(packed).json, json);
  assert.deepEqual(readCityEntry(packed).tail, tail);
  assert.equal(readCityEntry(inline).compactProvenance, false);
  raw.extras.superspec.nodeProvenance.strings.push("receivers/source.json");
  assert.deepEqual([...cityCompanionUris(raw)], []);
});

test("mobile publication retains compact identity for the visible placement", async t => {
  const root = await mkdtemp(join(tmpdir(), "superspec-packed-owners-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const input = join(root, "native.glb"), output = join(root, "low", "scene.glb");
  const document = fixture();
  document.scenes[0].extras = { worldSpec: true };
  const original = glb(document);
  await writeFile(input, original);
  await stageMobileCity(input, output, "low");
  const result = readCityEntry(await readFile(output));
  assert.equal(result.compactProvenance, true);
  const drawable = result.json.nodes.filter(node => node.mesh !== undefined);
  assert.equal(drawable.length, 1);
  assert.deepEqual(drawable[0].extras, identity(right));
  assert.deepEqual(drawable[0].translation, [2, 0, 0]);
  assert.deepEqual(await readFile(input), original);
});
