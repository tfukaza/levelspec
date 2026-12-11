import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { entryBytes, imageBytes, readCityEntry } from "./city-data-textures.mjs";
import { requireGpuMaterialsCli } from "../delivery/materials-cli.mjs";
import { nativeTextureCodec } from "./native-texture-codec.mjs";
import { stageMaterialPages } from "./stage-material-pages.mjs";
import { publishMaterialPages } from "./material-pages.mjs";

test("staging keeps the original image and accessor bytes, with independent half and quarter images", async t => {
  const dir = await mkdtemp(join(tmpdir(), "superspec-material-pages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const png = await sharp({ create: { width: 513, height: 65, channels: 3, background: "#2f4ea1" } }).png().toBuffer();
  const geometry = Buffer.from([0, 255, 128, 32]);
  const offset = Math.ceil(png.length / 4) * 4;
  const data = Buffer.alloc(offset + geometry.length);
  png.copy(data); geometry.copy(data, offset);
  const header = Buffer.alloc(8);
  header.writeUInt32LE(data.length); header.write("BIN\0", 4);
  const json = { asset: { version: "2.0" }, scenes: [{}],
    buffers: [{ byteLength: data.length }],
    bufferViews: [{ buffer: 0, byteLength: png.length }, { buffer: 0, byteOffset: offset, byteLength: geometry.length }],
    samplers: [{ wrapS: 33648, minFilter: 9987 }],
    images: [{ bufferView: 0, mimeType: "image/png" }], textures: [{ sampler: 0, source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0, texCoord: 1 } } }] };
  const path = join(dir, "scene.glb");
  await writeFile(path, entryBytes(json, Buffer.concat([header, data])));
  const report = await publishMaterialPages(path, join(dir, "cache"));
  assert.equal(report.pairs, 1);
  const staged = readCityEntry(await readFile(path));
  assert.deepEqual(staged.json.materials, json.materials);
  assert.deepEqual(await imageBytes(staged.json, staged.tail, dir, staged.json.images[0]), png);
  const view = staged.json.bufferViews[1];
  assert.equal(view.buffer, 0);
  assert.deepEqual(staged.tail.subarray(8 + view.byteOffset, 8 + view.byteOffset + view.byteLength), geometry);
  const [pair] = staged.json.scenes[0].extras.worldSpecTextureLod.pairs;
  for (const [index, width, height] of [[pair.middle, 256, 32], [pair.far, 128, 16], [pair.base, 64, 8]]) {
    const texture = staged.json.textures[index];
    assert.equal(texture.sampler, 0);
    const image = await imageBytes(staged.json, staged.tail, dir, staged.json.images[texture.source]);
    const info = await sharp(image).metadata();
    assert.deepEqual([info.width, info.height], [width, height]);
  }
  const published = await readFile(path);
  assert.ok((await publishMaterialPages(path, join(dir, "cache"))).existing);
  assert.deepEqual(await readFile(path), published);
});

test("portable High binds the tier ceiling once, including already baked charts and narrower edge caps", async t => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-density-ceiling-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const png = await sharp({create: {width: 512, height: 64, channels: 3, background: "#345678"}}).png().toBuffer();
  const size = Math.ceil(png.length / 4) * 4;
  const tail = Buffer.alloc(8 + size);
  tail.writeUInt32LE(size); tail.write("BIN\0", 4); png.copy(tail, 8);
  for (const [already, edge, expected] of [[1, undefined, 256], [.5, undefined, 512], [1, 128, 128]]) {
    const material = {extras:{worldSpecTexelDensity: already}, pbrMetallicRoughness:{baseColorTexture:{index: 0}}};
    const json = {asset:{version:"2.0"}, scenes:[{}], materials:[material], textures:[{source:0}],
      images:[{bufferView:0,mimeType:"image/png"}], bufferViews:[{buffer:0,byteLength:png.length}], buffers:[{byteLength:size}]};
    const path = join(directory, "scene.glb");
    await writeFile(path, entryBytes(json, tail));
    await publishMaterialPages(path, join(directory, "cache"), undefined, {sourceDensityFraction:.5, preset:"medium", maxEdge:edge});
    const stage = readCityEntry(await readFile(path));
    const {pairs, sourceDensityFraction} = stage.json.scenes[0].extras.worldSpecTextureLod;
    assert.equal(sourceDensityFraction, .5);
    const [pair] = pairs;
    assert.equal(pair.width, expected);
    assert.equal(pair.sourceDensityFraction ?? sourceDensityFraction, Math.min(.5, expected / 512 * already));
    const core = await imageBytes(stage.json, stage.tail, directory, stage.json.images[0]);
    assert.equal((await sharp(core).metadata()).width, expected);
    for (const view of stage.json.bufferViews) {
      const buffer = stage.json.buffers[view.buffer];
      assert.ok(view.byteLength + (view.byteOffset ?? 0) <= buffer.byteLength);
      if (buffer.uri) assert.equal((await readFile(join(directory, buffer.uri))).length, buffer.byteLength);
    }
  }
});

test("a texture shared with a cutout stays at authored coverage", async t => {
  const dir = await mkdtemp(join(tmpdir(), "superspec-material-cutout-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pbrMetallicRoughness = { baseColorTexture: { index: 0 } };
  const json = { asset: { version: "2.0" }, scenes: [{}], textures: [{ source: 0 }], images: [{ uri: "leaf.png" }],
    materials: [{ pbrMetallicRoughness }, { pbrMetallicRoughness, alphaMode: "MASK" }] };
  const path = join(dir, "scene.glb"), original = entryBytes(json, Buffer.alloc(0));
  await writeFile(path, original);
  assert.equal((await publishMaterialPages(path, join(dir, "cache"))).pairs, 0);
  assert.deepEqual(await readFile(path), original);
});

test("many independent finishes fetch shared bootstrap buffers with valid per-image offsets", async t => {
  const dir = await mkdtemp(join(tmpdir(), "superspec-coarse-buffer-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const asset = {asset:{version:"2.0"}, scenes:[{}], textures:[], materials:[], images:[]};
  for (let i = 0; i < 32; i++) {
    const uri = "source-" + (i % 2) + ".png";
    if (i < 2) await writeFile(join(dir, uri), await sharp({create:{width:128,height:128,channels:3,
      background:i ? "#dd5577" : "#224466"}}).png().toBuffer());
    asset.images.push({uri, mimeType:"image/png"});
    asset.textures.push({source:i});
    asset.materials.push({pbrMetallicRoughness:{baseColorTexture:{index:i}}});
  }
  const path = join(dir, "scene.glb");
  await writeFile(path, entryBytes(asset, Buffer.alloc(0)));
  await publishMaterialPages(path, join(dir, "cache"));
  const {json,tail} = readCityEntry(await readFile(path));
  const pairs = json.scenes[0].extras.worldSpecTextureLod.pairs;
  assert.equal(pairs.length, 32);
  const views = pairs.map(({base}) => json.images[json.textures[base].source].bufferView);
  assert.equal(new Set(views).size, 2);
  assert.equal(new Set(views.map(view => json.bufferViews[view].buffer)).size, 1);
  for (const {base, near} of pairs.slice(0, 2)) {
    const bytes = await imageBytes(json, tail, dir, json.images[json.textures[base].source]);
    assert.equal((await sharp(bytes).metadata()).width, 16);
    assert.deepEqual([...(await sharp(bytes).removeAlpha().raw().toBuffer()).subarray(0,3)], near ? [221,85,119] : [34,68,102]);
  }
  // All 32 finishes fit their tier in one small image each. Preserve the colors
  // and image indices while serving both distinct images from the same request.
  await writeFile(path, entryBytes(asset, Buffer.alloc(0)));
  await publishMaterialPages(path, join(dir, "cache"), undefined, {preset:"low", sourceDensityFraction:.25});
  const capped = readCityEntry(await readFile(path));
  assert.equal(capped.json.scenes[0].extras.worldSpecTextureLod.pairs.length, 0);
  assert.equal(capped.json.images.length, 32);
  assert.equal(new Set(capped.json.images.map(image => capped.json.bufferViews[image.bufferView].buffer)).size, 1);
  for (const [i,image] of capped.json.images.slice(0,2).entries()) {
    const bytes = await imageBytes(capped.json, capped.tail, dir, image);
    assert.equal((await sharp(bytes).metadata()).width, 32);
    assert.deepEqual([...(await sharp(bytes).removeAlpha().raw().toBuffer()).subarray(0,3)], i ? [221,85,119] : [34,68,102]);
  }
});
test("Basis companions retain the exact independently decoded source mip", async t => {
  const dir = await mkdtemp(join(tmpdir(), "superspec-material-basis-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const codec = await nativeTextureCodec(await requireGpuMaterialsCli(process.env.SUPERSPEC_TEXTURE_TEST_CLI), 1);
  t.after(() => codec.close());
  const width = 512, height = 32, pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) pixels.set([i % 251, i % 73, 91, 255], 4 * i);
  for (const profile of ["color-etc1s", "color"]) {
    const source = await codec.encode(pixels, width, height, profile), uri = profile + ".ktx2";
    await writeFile(join(dir, uri), source);
    const json = { asset: { version: "2.0" }, scenes: [{}], images: [{ uri, mimeType: "image/ktx2" }],
      extensionsUsed: ["KHR_texture_basisu"], extensionsRequired: ["KHR_texture_basisu"],
      textures: [{ extensions: { KHR_texture_basisu: { source: 0 } } }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] };
    const path = join(dir, profile + ".glb");
    await writeFile(path, entryBytes(json, Buffer.alloc(0)));
    await publishMaterialPages(path, join(dir, "cache"));
    const result = readCityEntry(await readFile(path));
    const [pair] = result.json.scenes[0].extras.worldSpecTextureLod.pairs;
    for (const [index, level] of [[pair.middle, 1], [pair.far, 2]]) {
      const image = result.json.textures[index].extensions.KHR_texture_basisu.source;
      const bytes = await imageBytes(result.json, result.tail, dir, result.json.images[image]);
      assert.deepEqual(await codec.ktx2.decode(bytes), await codec.ktx2.decode(source, level));
    }
  }
});

test("mobile geometry buffer separates image bytes and rebases meshopt input", async t => {
  const dir = await mkdtemp(join(tmpdir(), "superspec-mobile-material-pages-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const png = await sharp({ create: { width: 512, height: 64, channels: 3, background: "#5c937b" } }).png().toBuffer();
  const offset = Math.ceil(png.length / 4) * 4;
  const data = Buffer.alloc(offset + 8, 0x39);
  png.copy(data);
  const uri = "packed.bin";
  await writeFile(join(dir, uri), data);
  const json = { asset: { version: "2.0" }, scenes: [{}],
    buffers: [{ uri, byteLength: data.length }, { byteLength: 40, extensions: { EXT_meshopt_compression: { fallback: true } } }],
    bufferViews: [{ buffer: 0, byteLength: png.length }, { buffer: 1, byteLength: 40, extensions: {
      EXT_meshopt_compression: { buffer: 0, byteOffset: offset, byteLength: 8, byteStride: 4, count: 10, mode: "ATTRIBUTES" } } }],
    textures: [{ source: 0 }], images: [{ bufferView: 0, mimeType: "image/png" }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] };
  const path = join(dir, "scene.glb");
  await writeFile(path, entryBytes(json, Buffer.alloc(0)));
  await publishMaterialPages(path, join(dir, "cache"));
  const result = readCityEntry(await readFile(path));
  assert.deepEqual(await readFile(join(dir, uri)), data);
  const view = result.json.bufferViews[1].extensions.EXT_meshopt_compression;
  const compact = await readFile(join(dir, result.json.buffers[view.buffer].uri));
  assert.equal(compact.length, data.length - Math.floor(png.length / 4) * 4);
  assert.deepEqual(compact.subarray(view.byteOffset, view.byteOffset + view.byteLength), data.subarray(offset));
  assert.deepEqual(await imageBytes(result.json, result.tail, dir, result.json.images[0]), png);
});

test("normal companions recover the unit direction after filtering without a native codec", async t => {
  const dir = await mkdtemp(join(tmpdir(), "superspec-normal-page-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const w = 512, h = 64, rgb = Buffer.alloc(3 * w * h);
  for (let i = 0; i < w * h; i++) rgb.set(i % 2 ? [218, 128, 218] : [37, 128, 218], i * 3);
  await writeFile(join(dir, "normal.png"), await sharp(rgb, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer());
  const json = { asset: { version: "2.0" }, scenes: [{}], images: [{ uri: "normal.png" }], textures: [{ source: 0 }],
    materials: [{ normalTexture: { index: 0 } }] };
  const path = join(dir, "scene.glb");
  await writeFile(path, entryBytes(json, Buffer.alloc(0)));
  await publishMaterialPages(path, join(dir, "cache"));
  const result = readCityEntry(await readFile(path));
  const [pair] = result.json.scenes[0].extras.worldSpecTextureLod.pairs;
  const image = result.json.images[result.json.textures[pair.far].source];
  const coarse = await sharp(await imageBytes(result.json, result.tail, dir, image)).raw().toBuffer();
  assert.ok(Math.abs(coarse[3 * 25] - 128) <= 2 && coarse[3 * 25 + 2] === 255);
});

test("a failed standalone publication leaves the previous entry and the input intact", async t => {
  const dir = await mkdtemp(join(tmpdir(), "superspec-page-transaction-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "input.glb"), destination = join(dir, "working.glb");
  const prior = entryBytes({ asset: { version: "2.0" }, scenes: [{}] }, Buffer.alloc(0));
  const input = entryBytes({ asset: { version: "2.0" }, scenes: [{}], images: [{ uri: "missing.png" }] }, Buffer.alloc(0));
  await writeFile(source, input);
  await writeFile(destination, prior);
  await assert.rejects(stageMaterialPages(source, destination, join(dir, "cache")), /ENOENT/);
  assert.deepEqual(await readFile(destination), prior);
  assert.deepEqual(await readFile(source), input);
});
