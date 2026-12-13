import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { cityCompanionUris, entryBytes, readCityEntry, settleDeliveredTier, settlePublishedFiles } from "./city-data-textures.mjs";
import { publishMaterialPages } from "./material-pages.mjs";
import { publishGeometryPages } from "./geometry-pages.mjs";

const align = n => Math.ceil(n / 4) * 4;

// One packed companion buffer holds a page-sized texture and an authored two-level chain, as a
// packed tier leaves it. Each page step moves part of that buffer out and stores what remains.
async function packedTier(root) {
  const directory = join(root, "tier");
  const png = await sharp({ create: { width: 513, height: 65, channels: 3, background: "#5a7d3c" } }).png().toBuffer();
  const quad = (z) => ({
    positions: Buffer.from(new Float32Array([0, 0, z, 1, 0, z, 1, 1, z, 0, 1, z]).buffer),
    uvs: Buffer.from(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]).buffer),
    indices: Buffer.from(new Uint16Array([0, 1, 2, 0, 2, 3]).buffer),
  });
  const chunks = [], views = [];
  const add = (bytes, extra = {}) => {
    const byteOffset = chunks.reduce((n, c) => n + c.length, 0);
    chunks.push(bytes, Buffer.alloc(align(bytes.length) - bytes.length));
    return views.push({ buffer: 0, byteOffset, byteLength: bytes.length, ...extra }) - 1;
  };
  const image = add(png);
  const accessors = [], meshes = [];
  for (const level of [quad(0), quad(0)]) {
    const position = accessors.push({ bufferView: add(level.positions, { target: 34962 }), componentType: 5126, count: 4, type: "VEC3",
      min: [0, 0, 0], max: [1, 1, 0] }) - 1;
    const uv = accessors.push({ bufferView: add(level.uvs, { target: 34962 }), componentType: 5126, count: 4, type: "VEC2" }) - 1;
    const indices = accessors.push({ bufferView: add(level.indices, { target: 34963 }), componentType: 5123, count: 6, type: "SCALAR" }) - 1;
    meshes.push({ primitives: [{ attributes: { POSITION: position, TEXCOORD_0: uv }, indices, material: 0 }] });
  }
  const bytes = Buffer.concat(chunks), uri = "scene-data/packed.bin";
  await mkdir(join(directory, "scene-data"), { recursive: true });
  await writeFile(join(directory, uri), bytes);
  const json = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [
      { mesh: 0, extras: { objectId: "panel", worldSpecLod: { version: 1, distances: [0, 20] } }, extensions: { MSFT_lod: { ids: [1] } } },
      { mesh: 1, extras: { objectId: "panel" } },
    ],
    meshes, accessors, bufferViews: views, buffers: [{ uri, byteLength: bytes.length }],
    samplers: [{ wrapS: 10497, minFilter: 9987 }],
    images: [{ bufferView: image, mimeType: "image/png" }], textures: [{ sampler: 0, source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] };
  const path = join(directory, "scene.glb");
  await writeFile(path, entryBytes(json, Buffer.alloc(0)));
  // Packing records the companions it published, as the tier packer does.
  await settlePublishedFiles(path, json);
  return { path, tier: directory };
}

async function shippedFiles(directory) {
  const files = [];
  async function walk(folder, prefix) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (item.isDirectory()) await walk(join(folder, item.name), prefix + item.name + "/");
      else files.push(prefix + item.name);
    }
  }
  await walk(directory, "");
  return files;
}

test("a companion one page step stores and the next step replaces leaves the tier folder", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-page-companions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path, tier } = await packedTier(directory);
  const material = await publishMaterialPages(path, join(directory, "cache"));
  assert.ok(material.pairs > 0, "the texture should take material pages");
  const afterMaterial = cityCompanionUris(readCityEntry(await readFile(path)).json);
  const storedRemainder = [...afterMaterial].find(uri => uri.startsWith("material-pages/") && uri.endsWith(".bin"));
  assert.ok(storedRemainder, "material paging should store the packed buffer's remaining geometry");
  const geometry = await publishGeometryPages(path);
  assert.ok(geometry.geometries > 0, "the authored chain should take geometry pages");
  const referenced = cityCompanionUris(readCityEntry(await readFile(path)).json);
  assert.ok(!referenced.has(storedRemainder), "geometry paging should replace the buffer material paging stored");
  const removed = await settleDeliveredTier(path);
  assert.ok(Array.isArray(removed));
  const shipped = await shippedFiles(tier);
  assert.ok(!shipped.includes(storedRemainder));
  for (const uri of referenced) assert.ok(shipped.includes(uri), `${uri} should still ship`);
});

test("a page step keeps a companion that a sibling entry in the same folder still references", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-page-siblings-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const { path, tier } = await packedTier(directory);
  await publishMaterialPages(path, join(directory, "cache"));
  const { json } = readCityEntry(await readFile(path));
  const storedRemainder = [...cityCompanionUris(json)].find(uri => uri.startsWith("material-pages/") && uri.endsWith(".bin"));
  // Another published entry beside this one shares the stored buffer.
  const sibling = join(tier, "sibling.glb");
  const shared = { asset: { version: "2.0" }, buffers: [{ uri: storedRemainder, byteLength: 4 }] };
  await writeFile(sibling, entryBytes(shared, Buffer.alloc(0)));
  await settlePublishedFiles(sibling, shared);
  await publishGeometryPages(path);
  assert.ok((await shippedFiles(tier)).includes(storedRemainder));
});
