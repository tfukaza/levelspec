import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { crc32 } from "node:zlib";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { attachCityTextureLods, exclusiveTextureLods, resizeTextureLod, stageCityTextureLods, textureLodKey } from "./city-texture-lod.mjs";
import { nativeTextureCodec } from "./native-texture-codec.mjs";
import { entryBytes } from "./city-lod.mjs";
import { readCityEntry } from "./city-data-textures.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const surface = (family, recipe = "stock-hardware", type = "Mixed surfaces with metal") => ({ worldSpecSurface: { family, recipe, surface: type } });

test("texture LOD admission protects concrete pigment/normals, masks, emission and unknown shared roles", () => {
  const json = { images: Array.from({ length: 12 }, () => ({})), textures: Array.from({ length: 12 }, (_, source) => ({ source })),
    materials: [
      { extras: surface("Shop inventory"), pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 2 } }, normalTexture: { index: 1 } },
      { extras: surface("Masonry", "architectural-concrete"), pbrMetallicRoughness: { baseColorTexture: { index: 3 }, metallicRoughnessTexture: { index: 5 } }, normalTexture: { index: 4 } },
      { extras: surface("Building atlases", "architectural-glazing", "Transparent surfaces"), alphaMode: "BLEND",
        pbrMetallicRoughness: { baseColorTexture: { index: 6 }, metallicRoughnessTexture: { index: 8 } }, normalTexture: { index: 7 } },
      { extras: surface("Building atlases"), pbrMetallicRoughness: { metallicRoughnessTexture: { index: 9 } }, occlusionTexture: { index: 9 } },
      { pbrMetallicRoughness: { metallicRoughnessTexture: { index: 10 } } },
      { extras: surface("Shop inventory"), alphaMode: "MASK", pbrMetallicRoughness: { baseColorTexture: { index: 11 } } },
    ] };
  assert.deepEqual([...exclusiveTextureLods(json).keys()], [0, 1, 2, 5, 6, 7, 8]);
  json.materials[0].extras.unknownTextureAlias = 1;
  json.textures.push({ source: 2 });
  assert.deepEqual([...exclusiveTextureLods(json).keys()], [0, 5, 6, 7, 8]);
  json.materials[0].extras.sourceFinishes = ["room / posters"];
  json.materials[2].emissiveTexture = { index: 6 };
  assert.deepEqual([...exclusiveTextureLods(json).keys()], [5]);
});

test("color mips filter in linear light while material data retains linear numeric channels", async () => {
  const pixels = Buffer.alloc(4 * 4 * 3);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) for (let c = 0; c < 3; c++) pixels[(y * 4 + x) * 3 + c] = (x + y) % 2 * 255;
  const png = await sharp(pixels, { raw: { width: 4, height: 4, channels: 3 } }).png().toBuffer();
  const colour = await sharp(await resizeTextureLod(png, { width: 1, height: 1, space: "srgb" })).raw().toBuffer();
  const data = await sharp(await resizeTextureLod(png, { width: 1, height: 1, space: "linear" })).raw().toBuffer();
  assert.ok(colour.every(value => Math.abs(value - 188) <= 1));
  assert.ok(data.every(value => Math.abs(value - 128) <= 1));
  assert.notEqual(textureLodKey(png, "srgb"), textureLodKey(png, "linear"));
});

test("the native filter queues different profiles through one lane and can reject a bad input", {
  skip: !process.env.SUPERSPEC_TEXTURE_TEST_CLI,
}, async t => {
  const codec = await nativeTextureCodec(process.env.SUPERSPEC_TEXTURE_TEST_CLI, 1);
  t.after(() => codec.close());
  if (!codec.filterStream) return t.skip("This native build predates framed texture filters");
  const input = Buffer.from([255, 128, 128, 255, 128, 255, 128, 255]);
  const results = await Promise.all(["data", "normal", "color"].map(role => codec.filter(input, 2, 1, 1, 1, role)));
  assert.deepEqual(results.map(bytes => [...bytes]), [[192, 192, 128, 255], [218, 218, 128, 255], [205, 205, 128, 255]]);
  await assert.rejects(codec.filter(input, 2, 1, 3, 1, "data"), /supported dimensions/);
  assert.deepEqual(await codec.filter(input, 2, 1, 1, 1, "data"), results[0]);
  if (codec.encodedPngFilter) {
    const png = await sharp(input, { raw: { width: 2, height: 1, channels: 4 } }).removeAlpha().png().toBuffer();
    assert.deepEqual(await Promise.all(["data", "normal", "color"].map(role => codec.filterOpaquePng(png, 2, 1, 1, 1, role))), results);
  }
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "city-texture-lod-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source", "city.glb"), destination = join(root, "stage", "city.glb");
  await mkdir(dirname(source));
  const png = await sharp({ create: { width: 1024, height: 1024, channels: 4, background: { r: 80, g: 140, b: 60, alpha: .6 } } }).png().toBuffer();
  await writeFile(join(dirname(source), "pigment.png"), png);
  const json = { asset: { version: "2.0" }, scene: 0, scenes: [{ extras: {} }],
    images: [{ uri: "pigment.png", mimeType: "image/png" }], textures: [{ source: 0, sampler: 0, name: "source" }],
    samplers: [{ wrapS: 10497, wrapT: 33071 }],
    materials: [{ extras: surface("Shop inventory"), pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] };
  await writeFile(source, entryBytes(json));
  return { root, source, destination, json, png, options: { source, destination, cacheDirectory: join(root, "cache"), workers: 1 } };
}

function rgbAnimation(png, width, height) {
  function chunk(kind, body) {
    const prefix = Buffer.alloc(8), checksum = Buffer.alloc(4);
    prefix.writeUInt32BE(body.length);
    prefix.write(kind, 4);
    checksum.writeUInt32BE(crc32(body, crc32(prefix.subarray(4))));
    return Buffer.concat([prefix, body, checksum]);
  }
  function control(sequence) {
    const body = Buffer.alloc(26);
    body.writeUInt32BE(sequence);
    body.writeUInt32BE(width, 4);
    body.writeUInt32BE(height, 8);
    body.writeUInt16BE(1, 20);
    body.writeUInt16BE(24, 22);
    return chunk("fcTL", body);
  }
  const frame = [];
  let first, last;
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at), end = at + 12 + length;
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") {
      first ??= at;
      last = end;
      frame.push(png.subarray(at + 8, end - 4));
    }
    at = end;
  }
  assert.ok(frame.length);
  const animation = Buffer.alloc(8), sequence = Buffer.alloc(4);
  animation.writeUInt32BE(2);
  sequence.writeUInt32BE(2);
  return Buffer.concat([png.subarray(0, first), chunk("acTL", animation), control(0), png.subarray(first, last),
    control(1), chunk("fdAT", Buffer.concat([sequence, ...frame])), png.subarray(last)]);
}

test("an RGB APNG falls back to the historical decode and keeps the native lane synchronized", {
  skip: !process.env.SUPERSPEC_TEXTURE_TEST_CLI,
}, async t => {
  const cli = process.env.SUPERSPEC_TEXTURE_TEST_CLI;
  const codec = await nativeTextureCodec(cli, 1);
  t.after(() => codec.close());
  if (!codec.encodedPngFilter) return t.skip("This native build predates encoded PNG fallback");
  const size = 1024, reduced = size / 4;
  const rgb = await sharp({ create: { width: size, height: size, channels: 3, background: "#7ea63b" } }).png().toBuffer();
  const png = rgbAnimation(rgb, size, size);
  const metadata = await sharp(png).metadata();
  assert.deepEqual([metadata.format, metadata.space, metadata.depth, metadata.channels, metadata.hasAlpha, metadata.isPalette],
    ["png", "srgb", "uchar", 3, false, false]);
  assert.equal(codec.canFilterEncodedPng(png.length), true);
  assert.equal(codec.canFilterEncodedPng(Number.MAX_SAFE_INTEGER), false);

  const rgba = await sharp(png, { ignoreIcc: true }).toColourspace("srgb").ensureAlpha().raw({ depth: "uchar" }).toBuffer();
  const ordinary = await codec.filterOpaquePng(rgb, size, size, reduced, reduced, "color");
  assert.ok(Buffer.isBuffer(ordinary));
  assert.equal(await codec.filterOpaquePng(png, size, size, reduced, reduced, "color"), undefined);
  assert.deepEqual(await codec.filter(rgba, size, size, reduced, reduced, "color"), ordinary);
  assert.deepEqual(await codec.filterOpaquePng(rgb, size, size, reduced, reduced, "color"), ordinary);

  const f = await fixture(t);
  await writeFile(join(dirname(f.source), "pigment.png"), png);
  await stageCityTextureLods({ ...f.options, cli });
  const document = readCityEntry(await readFile(f.destination)).json;
  const [{ far }] = document.scenes[0].extras.worldSpecTextureLod.pairs;
  const expected = await sharp(ordinary, { raw: { width: reduced, height: reduced, channels: 4 } }).removeAlpha()
    .png({ compressionLevel: 6, adaptiveFiltering: false }).toBuffer();
  const uri = document.images[document.textures[far].source].uri;
  assert.deepEqual(await readFile(join(dirname(f.destination), uri)), expected);
  assert.deepEqual(await readFile(join(dirname(f.destination), "pigment.png")), png);
});

test("native ordinary companions filter each role and retain coverage and near bytes", {
  skip: !process.env.SUPERSPEC_TEXTURE_TEST_CLI,
}, async t => {
  const f = await fixture(t);
  const maps = [
    { slot: "baseColorTexture", colors: [[0, 0, 0, 255], [255, 0, 0, 255]], expected: [188, 0, 0, 255] },
    { slot: "normalTexture", colors: [[255, 128, 128, 255], [128, 255, 128, 255]], expected: [218, 218, 128, 255] },
    { slot: "metallicRoughnessTexture", colors: [[255, 0, 182, 0], [0, 255, 0, 128]], expected: [128, 128, 91, 64] },
  ];
  for (const { slot, colors } of maps) {
    const texels = Buffer.alloc(1024 * 1024 * 4);
    for (let i = 0; i < texels.length; i += 8) { texels.set(colors[0], i); texels.set(colors[1], i + 4); }
    const uri = `${slot}.png`, image = f.json.images.push({ uri, mimeType: "image/png" }) - 1;
    await writeFile(join(dirname(f.source), uri), await sharp(texels, { raw: { width: 1024, height: 1024, channels: 4 } }).png().toBuffer());
    const index = f.json.textures.push({ source: image, sampler: 0 }) - 1;
    const binding = slot === "normalTexture" ? { [slot]: { index } } : { pbrMetallicRoughness: { [slot]: { index } } };
    f.json.materials.push({ extras: surface("Shop inventory"), ...binding });
  }
  const original = entryBytes(f.json); await writeFile(f.source, original);
  const baseline = await stageCityTextureLods(f.options);
  const before = readCityEntry(await readFile(baseline.destination)).json;
  const options = { ...f.options, destination: join(f.root, "native", "city.glb"), cli: process.env.SUPERSPEC_TEXTURE_TEST_CLI };
  const native = await stageCityTextureLods(options);
  const first = await readFile(native.destination), after = readCityEntry(first).json;
  const pairs = after.scenes[0].extras.worldSpecTextureLod.pairs;
  const read = (path, json, index) => readFile(join(dirname(path), json.images[json.textures[index].source].uri));
  assert.equal(native.pairs, 4);
  assert.deepEqual(after.materials, f.json.materials);
  assert.deepEqual(after.textures.slice(0, 4), f.json.textures);
  assert.deepEqual(pairs, before.scenes[0].extras.worldSpecTextureLod.pairs);
  for (const { near, far } of pairs) {
    assert.deepEqual(await read(native.destination, after, near), await read(f.source, f.json, near));
    const bytes = await read(native.destination, after, far);
    if (near === 0) assert.deepEqual(bytes, await read(baseline.destination, before, far));
    else {
      const firstPixel = await sharp(bytes).extract({ left: 0, top: 0, width: 1, height: 1 }).ensureAlpha().raw().toBuffer();
      assert.deepEqual([...firstPixel], maps[near - 1].expected);
    }
  }
  assert.equal((await stageCityTextureLods(options)).reused, 4);
  assert.deepEqual(await readFile(native.destination), first);
});

test("the normal publisher can prepare texture LODs before committing its entry", async t => {
  const f = await fixture(t), before = await readFile(f.source);
  const { entry, report } = await attachCityTextureLods(f.source, before, { cacheDirectory: f.options.cacheDirectory });
  const json = readCityEntry(entry).json;
  assert.equal(report.pairs, 1);
  assert.deepEqual(json.scenes[0].extras.worldSpecTextureLod.pairs, [{ near: 0, far: 1 }]);
  assert.ok((await readFile(join(dirname(f.source), json.images[1].uri))).length > 0);
  assert.deepEqual(await readFile(f.source), before);
});

test("staged ordinary glTF companions preserve full-resolution bindings and SLOD payload provenance", async t => {
  const f = await fixture(t), payload = Buffer.from([4, 1, 9, 7]);
  const manifest = { sourceSha256: hash(entryBytes(f.json)), primitives: [] };
  const text = Buffer.from(JSON.stringify(manifest)), header = Buffer.alloc(12 + Math.ceil(text.length / 4) * 4);
  header.write("SLOD"); header.writeUInt32LE(1, 4); header.writeUInt32LE(text.length, 8); text.copy(header, 12);
  const sidecar = Buffer.concat([header, payload]);
  await mkdir(join(dirname(f.source), "city-data"));
  await writeFile(join(dirname(f.source), "city-data", "lod-original.bin"), sidecar);
  f.json.scenes[0].extras.cityLod = "city-data/lod-original.bin";
  const original = entryBytes(f.json); await writeFile(f.source, original);
  const report = await stageCityTextureLods(f.options);
  assert.equal(report.pairs, 1); assert.equal(report.uniqueImages, 1); assert.equal(report.reused, 0);
  const staged = await readFile(f.destination), { json } = readCityEntry(staged);
  assert.deepEqual(json.scenes[0].extras.worldSpecTextureLod, { version: 1, pairs: [{ near: 0, far: 1 }] });
  assert.deepEqual(json.textures[0], f.json.textures[0]);
  assert.deepEqual(json.textures[1], { ...f.json.textures[0], source: 1 });
  assert.deepEqual(json.materials, f.json.materials);
  const far = await readFile(join(dirname(f.destination), json.images[1].uri));
  const metadata = await sharp(far).metadata();
  assert.equal(metadata.width, 256); assert.equal(metadata.height, 256); assert.equal(metadata.channels, 4);
  assert.ok(json.images[1].uri.includes(hash(far)));
  const lod = await readFile(join(dirname(f.destination), json.scenes[0].extras.cityLod));
  const length = lod.readUInt32LE(8), revised = JSON.parse(lod.toString("utf8", 12, 12 + length));
  const noLod = structuredClone(json); delete noLod.scenes[0].extras.cityLod;
  assert.equal(revised.sourceSha256, hash(entryBytes(noLod)));
  assert.deepEqual(lod.subarray(12 + Math.ceil(length / 4) * 4), payload);
  const next = await stageCityTextureLods(f.options);
  assert.equal(next.reused, 1); assert.deepEqual(await readFile(f.destination), staged);
  assert.deepEqual(await readFile(f.source), original);
  assert.deepEqual(await readFile(join(dirname(f.source), f.json.scenes[0].extras.cityLod)), sidecar);
  assert.deepEqual(await readFile(join(dirname(f.destination), "pigment.png")), f.png);
});

test("encoded-content aliases with protected AO remain at full resolution", async t => {
  const f = await fixture(t);
  await writeFile(join(dirname(f.source), "ao.png"), f.png);
  f.json.images.push({ uri: "ao.png", mimeType: "image/png" }); f.json.textures.push({ source: 1 });
  f.json.materials[0].occlusionTexture = { index: 1 };
  await writeFile(f.source, entryBytes(f.json));
  const report = await stageCityTextureLods(f.options);
  assert.equal(report.pairs, 0);
  assert.deepEqual(await readFile(f.destination), await readFile(f.source));
});

test("failed resize and source aliases preserve the prior pack; stale SLOD fails before work", async t => {
  const f = await fixture(t);
  await mkdir(dirname(f.destination)); await writeFile(f.destination, "last complete publication");
  await assert.rejects(stageCityTextureLods({ ...f.options, resize: async () => { throw Error("resize failed"); } }), /resize failed/);
  assert.equal(await readFile(f.destination, "utf8"), "last complete publication");
  await assert.rejects(stageCityTextureLods({ ...f.options, destination: join(dirname(f.source), "another.glb") }), /separate directory/);
  const alias = join(f.root, "source-alias");
  await symlink(dirname(f.source), alias, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(stageCityTextureLods({ ...f.options, destination: join(alias, "city.glb") }), /separate directory/);
  const manifest = Buffer.from(JSON.stringify({ sourceSha256: "0".repeat(64), primitives: [] }));
  const sidecar = Buffer.alloc(12 + Math.ceil(manifest.length / 4) * 4);
  sidecar.write("SLOD"); sidecar.writeUInt32LE(1, 4); sidecar.writeUInt32LE(manifest.length, 8); manifest.copy(sidecar, 12);
  await writeFile(join(dirname(f.source), "stale.bin"), sidecar);
  f.json.scenes[0].extras.cityLod = "stale.bin"; await writeFile(f.source, entryBytes(f.json));
  await assert.rejects(stageCityTextureLods(f.options), /provenance does not match/);
  assert.equal(await readFile(f.destination, "utf8"), "last complete publication");
});

test("a concurrent source publication cannot replace the previously staged entry", async t => {
  const f = await fixture(t);
  await mkdir(dirname(f.destination)); await writeFile(f.destination, "previous pack");
  await assert.rejects(stageCityTextureLods({ ...f.options, resize: async (bytes, settings) => {
    f.json.scenes[0].extras.revision = "changed by another publisher";
    await writeFile(f.source, entryBytes(f.json));
    return resizeTextureLod(bytes, settings);
  } }), /Source entry changed/);
  assert.equal(await readFile(f.destination, "utf8"), "previous pack");
  const retry = await stageCityTextureLods(f.options);
  assert.equal(retry.reused, 1, "completed immutable image work is reusable after the failed entry publication");
  assert.equal(readCityEntry(await readFile(f.destination)).json.scenes[0].extras.revision, "changed by another publisher");
});
