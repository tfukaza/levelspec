import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { entryBytes, readCityEntry } from "./city-data-textures.mjs";
import { stageCityWebDelivery } from "./city-web-delivery.mjs";
import { stageMobileCity } from "./city-mobile-delivery.mjs";
import { textureImage } from "../delivery/material-resources.mjs";
import { bakedLightingResources } from "../../adapters/three/src/lighting/bakedResources.ts";

test("web delivery rewrites aligned buffer views and keeps every decoded texel and non-image byte", async t => {
  const root = await mkdtemp(join(tmpdir(), "superspec-web-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "core"));
  const source = join(root, "core", "city.glb"), destination = join(root, "web", "city.glb");
  const pixels = Buffer.alloc(128 * 128 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = i >>> 4; pixels[i + 1] = 96; pixels[i + 2] = 180; pixels[i + 3] = i % 12 ? 255 : 0;
  }
  const png = await sharp(pixels, { raw: { width: 128, height: 128, channels: 4 } }).png({ compressionLevel: 0 }).toBuffer();
  const pad = Buffer.alloc((4 - png.length % 4) % 4);
  const geometry = Buffer.from([1, 0, 2, 0, 3, 0, 0, 0]);
  const transport = Buffer.from([0, 56, 0, 52, 0, 48, 0, 60]);
  const shadow = Buffer.from([128]);
  const offsetBefore = png.length + pad.length;
  const combined = Buffer.concat([png, pad, geometry, transport, shadow]);
  const lightmap = { version: 2, width: 1, height: 1, transport: 2, shadow: 3, direction: [0, 0, 1], complete: true };
  const glb = entryBytes({ asset: { version: "2.0" }, scenes: [{ nodes: [], extras: { worldSpec: true, worldSpecStaticLighting: lightmap } }],
    nodes: [], meshes: [], materials: [],
    buffers: [{ uri: "part.bin", byteLength: combined.length }],
    bufferViews: [{ buffer: 0, byteLength: png.length }, { buffer: 0, byteOffset: offsetBefore, byteLength: geometry.length },
      { buffer: 0, byteOffset: offsetBefore + geometry.length, byteLength: transport.length },
      { buffer: 0, byteOffset: offsetBefore + geometry.length + transport.length, byteLength: shadow.length }],
    images: [{ mimeType: "image/png", bufferView: 0 }], textures: [{ source: 0 }, { source: 0 }],
    accessors: [{ bufferView: 1, componentType: 5123, count: 4, type: "SCALAR" }],
  }, Buffer.alloc(0));
  await writeFile(source, glb);
  await writeFile(join(root, "core", "part.bin"), combined);
  const report = await stageCityWebDelivery(source, destination);
  assert.equal(report.converted, 1);
  assert.ok(report.deliveryBytes < report.originalBytes);
  const { json } = readCityEntry(await readFile(destination));
  assert.deepEqual(json.extensionsRequired, ["EXT_texture_webp"]);
  assert.deepEqual(json.textures, Array.from({ length: 2 }, () => ({ extensions: { EXT_texture_webp: { source: 0 } } })));
  const packed = await readFile(join(root, "web", json.buffers[0].uri));
  const offset = json.bufferViews[1].byteOffset;
  assert.equal(offset % 4, 0);
  assert.deepEqual(packed.subarray(offset), Buffer.concat([geometry, transport, shadow]));
  assert.deepEqual(json.scenes[0].extras.worldSpecStaticLighting, lightmap);
  const decoded = await sharp(packed.subarray(0, json.bufferViews[0].byteLength)).ensureAlpha().raw().toBuffer();
  assert.deepEqual(decoded, pixels);
  assert.deepEqual(await readFile(join(root, "core", "part.bin")), combined);
  assert.deepEqual(await stageCityWebDelivery(source, destination), report);

  for (const tier of ["very-low", "low"]) {
    const delivery = join(root, tier, "city.glb");
    await stageMobileCity(source, delivery, tier, { prepareClusters: false });
    const { json: mobile } = readCityEntry(await readFile(delivery));
    const atlas = mobile.scenes[0].extras.worldSpecStaticLighting;
    assert.deepEqual(atlas, { ...lightmap, transport: 0, shadow: 1 });
    for (const [view, expected] of [[atlas.transport, transport], [atlas.shadow, shadow]]) {
      const { buffer, byteOffset = 0, byteLength } = mobile.bufferViews[view];
      const bytes = await readFile(join(root, tier, mobile.buffers[buffer].uri));
      assert.deepEqual(bytes.subarray(byteOffset, byteOffset + byteLength), expected);
    }
  }
});

test("web and both mobile publishers retain exact authored inputs while ordinary maps still scale", async t => {
  const root = await mkdtemp(join(tmpdir(), "superspec-live-delivery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const image = (width, height, red) => sharp({ create: { width, height, channels: 4,
    background: { r: red, g: 193, b: 74, alpha: 1 } } }).png().toBuffer();
  const [unused, ordinary, packed, linked, argumentOnly] = await Promise.all([
    image(32, 32, 31), image(260, 172, 93), image(271, 189, 157), image(137, 89, 212), image(181, 171, 105),
  ]);
  const positions = Buffer.from(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const uv = Buffer.from(Float32Array.from([0, 0, 1, 0, 0, 1]).buffer);
  const transport = Buffer.from([0, 56, 0, 52, 0, 48, 0, 60]);
  const shadow = Buffer.from([128]), probes = Buffer.alloc(36, 1);
  const records = [unused, ordinary, packed, linked, argumentOnly, positions, uv, transport, shadow, probes];
  const parts = [], bufferViews = [];
  let offset = 0;
  for (const bytes of records) {
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
    const pad = Buffer.alloc((4 - bytes.length % 4) % 4);
    parts.push(bytes, pad);
    offset += bytes.length + pad.length;
  }
  const lightmap = { version: 2, width: 1, height: 1, transport: 7, shadow: 8, direction: [0, 0, 1], complete: true };
  const bounce = { version: 2, origin: [0, 0, 0], dimensions: [1, 1, 1], spacing: 1, bufferView: 9 };
  const spec = { version: 1, live: [{ id: "lightFloor", arguments: {
    red: { texture: 2, channel: 1, scale: .5 }, green: { texture: 3, channel: 2, offset: .25 } } }],
    wgslImageViews: { "shared.png": 2, "linked.png": 3 } };
  const doc = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0],
    extras: { worldSpec: true, worldSpecStaticLighting: lightmap, worldSpecBounce: bounce } }],
  nodes: [{ mesh: 0 }], meshes: [{ primitives: [0, 1].map(material => ({ material, attributes: { POSITION: 0, TEXCOORD_0: 1 } })) }],
  materials: [{ name: "ordinary", pbrMetallicRoughness: { baseColorTexture: { index: 1 } } },
    { name: "authored", pbrMetallicRoughness: { baseColorTexture: { index: 2 } }, extras: { materialSpec: spec } }],
  images: [0, 1, 2, 4].map(bufferView => ({ bufferView, mimeType: "image/png" })),
  textures: [0, 1, 2, 3].map(source => ({ source })), bufferViews, buffers: [{ uri: "part.bin", byteLength: offset }],
  accessors: [{ bufferView: 5, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
    { bufferView: 6, componentType: 5126, count: 3, type: "VEC2" }] };
  await mkdir(join(root, "core"));
  const source = join(root, "core", "city.glb");
  const sceneSource = join(root, "core", "city-scene.glb");
  await writeFile(source, entryBytes(doc, Buffer.alloc(0)));
  doc.scenes[0].extras = { worldSpec: true, superspec: { lighting: { version: 1, lightmap, probes: bounce } } };
  await writeFile(sceneSource, entryBytes(doc, Buffer.alloc(0)));
  await writeFile(join(root, "core", "part.bin"), Buffer.concat(parts));
  const check = async (folder, scaled, gpu) => {
    const { json } = readCityEntry(await readFile(join(root, folder, "city.glb")));
    const bytesAt = async index => {
      const { buffer, byteOffset = 0, byteLength } = json.bufferViews[index];
      const bytes = await readFile(join(root, folder, json.buffers[buffer].uri));
      return bytes.subarray(byteOffset, byteOffset + byteLength);
    };
    const authored = json.materials.find(m => m.name === "authored");
    const { live, wgslImageViews } = authored.extras.materialSpec;
    const argument = live[0].arguments.red;
    assert.deepEqual(argument, { texture: scaled ? 1 : 2, channel: 1, scale: .5 });
    assert.equal(authored.pbrMetallicRoughness.baseColorTexture.index, argument.texture);
    const map = material => json.images[textureImage(json.textures[material.pbrMetallicRoughness.baseColorTexture.index])];
    const carrier = map(authored);
    assert.equal(carrier.mimeType, "image/png");
    assert.equal(carrier.bufferView, wgslImageViews["shared.png"]);
    assert.deepEqual(await bytesAt(carrier.bufferView), packed);
    assert.deepEqual(await bytesAt(wgslImageViews["shared.png"]), packed);
    assert.deepEqual(await bytesAt(wgslImageViews["linked.png"]), linked);
    const green = live[0].arguments.green;
    assert.deepEqual(green, { texture: scaled ? 2 : 3, channel: 2, offset: .25 });
    const data = json.images[textureImage(json.textures[green.texture])];
    assert.equal(data.mimeType, "image/png");
    assert.deepEqual(await bytesAt(data.bufferView), argumentOnly);
    const baking = bakedLightingResources(json.scenes[0].extras);
    assert.deepEqual(await bytesAt(baking.lightmap.transport), transport);
    assert.deepEqual(await bytesAt(baking.lightmap.shadow), shadow);
    assert.deepEqual(await bytesAt(baking.probes.bufferView), probes);
    const standard = map(json.materials.find(m => m.name === "ordinary"));
    const bytes = await bytesAt(standard.bufferView);
    const width = gpu ? bytes.readUInt32LE(20) : (await sharp(bytes).metadata()).width;
    assert.equal(standard.mimeType, gpu ? "image/ktx2" : "image/webp");
    if (scaled) assert.ok(width < 260);
    else assert.equal(width, 260);
  };
  await stageCityWebDelivery(source, join(root, "web", "city.glb"));
  await check("web", false, false);
  for (const preset of ["very-low", "low"]) {
    const plain = join(root, preset, "city.glb"), gpu = `${preset}-gpu`;
    const input = preset === "low" ? sceneSource : source;
    await stageMobileCity(input, plain, preset, { prepareClusters: false });
    await check(preset, true, false);
    await stageMobileCity(input, join(root, gpu, "city.glb"), preset, { prepareClusters: false,
      gpuTextures: { cli: process.env.SUPERSPEC_TEXTURE_TEST_CLI, cacheDirectory: join(root, "cache"), workers: 1 } });
    await check(gpu, true, true);
  }
});
