import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import sharp from "sharp";
import { createRenderGltfLoader, requiresKtx2Transcoder } from "../../adapters/three/src/gltfLoader.ts";
import { chartCoverage, fillDeliveryAtlas, fillUncharted, markTriangle } from "./atlas-coverage.mjs";
import { entryBytes, imageBytes, readCityEntry, settlePublishedFiles } from "./city-data-textures.mjs";
import { flatNormals, gpuTextureImage, gpuTextureProfileName, gpuTextureRoles, gpuTextureTiers, normalStrength, stageCityGpuTextures, surfaceConstants } from "./city-gpu-textures.mjs";
import { stageMediumCity } from "./city-medium-delivery.mjs";
import { mobileTextureSize, stageMobileCity } from "./city-mobile-delivery.mjs";
import { stageGameBundle } from "../delivery/game-bundle.mjs";
import { requireGpuMaterialsCli } from "../delivery/materials-cli.mjs";
import { nativeTextureCodec } from "./native-texture-codec.mjs";

const materialsCli = () => requireGpuMaterialsCli(process.env.SUPERSPEC_TEXTURE_TEST_CLI);

test("an embedded prefab key is resolved within the game world when staging a tier", async t => {
  const root = await mkdtemp(join(tmpdir(), "studiospec-tier-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const tier = join(root, "tier");
  await mkdir(tier);
  const key = "@standard/power/courtyard-socket.prefab.json";
  const gameObjects = {
    format: "studiospec-world", version: 1,
    placements: [{ id: "socket", prefab: key }],
    prefabs: { [key]: { format: "studiospec-prefab", version: 1, root: {
      id: "socket", components: [{ id: "label", type: "example.link", config: { uri: "handbook/socket" } }],
    } } },
  };
  const entry = join(tier, "scene.glb");
  await writeFile(entry, entryBytes({ asset: { version: "2.0" }, extras: { superspec: { gameObjects } } }, Buffer.alloc(0)));
  await writeFile(join(root, "collision.glb"), entryBytes({ asset: { version: "2.0" } }, Buffer.alloc(0)));
  await writeFile(join(root, "game.json"), JSON.stringify({ version: 1, gameObjects, collision: "collision.glb" }));
  const receipt = await stageGameBundle(root, entry, 32_000, { validation: null });
  assert.deepEqual(receipt.files.map(file => file.file).sort(), ["collision.glb", "game.json", "scene.glb"]);
  assert.deepEqual(JSON.parse(await readFile(join(tier, "game.json"))).gameObjects, gameObjects);
});
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
let referenceTranscoder;
async function referenceKtx2(bytes, level = 0) {
  referenceTranscoder ??= (async () => {
    const require = createRequire(import.meta.url);
    const script = require.resolve("three/examples/jsm/libs/basis/basis_transcoder.js");
    const wasmBinary = await readFile(script.replace(/\.js$/, ".wasm"));
    const factory = new Function("require", "__dirname", await readFile(script, "utf8") + "; return BASIS;")(require, dirname(script));
    const basis = await factory({ wasmBinary });
    basis.initializeBasis();
    return basis;
  })();
  const basis = await referenceTranscoder, file = new basis.KTX2File(new Uint8Array(bytes));
  try {
    assert.ok(file.isValid() && file.startTranscoding());
    const { origWidth: width, origHeight: height } = file.getImageLevelInfo(level, 0, 0), RGBA32 = 13;
    const rgba = new Uint8Array(file.getImageTranscodedSizeInBytes(level, 0, 0, RGBA32));
    assert.ok(file.transcodeImage(rgba, level, 0, 0, RGBA32, 0, -1, -1));
    return { width, height, rgba, levels: file.getLevels(), hasAlpha: !!file.getHasAlpha(), uastc: !!file.isUASTC() };
  } finally { file.close(); file.delete(); }
}

const psnr = (a, b, channels = [0, 1, 2]) => {
  let error = 0;
  for (let i = 0; i < a.length; i += 4) for (const c of channels) error += (a[i + c] - b[i + c]) ** 2;
  return error ? 10 * Math.log10(255 * 255 * (a.length / 4) * channels.length / error) : 99;
};
/** Smooth, non-repeating texels: every codec should reproduce them closely. */
function texels(width, height, pixel) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set(pixel(x / width, y / height), (y * width + x) * 4);
  return rgba;
}
const png = (rgba, width, height) => sharp(Buffer.from(rgba), { raw: { width, height, channels: 4 } }).png().toBuffer();

test("each role's codec reproduces its texels with a complete mip chain", async t => {
  const codec = await nativeTextureCodec(await materialsCli(), 1), width = 64, height = 32;
  t.after(() => codec.close());
  const colour = texels(width, height, (u, v) => [40 + 180 * u, 60 + 150 * v, 200 - 120 * u, 255]);
  const bumps = texels(width, height, (u, v) => [128 + 60 * Math.sin(u * 9), 128 + 60 * Math.cos(v * 7), 235, 255]);
  // Thresholds sit a few dB under what these gradients measure, far above a wrong channel order or transfer function.
  for (const [name, source, channels, floor] of [["color", colour, [0, 1, 2], 40], ["color-etc1s", colour, [0, 1, 2], 32],
    ["emissive", colour, [0, 1, 2], 32], ["normal", bumps, [0, 1], 38], ["data", bumps, [0, 1, 2], 38]]) {
    const ktx = await codec.encode(source, width, height, name);
    const info = await codec.ktx2.header(ktx);
    assert.deepEqual([info.vkFormat, info.width, info.height, info.levels], [0, width, height, 7], name);
    const shown = await referenceKtx2(ktx);
    assert.equal(shown.uastc, codec.profiles[name].codec === "uastc", name);
    assert.equal(shown.hasAlpha, false, name);
    assert.ok(psnr(source, shown.rgba, channels) > floor, `${name}: ${psnr(source, shown.rgba, channels).toFixed(1)} dB`);
    const decoded = await codec.ktx2.decode(ktx);
    assert.deepEqual(decoded, { width, height, rgba: Buffer.from(shown.rgba) }, name);
    const smallest = await codec.ktx2.decode(ktx, 6);
    assert.deepEqual([smallest.width, smallest.height], [1, 1], name);
    assert.deepEqual(smallest.rgba, Buffer.from((await referenceKtx2(ktx, 6)).rgba), name);
  }
  const cutout = texels(width, height, (u, v) => [200, 90, 30, u > .5 ? 255 : 0]);
  const encodedCutout = await codec.encode(cutout, width, height, "color");
  const shown = await referenceKtx2(encodedCutout);
  assert.equal(shown.hasAlpha, true);
  assert.ok(psnr(cutout, shown.rgba, [3]) > 30);
  await assert.rejects(codec.ktx2.decode(encodedCutout, 8), /mip level is out of range/);
  await assert.rejects(codec.ktx2.decode(Buffer.from("truncated")), /complete KTX2 header/);
  assert.deepEqual((await codec.ktx2.decode(encodedCutout)).rgba, Buffer.from(shown.rgba));
  await assert.rejects(codec.encode(new Uint8Array(30 * 32 * 4), 30, 32, "data"), /multiples of four/);
});

test("texture keys contain the recipe, the size and every texel", async t => {
  const codec = await nativeTextureCodec(await materialsCli(), 1);
  t.after(() => codec.close());
  const rgba = new Uint8Array(4 * 4 * 4), key = codec.key(rgba, 4, 4, "data");
  assert.equal(key, hash(Buffer.concat([Buffer.from(`${codec.recipe}\0${JSON.stringify(codec.profiles.data)}\0` + "4x4\0"), rgba])));
  assert.notEqual(key, codec.key(rgba, 4, 4, "normal"));
  assert.notEqual(key, codec.key(rgba, 4, 4, "data-small"));
  assert.notEqual(key, codec.key(rgba, 8, 2, "data"));
  assert.notEqual(key, codec.key(Uint8Array.from(rgba, (_, index) => +(index === 63)), 4, 4, "data"));
});

test("KTX2 publication rejects an unavailable native encoder and JS selection", async () => {
  await assert.rejects(requireGpuMaterialsCli(undefined, []), /compatible native superspec-materials executable/);
  await assert.rejects(stageCityGpuTextures({ cli: "js" }), /requires the native superspec-materials encoder/);
});

test("roles choose the codec and the content checks read only what they claim", () => {
  const name = (roles, alpha, codec) => gpuTextureProfileName(new Set(roles), alpha, codec);
  assert.equal(name(["color"], false), "color-etc1s");
  assert.equal(name(["color"], true), "color", "cutouts keep UASTC alpha");
  assert.equal(name(["color"], false, "uastc"), "color");
  assert.equal(name(["color", "emissive"], false), "color-etc1s");
  assert.equal(name(["emissive"], false), "emissive");
  assert.equal(name(["normal"], false), "normal");
  for (const roles of [["mr"], ["occlusion"], ["detail"], ["grain"], ["normal", "mr"], []]) assert.equal(name(roles, true), "data");
  assert.equal(flatNormals(Uint8Array.from([128, 128, 255, 255, 127, 128, 255, 9])), true);
  assert.equal(flatNormals(Uint8Array.from([128, 128, 255, 255, 129, 128, 255, 255])), false);
  assert.equal(flatNormals(Uint8Array.from([128, 128, 254, 255])), false);
  // Two charted texels average to 0.4 rough and 0.2 metal; atlas fill and gaps are not surface.
  assert.deepEqual(surfaceConstants(Uint8Array.from([255, 51, 0, 255, 9, 153, 102, 255, 0, 255, 0, 255, 0, 0, 0, 255])), { roughness: .4, metalness: .2 });
  assert.deepEqual(surfaceConstants(Uint8Array.from([0, 255, 0, 255])), { roughness: 1, metalness: 0 });
});

test("block-aligned mobile pages are whole 4x4 blocks and the default sizes are unchanged", () => {
  const low = { textureScale: .25, maxDimension: 512 };
  assert.deepEqual(mobileTextureSize(2052, 2048, low), { width: 512, height: 511 });
  assert.deepEqual(mobileTextureSize(2052, 2048, { ...low, blockAligned: true }), { width: 512, height: 512 });
  assert.deepEqual(mobileTextureSize(126, 31, { ...low, blockAligned: true }), { width: 128, height: 32 });
  assert.deepEqual(mobileTextureSize(126, 31, low), { width: 126, height: 31 });
  assert.deepEqual(mobileTextureSize(3710, 32, { ...low, blockAligned: true }), { width: 512, height: 16 });
});

test("small charts on white atlas fill keep their colour in a quarter-edge companion", async () => {
  // Sixteen 6x6 charts on a 16-texel pitch: at a quarter of the edge each chart is under two texels wide.
  const size = 64, mask = new Uint8Array(size * size), charts = [];
  for (let row = 0; row < 4; row++) for (let column = 0; column < 4; column++) {
    const x = column * 16 + 5, y = row * 16 + 5, colour = [40 + column * 60, 200 - row * 50, 30 + ((row + column) % 4) * 60];
    charts.push({ x, y, colour });
    markTriangle(mask, size, size, x, y, x + 6, y, x + 6, y + 6);
    markTriangle(mask, size, size, x, y, x + 6, y + 6, x, y + 6);
  }
  const page = texels(size, size, (u, v) => {
    const chart = charts.find(chart => u * size >= chart.x && u * size < chart.x + 6 && v * size >= chart.y && v * size < chart.y + 6);
    return chart ? [...chart.colour, 255] : [255, 255, 255, 255];
  });
  // The mask is exactly the charts: 16 of 6x6 texels, no ring of fill around them.
  assert.equal(mask.reduce((sum, value) => sum + value, 0), 16 * 36);
  for (const chart of charts) assert.equal(mask[(chart.y + 5) * size + chart.x] + mask[chart.y * size + chart.x + 5], 2);
  // A sliver that covers no texel centre still marks where it is.
  const sliver = new Uint8Array(size * size);
  markTriangle(sliver, size, size, 20.1, 9.6, 29.9, 9.7, 20.1, 9.8);
  assert.deepEqual([sliver.reduce((sum, value) => sum + value, 0), sliver[9 * size + 23]], [1, 1]);
  const companion = async rgba => sharp(Buffer.from(rgba), { raw: { width: size, height: size, channels: 4 } }).resize(16, 16, { fit: "fill" }).raw().toBuffer();
  /** What a viewer samples at the middle of a chart: the four companion texels around it. */
  const worst = small => Math.max(...charts.map(chart => {
    const cx = (chart.x + 3) / 4, cy = (chart.y + 3) / 4;
    return Math.max(...[0, 1, 2].map(channel => {
      let sum = 0;
      for (const [dx, dy] of [[-.5, -.5], [.5, -.5], [-.5, .5], [.5, .5]]) sum += small[(Math.floor(cy + dy) * 16 + Math.floor(cx + dx)) * 4 + channel];
      return Math.abs(sum / 4 - chart.colour[channel]);
    }));
  }));
  const filled = fillUncharted(page, size, size, mask);
  for (const chart of charts) for (let c = 0; c < 3; c++) assert.equal(filled[((chart.y + 2) * size + chart.x + 2) * 4 + c], chart.colour[c], "charted texels are untouched");
  assert.ok(worst(await companion(page)) > 60, "unfilled, the white fill washes the charts out");
  assert.ok(worst(await companion(filled)) <= 12, `filled: ${worst(await companion(filled)).toFixed(1)} of 255`);
  // Nothing to do, nothing changed.
  assert.equal(fillUncharted(page, size, size, new Uint8Array(size * size).fill(1)), page);
  assert.equal(fillUncharted(page, size, size, new Uint8Array(size * size)), page);
});

test("native atlas fill keeps covered pixels and the existing odd-edge result", async () => {
  const cli = await materialsCli();
  for (const [width, height] of [[1, 57], [31, 1], [3, 3], [7, 15], [19, 24], [63, 65], [301, 177]]) {
    const rgba = Uint8Array.from({ length: width * height * 4 }, (_, i) => (i * 47 + (i ** 2 % 1987) * 17) & 255);
    const mask = Uint8Array.from({ length: width * height }, (_, i) =>
      Number(i % 15 === 0 || i % width < 3 && Math.floor(i / width) % 3 === 1));
    const result = await fillDeliveryAtlas(rgba, width, height, mask, cli);
    assert.deepEqual(Buffer.from(result), Buffer.from(fillUncharted(rgba, width, height, mask)));
  }
});

test("native Lanczos keeps pigment and coverage through anisotropic reductions", async t => {
  const codec = await nativeTextureCodec(await materialsCli(), 1);
  t.after(() => codec.close());
  assert.equal(codec.coverageLanczos, true);
  for (const [width, height, targetWidth, targetHeight] of [[256, 256, 64, 64], [292, 196, 76, 52],
    [228, 244, 60, 64], [17, 101, 13, 31], [96, 64, 96, 16]]) {
    const rgba = texels(width, height, (u, v) => [47 + 193 * u, 124 + 73 * v, 202 - 127 * u, (Math.sin(u * 120) + Math.cos(v * 90) > .2) ? 255 : (u * 47)]);
    const raw = { raw: { width, height, channels: 4 } };
    const expected = await sharp(rgba, raw).resize({ width: targetWidth, height: targetHeight, fit: "fill" }).raw().toBuffer();
    const actual = await codec.filter(rgba, width, height, targetWidth, targetHeight, "color", true);
    assert.deepEqual(actual, expected, `${width} × ${height} to ${targetWidth} × ${targetHeight}`);
  }
  const pixels = new Uint8Array(12 * 4);
  await assert.rejects(codec.filter(pixels, 12, 1, 2, 1, "color", true), /at most four/);
  await assert.rejects(codec.filter(pixels, 12, 1, 3, 1, "data", true), /requires.*pigment/);
});

test("coverage follows each material's own UVs, so surfaces sharing a page get their own constants", async () => {
  // Two quads on one roughness page: paint on the left half, bare metal on the right, green fill elsewhere.
  const uv = Float32Array.from([0, 0, .5, 0, .5, .5, 0, .5, .5, 0, 1, 0, 1, .5, .5, .5]), indices = Uint16Array.from([0, 1, 2, 0, 2, 3]);
  const views = [Buffer.from(uv.buffer, 0, 32), Buffer.from(uv.buffer, 32, 32), Buffer.from(indices.buffer)];
  const info = () => ({ pbrMetallicRoughness: { metallicRoughnessTexture: { index: 0 } } });
  const json = { textures: [{ source: 0 }], materials: [info(), info(), { pbrMetallicRoughness: { metallicRoughnessTexture: { index: 0, extensions: { KHR_texture_transform: { scale: [3, 1] } } } } }],
    bufferViews: [{}, {}, {}], accessors: [{ bufferView: 0, componentType: 5126, count: 4, type: "VEC2" }, { bufferView: 1, componentType: 5126, count: 4, type: "VEC2" },
      { bufferView: 2, componentType: 5123, count: 6, type: "SCALAR" }],
    meshes: [{ primitives: [{ attributes: { TEXCOORD_0: 0 }, indices: 2, material: 0 }, { attributes: { TEXCOORD_0: 1 }, indices: 2, material: 1 },
      { attributes: { TEXCOORD_0: 1 }, indices: 2, material: 2 }] }] };
  const coverage = chartCoverage(json, async index => views[index], texture => texture.source), users = coverage.users(0);
  assert.deepEqual(users.map(([material]) => material), [0, 1, 2]);
  const page = texels(32, 32, (u, v) => v >= .5 ? [0, 255, 0, 255] : u < .5 ? [255, 204, 0, 255] : [255, 51, 255, 255]);
  const paint = await coverage.mask([users[0]], 32, 32), metal = await coverage.mask([users[1]], 32, 32), both = await coverage.mask(users.slice(0, 2), 32, 32);
  assert.deepEqual([paint[8 * 32 + 8], paint[8 * 32 + 24], paint[24 * 32 + 8], metal[8 * 32 + 24], metal[8 * 32 + 8]], [1, 0, 0, 1, 0]);
  const round = ({ roughness, metalness }) => [+roughness.toFixed(2), +metalness.toFixed(2)];
  // A page mean would call both surfaces half metal. One texel of the neighbour at the seam is the tolerance.
  assert.deepEqual(round(surfaceConstants(page, paint)).map((value, i) => Math.abs(value - [.8, 0][i]) < .07), [true, true]);
  assert.deepEqual(round(surfaceConstants(page, metal)).map((value, i) => Math.abs(value - [.2, 1][i]) < .07), [true, true]);
  assert.deepEqual(round(surfaceConstants(page, both)), [.5, .5]);
  assert.deepEqual(round(surfaceConstants(page)), [.5, .5], "without coverage, charted texels are told from the fill colours");
  // A texture that repeats has no unused area, and one without the UV set cannot be judged.
  assert.equal(await coverage.mask([users[2]], 32, 32), null);
  json.meshes[0].primitives[0].attributes = {};
  assert.equal(await coverage.mask([users[0]], 32, 32), null);
});

/** A published city in miniature: geometry and images share one buffer, as packs do. */
async function fixture(t, { meshopt = false, cutout = false, packedSurface = false, creaseCarrier = false, aliasPigments = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "city-gpu-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source", "city.glb");
  await mkdir(join(dirname(source), "city-data"), { recursive: true });
  const pictures = {
    colour: [texels(30, 18, (u, v) => [30 + 200 * u, 90 + 100 * v, 60, 255]), 30, 18],
    flat: [texels(16, 16, () => [128, 128, 255, 255]), 16, 16],
    bumps: [texels(256, 256, (u, v) => [128 + 50 * Math.sin(u * 12), 128 + 50 * Math.cos(v * 9), 240, 255]), 256, 256],
    surface: [texels(256, 256, u => u < .5 ? [255, 102, 51, 255] : packedSurface ? [60, 204, 153, 255] : [0, 255, 0, 255]), 256, 256],
    glow: [texels(64, 64, (u, v) => u > .9 && v > .9 ? [250, 220, 90, 255] : [0, 0, 0, 255]), 64, 64],
    edge: [texels(32, 32, (u, v) => [255 * u, 255 * v, 0, 255]), 32, 32],
    detail: [texels(16, 16, (u, v) => [255 * u, 255 * u, 255 * u, 255 * v]), 16, 16],
    shop: [texels(256, 256, (u, v) => [200 * u + 20, 60, 180 * v + 30, cutout && u % .0625 < .035 ? 0 : 255]), 256, 256],
  };
  const geometry = Buffer.from(Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer), indices = Buffer.from(Uint16Array.from([0, 1, 2, 0]).buffer);
  if (aliasPigments) {
    // A one- or two-level change to one blue texel produces the same mip
    // chain for the first three sources. A different base pigment survives.
    for (const [change, name] of ["panel", "panel variant", "private binding", "different finish", "custom sampling"].entries()) {
      const rgba = texels(8, 8, () => [60, 90, name === "different finish" ? 220 : 110, 255]);
      rgba[2] += change;
      pictures[name] = [rgba, 8, 8];
    }
  }
  const parts = [], bufferViews = [], images = [];
  let end = 0;
  const add = bytes => {
    bufferViews.push({ buffer: 0, byteOffset: end, byteLength: bytes.length });
    parts.push(bytes, Buffer.alloc((4 - bytes.length % 4) % 4));
    end += Math.ceil(bytes.length / 4) * 4;
    return bufferViews.length - 1;
  };
  // Images sit between the two geometry views, so geometry must be repacked around them.
  const positionView = add(geometry);
  for (const [name, [rgba, width, height]] of Object.entries(pictures)) {
    const source = await png(rgba, width, height);
    const webp = name === "panel variant";
    images.push({ name, mimeType: webp ? "image/webp" : "image/png",
      bufferView: add(webp ? await sharp(source).webp({ lossless: true }).toBuffer() : source) });
  }
  images.push({ name: "shop again", mimeType: "image/png", bufferView: add(await png(...pictures.shop)) });
  const indexView = add(indices);
  const packedUvs = packedSurface ? [[.04, .04, .43, .04, .04, .96], [.55, .04, .93, .04, .93, .96]]
    .map(uv => add(Buffer.from(Float32Array.from(uv).buffer))) : [];
  const creaseUvs = creaseCarrier ? add(Buffer.from(Float32Array.from([0, 0, 1, 0, 0, 1]).buffer)) : undefined;
  const creases = creaseCarrier
    ? add(Buffer.from(Float32Array.from([.002, .01, .02, .03, .05, .002, .01, .03, .002, .01, .02, .03]).buffer)) : undefined;
  await writeFile(join(dirname(source), "city-data", "chunk.bin"), Buffer.concat(parts, end));
  const index = name => images.findIndex(image => image.name === name);
  const json = { asset: { version: "2.0" }, scene: 0, extensionsUsed: ["KHR_mesh_quantization"], extensionsRequired: ["KHR_mesh_quantization"],
    scenes: [{ nodes: [0], extras: { worldSpec: true, worldSpecConcreteDetail: { version: 1, texture: index("edge") } } }],
    nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }, { attributes: { POSITION: 0 }, indices: 1, material: 1 }] }],
    accessors: [{ bufferView: positionView, componentType: 5126, count: 3, type: "VEC3", min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: indexView, componentType: 5123, count: 3, type: "SCALAR" }],
    buffers: [{ uri: "city-data/chunk.bin", byteLength: end }], bufferViews, images,
    samplers: [{ wrapS: 10497, wrapT: 10497 }],
    textures: images.map((_, source) => ({ sampler: 0, source })),
    materials: [
      { name: "wall", pbrMetallicRoughness: { baseColorTexture: { index: index("colour") }, metallicRoughnessTexture: { index: index("surface") }, roughnessFactor: .5 },
        normalTexture: { index: index("flat") }, occlusionTexture: { index: index("edge") }, emissiveTexture: { index: index("glow") },
        extras: { worldSpecSurface: { family: "Masonry", detailTexture: index("detail") } } },
      { name: "goods", pbrMetallicRoughness: { baseColorTexture: { index: index("shop") } }, normalTexture: { index: index("bumps") },
        ...(cutout ? { alphaMode: "MASK", alphaCutoff: .72 } : {}),
        extras: { worldSpecSurface: { family: "Shop inventory" } } },
      { name: "more goods", pbrMetallicRoughness: { baseColorTexture: { index: index("shop again") } }, extras: { worldSpecSurface: { family: "Shop inventory" } } },
    ] };
  if (aliasPigments) {
    for (const name of ["panel", "panel variant", "private binding", "different finish", "custom sampling"]) {
      json.materials.push({ name, pbrMetallicRoughness: { baseColorTexture: { index: index(name) } },
        ...(name === "custom sampling" && { extras: { worldSpecConcrete: true } }) });
    }
    const variant = index("panel variant");
    json.textures[variant] = { sampler: 0, extensions: { EXT_texture_webp: { source: variant } } };
    json.extensionsUsed.push("EXT_texture_webp");
    json.scenes[0].extras.unrecognizedReader = { binding: index("private binding") };
  }
  if (packedSurface) {
    const texture = index("surface");
    json.materials[0].extras.materialSpec = { live: [{ id: "lightFloor", arguments: { color: { components: [{ value: 0 }, { texture, channel: 1 }, { value: 0 }] } } }] };
    json.materials[1].pbrMetallicRoughness.metallicRoughnessTexture = { index: texture };
    for (const [part, view] of packedUvs.entries()) {
      json.meshes[0].primitives[part].attributes.TEXCOORD_0 = json.accessors.push({ bufferView: view, componentType: 5126, count: 3, type: "VEC2" }) - 1;
    }
  }
  if (creaseCarrier) {
    json.extensionsUsed.push("KHR_texture_transform");
    const [crease, thin, unmarked] = json.materials;
    crease.extras.materialSpecEdge = { width: .004, creases: true, from: .1, to: .9 };
    crease.occlusionTexture = { index: index("edge"), texCoord: 1, strength: 0,
      extensions: { KHR_texture_transform: { offset: [.1, .2], scale: [.3, .4] } } };
    thin.extras.materialSpecEdge = { width: 0, creases: true, from: .1, to: .9 };
    thin.occlusionTexture = { index: index("edge"), strength: .4 };
    unmarked.extras.materialSpecEdge = { width: .004, from: .1, to: .9 };
    unmarked.occlusionTexture = { index: index("flat") };
    const attributes = json.meshes[0].primitives[0].attributes;
    attributes.TEXCOORD_0 = attributes.TEXCOORD_1 =
      json.accessors.push({ bufferView: creaseUvs, componentType: 5126, count: 3, type: "VEC2" }) - 1;
    attributes._MS_CREASE = json.accessors.push({ bufferView: creases, componentType: 5126, count: 3, type: "VEC4" }) - 1;
  }
  if (meshopt) {
    // As a mobile pack: the view's bytes live in the extension and its own buffer is the fallback.
    const view = bufferViews[positionView];
    json.buffers.push({ byteLength: 36, extensions: { EXT_meshopt_compression: { fallback: true } } });
    bufferViews[positionView] = { buffer: 1, byteOffset: 0, byteLength: 36, byteStride: 12,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: view.byteOffset, byteLength: view.byteLength, byteStride: 12, count: 3, mode: "ATTRIBUTES" } } };
  }
  await writeFile(source, entryBytes(json, Buffer.alloc(0)));
  const options = { source, cacheDirectory: join(root, "cache"), workers: 2, cli: process.env.SUPERSPEC_TEXTURE_TEST_CLI };
  const staged = async (folder, extra) => {
    const destination = join(root, folder, "city.glb"), report = await stageCityGpuTextures({ ...options, destination, ...extra });
    const { json } = readCityEntry(await readFile(destination)), files = new Map();
    const bytes = async view => {
      const place = view.extensions?.EXT_meshopt_compression ?? view, uri = json.buffers[place.buffer].uri;
      if (!files.has(uri)) files.set(uri, await readFile(join(dirname(destination), uri)));
      return files.get(uri).subarray(place.byteOffset ?? 0, (place.byteOffset ?? 0) + place.byteLength);
    };
    const image = async texture => {
      const record = json.images[json.textures[texture].extensions.KHR_texture_basisu.source];
      assert.equal(record.mimeType, "image/ktx2");
      return { name: record.name, view: record.bufferView, buffer: json.bufferViews[record.bufferView].buffer, ...await referenceKtx2(await bytes(json.bufferViews[record.bufferView])) };
    };
    return { destination, report, json, bytes, image };
  };
  return { root, source, json, pictures, geometry, indices, options, staged };
}

test("native city payloads verify immutable cache receipts", async t => {
  const f = await fixture(t), original = await readFile(f.source);
  const cold = await f.staged("native-first", { tier: "low" });
  assert.match(cold.report.encodingRecipe, /^superspec-delivery-ktx2-/);
  assert.ok(cold.report.encodedTextures > 0);
  const warm = await f.staged("native-second", { tier: "low" });
  assert.equal(warm.report.encodedTextures, 0);
  assert.equal(warm.report.reusedTextures, cold.report.encodedTextures);
  assert.deepEqual(await readFile(cold.destination), await readFile(warm.destination));
  const used = cold.report.records.find(record => /^[a-f0-9]{64}$/.test(record.key));
  assert.ok(used);
  const payloadPath = join(f.options.cacheDirectory, `${used.key}.ktx2`);
  const receiptPath = payloadPath + ".json";
  const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
  assert.equal(receipt.sha256, hash(await readFile(payloadPath)));
  await writeFile(receiptPath, JSON.stringify({ ...receipt, sha256: "0".repeat(64) }));
  await assert.rejects(f.staged("native-invalid", { tier: "low" }), /Invalid native texture receipt/);
  assert.deepEqual(await readFile(f.source), original);
});

test("a staged city requires KTX2 for every texture and keeps geometry and bindings", async t => {
  const f = await fixture(t), before = await readFile(f.source);
  const { json, report, bytes, image, destination } = await f.staged("medium", { tier: "medium", measure: true });
  assert.ok(json.extensionsRequired.includes("KHR_texture_basisu") && json.extensionsUsed.includes("KHR_texture_basisu"));
  assert.ok(json.extensionsRequired.includes("KHR_mesh_quantization"));
  assert.ok(json.textures.every(texture => texture.source === undefined && Number.isInteger(texture.extensions.KHR_texture_basisu.source)));
  assert.equal(json.scenes[0].extras.worldSpecTextureLod, undefined, "Medium publishes no distant companions");
  // Geometry bytes are exact and its buffer keeps index 0, without the images.
  assert.deepEqual(Buffer.from(await bytes(json.bufferViews[json.accessors[0].bufferView])), f.geometry);
  assert.deepEqual(Buffer.from(await bytes(json.bufferViews[json.accessors[1].bufferView])), f.indices);
  assert.equal(json.buffers[0].byteLength, 44);
  const wall = json.materials[0], goods = json.materials[1];
  // The exactly flat normal page is gone; the textured one is not.
  assert.equal(wall.normalTexture, undefined);
  assert.equal(report.droppedFlatNormals, 1);
  assert.equal(report.droppedMapBindings, 1);
  assert.equal(report.resizedImages, 0, "codec conversion and block alignment do not count as downsampling");
  assert.ok(goods.normalTexture);
  assert.equal(json.images.some(record => record.name === "flat"), false);
  // 30x18 becomes whole blocks; nothing else changes size at Medium.
  const colour = await image(wall.pbrMetallicRoughness.baseColorTexture.index);
  assert.deepEqual([colour.name, colour.width, colour.height, colour.uastc], ["colour", 32, 20, true], "Medium colour is UASTC");
  const resized = await sharp(Buffer.from(f.pictures.colour[0]), { raw: { width: 30, height: 18, channels: 4 } }).resize({ width: 32, height: 20, fit: "fill" }).raw().toBuffer();
  assert.ok(psnr(resized, colour.rgba) > 30);
  for (const [texture, name, picture, channels] of [[goods.normalTexture.index, "bumps", f.pictures.bumps, [0, 1]],
    [wall.pbrMetallicRoughness.metallicRoughnessTexture.index, "surface", f.pictures.surface, [1, 2]],
    [wall.occlusionTexture.index, "edge", f.pictures.edge, [0, 1]], [wall.emissiveTexture.index, "glow", f.pictures.glow, [0, 1, 2]]]) {
    const shown = await image(texture);
    assert.deepEqual([shown.name, shown.width, shown.height], [name, picture[1], picture[2]]);
    assert.ok(psnr(picture[0], shown.rgba, channels) > 30, `${name}: ${psnr(picture[0], shown.rgba, channels).toFixed(1)} dB`);
  }
  // References outside glTF materials follow the renumbered textures.
  const detail = await image(wall.extras.worldSpecSurface.detailTexture);
  assert.deepEqual([detail.name, detail.hasAlpha, detail.uastc], ["detail", true, true]);
  assert.ok(psnr(f.pictures.detail[0], detail.rgba, [3]) > 30);
  assert.equal((await image(json.scenes[0].extras.worldSpecConcreteDetail.texture)).name, "edge");
  assert.deepEqual([...gpuTextureRoles(json).values()].map(roles => [...roles].join("+")).sort(),
    ["color", "color", "color", "detail", "emissive", "mr", "normal", "occlusion+grain"].sort());
  // Identical pages are stored once.
  const shop = await image(goods.pbrMetallicRoughness.baseColorTexture.index), again = await image(json.materials[2].pbrMetallicRoughness.baseColorTexture.index);
  assert.equal(shop.view, again.view);
  assert.equal(report.uniqueTextures, 7);
  // Resident sizes: 16 bytes a 4x4 block on desktop, 8 for opaque ETC1S on a phone.
  assert.equal(report.byRole.detail.desktopBytes, 16 * (16 + 4 + 1 + 1 + 1));
  assert.equal(report.byRole.emissive.phoneBytes, 8 * (256 + 64 + 16 + 4 + 1 + 1 + 1));
  assert.equal(report.rgba8Bytes > report.desktopBytes * 3, true);
  assert.ok(report.byRole.normal.psnr.min > 30);
  assert.deepEqual(await readFile(f.source), before);
  await assert.rejects(stageCityGpuTextures({ ...f.options, destination: join(dirname(f.source), "other.glb") }), /separate directory/);
  await assert.rejects(stageCityGpuTextures({ ...f.options, source: destination, destination: join(f.root, "twice", "city.glb") }), /already uses KTX2/);
  // A second publication reuses every encoded texture and writes the same entry.
  const repeat = await f.staged("repeat", { tier: "medium" });
  assert.deepEqual([repeat.report.encodedTextures, repeat.report.reusedTextures], [0, 7]);
  assert.deepEqual(await readFile(repeat.destination), await readFile(destination));
});

test("equivalent encoded pigments share the GPU image while an opaque reference retains a separate view of the same bytes", async t => {
  const f = await fixture(t, { aliasPigments: true });
  const { json, report } = await f.staged("alias-pigments", { maps: { dropFlatNormals: false }, colorCodec: "etc1s" });
  const binding = name => {
    const material = json.materials.find(m => m.name === name);
    const id = material.pbrMetallicRoughness.baseColorTexture.index;
    const image = json.images[json.textures[id].extensions.KHR_texture_basisu.source];
    assert.equal(image.name, name);
    return { id, view: image.bufferView };
  };
  const panel = binding("panel"), variant = binding("panel variant"), opaque = binding("private binding"), different = binding("different finish");
  assert.notEqual(panel.id, variant.id);
  assert.equal(panel.view, variant.view);
  assert.notEqual(panel.view, opaque.view);
  assert.deepEqual(json.bufferViews[opaque.view], json.bufferViews[panel.view]);
  assert.equal(json.scenes[0].extras.unrecognizedReader.binding, opaque.id);
  assert.notDeepEqual(json.bufferViews[different.view], json.bufferViews[panel.view]);
  const custom = binding("custom sampling");
  assert.notEqual(panel.view, custom.view);
  assert.deepEqual(json.bufferViews[custom.view], json.bufferViews[panel.view]);
  assert.ok(report.identicalPayloadBytesSaved >= 3 * json.bufferViews[panel.view].byteLength);
  assert.ok(report.equivalentColorViews >= 1);
});

test("meshopt views of a mobile pack are repacked through their extension", async t => {
  const f = await fixture(t, { meshopt: true });
  const { json, bytes } = await f.staged("mobile", { tier: "medium" });
  const view = json.bufferViews[json.accessors[0].bufferView];
  assert.deepEqual([view.buffer, view.byteOffset, view.byteLength], [1, 0, 36], "the fallback placement is untouched");
  assert.equal(view.extensions.EXT_meshopt_compression.buffer, 0);
  assert.deepEqual(Buffer.from(await bytes(view)), f.geometry);
  assert.deepEqual(json.buffers[1], { byteLength: 36, extensions: { EXT_meshopt_compression: { fallback: true } } });
});

test("Low halves normal and roughness pages, quarters emission and pairs distant companions", async t => {
  const f = await fixture(t);
  const { json, report, image } = await f.staged("low", { tier: "low" });
  const wall = json.materials[0], goods = json.materials[1];
  assert.deepEqual((({ width, height }) => [width, height])(await image(wall.pbrMetallicRoughness.metallicRoughnessTexture.index)), [128, 128]);
  assert.deepEqual((({ width, height }) => [width, height])(await image(wall.emissiveTexture.index)), [16, 16]);
  assert.deepEqual((({ width, height }) => [width, height])(await image(wall.occlusionTexture.index)), [32, 32]);
  const normal = await image(goods.normalTexture.index);
  assert.deepEqual([normal.width, normal.height], [128, 128]);
  // Shop goods stream: their colour pages start as quarter-edge companions in the first-frame buffers.
  const pairs = json.scenes[0].extras.worldSpecTextureLod.pairs, near = goods.pbrMetallicRoughness.baseColorTexture.index;
  assert.deepEqual(pairs.map(pair => pair.near).sort(), [near, json.materials[2].pbrMetallicRoughness.baseColorTexture.index].sort());
  const far = await image(pairs.find(pair => pair.near === near).far), full = await image(near);
  assert.deepEqual([full.width, full.height, far.width, far.height], [256, 256, 64, 64]);
  assert.deepEqual([full.uastc, json.scenes[0].extras.worldSpecTextureLod.exclusive], [false, true], "reduced tiers publish colour as ETC1S");
  assert.equal(json.textures[pairs[0].far].sampler, json.textures[pairs[0].near].sampler);
  assert.notEqual(far.buffer, full.buffer, "near textures are fetched separately");
  assert.equal(far.buffer, (await image(wall.emissiveTexture.index)).buffer);
  const expected = await sharp(Buffer.from(f.pictures.shop[0]), { raw: { width: 256, height: 256, channels: 4 } }).resize(64, 64).raw().toBuffer();
  assert.ok(psnr(expected, far.rgba) > 28);
  assert.equal(report.texturePairs, 2);
  assert.equal(report.resizedImages, 3, "neither distant companion counts as a downsampled near map");
  // The reduced tiers compress data maps harder; a strong normal page survives the weak-normal cut.
  assert.deepEqual([report.byRole.mr.codecs, report.byRole.normal.codecs, report.droppedWeakNormals], [{ "data-small": 1 }, { normal: 1 }, 0]);
  assert.ok(normalStrength(f.pictures.bumps[0]) > 30);
  // A page that tilts normals by a degree or so is not worth its memory at Low. Its material falls back to the surface normal.
  const faint = texels(64, 64, (u, v) => [128 + 3 * Math.sin(u * 20), 128 + 3 * Math.cos(v * 20), 255, 255]);
  assert.ok(normalStrength(faint) > 1.5 && normalStrength(faint) < 3.5);
  assert.equal(normalStrength(f.pictures.flat[0]), 0);
  const { json: source, tail } = readCityEntry(await readFile(f.source)), entry = join(f.root, "faint", "city.glb");
  await mkdir(join(dirname(entry), "city-data"), { recursive: true });
  const bytes = await png(faint, 64, 64), chunk = await readFile(join(dirname(f.source), "city-data", "chunk.bin"));
  source.buffers[0].byteLength = chunk.length + bytes.length;
  source.images.push({ name: "faint", mimeType: "image/png", bufferView: source.bufferViews.push({ buffer: 0, byteOffset: chunk.length, byteLength: bytes.length }) - 1 });
  source.materials[2].normalTexture = { index: source.textures.push({ sampler: 0, source: source.images.length - 1 }) - 1 };
  await writeFile(join(dirname(entry), "city-data", "chunk.bin"), Buffer.concat([chunk, bytes]));
  await writeFile(entry, entryBytes(source, tail));
  const weak = await stageCityGpuTextures({ ...f.options, source: entry, destination: join(f.root, "faint-low", "city.glb"), tier: "low" });
  assert.equal(weak.droppedWeakNormals, 1);
  const staged = readCityEntry(await readFile(weak.destination)).json;
  assert.equal(staged.materials[2].normalTexture, undefined);
  assert.ok(staged.materials[1].normalTexture);
  const kept = await stageCityGpuTextures({ ...f.options, source: entry, destination: join(f.root, "faint-medium", "city.glb"), tier: "medium" });
  assert.deepEqual([kept.droppedWeakNormals, kept.droppedFlatNormals], [0, 1], "Medium keeps every map that does anything");
  assert.ok(report.firstFrame.desktopBytes < report.desktopBytes && report.firstFrame.downloadBytes < report.textureBytes);
});

test("native distance companions retain unit tangent normals and authored cutout coverage", async t => {
  const f = await fixture(t, { cutout: true });
  const { json, image, bytes } = await f.staged("native-normal-distance", { tier: "medium", maps: { streaming: "all" } });
  const near = json.materials[1].normalTexture.index;
  const { far } = json.scenes[0].extras.worldSpecTextureLod.pairs.find(pair => pair.near === near);
  const source = await image(near), distant = await image(far);
  assert.deepEqual([source.width, source.height, distant.width, distant.height], [256, 256, 64, 64]);
  const meanLengthError = ({ rgba }) => {
    let error = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const [x, y, z] = rgba.subarray(i, i + 3);
      error += Math.abs(Math.hypot(x - 127.5, y - 127.5, z - 127.5) / 127.5 - 1);
    }
    return error / (rgba.length / 4);
  };
  assert.ok(meanLengthError(source) > .035, "near retains its prepared base texels");
  assert.ok(meanLengthError(distant) < .025, "each coarse normal is renormalized before encoding");

  const cutoffTexture = json.materials[1].pbrMetallicRoughness.baseColorTexture.index;
  const cutout = await image(json.scenes[0].extras.worldSpecTextureLod.pairs.find(pair => pair.near === cutoffTexture).far);
  const [pigment, width, height] = f.pictures.shop;
  const raw = { raw: { width, height, channels: 4 } };
  const [color, coverage] = await Promise.all([
    sharp(pigment, raw).removeAlpha().resize(64, 64).raw().toBuffer(),
    sharp(pigment, raw).extractChannel(3).resize(64, 64).raw().toBuffer(),
  ]);
  const prepared = Buffer.alloc(coverage.length * 4);
  for (let i = 0; i < coverage.length; i++) {
    color.copy(prepared, i * 4, i * 3, (i + 1) * 3);
    prepared[i * 4 + 3] = coverage[i];
  }
  const codec = await nativeTextureCodec(await materialsCli(), 1);
  try {
    assert.equal(json.materials[1].alphaCutoff, .72);
    assert.deepEqual(await bytes(json.bufferViews[cutout.view]), await codec.encode(prepared, 64, 64, "color"));
  } finally { await codec.close(); }
});

test("a streamed Medium keeps a page too large for the encoder as published beside its paired textures", async t => {
  const f = await fixture(t), { json: source, tail } = readCityEntry(await readFile(f.source)), entry = join(f.root, "large", "city.glb");
  await mkdir(join(dirname(entry), "city-data"), { recursive: true });
  // Over the WebAssembly encoder's 12 M texels; a flat colour keeps the PNG small.
  const side = 3600, bytes = await sharp({ create: { width: side, height: side, channels: 4, background: { r: 150, g: 70, b: 40, alpha: 1 } } }).png().toBuffer();
  const chunk = await readFile(join(dirname(f.source), "city-data", "chunk.bin"));
  source.buffers[0].byteLength = chunk.length + bytes.length;
  source.images.push({ name: "large", mimeType: "image/png", bufferView: source.bufferViews.push({ buffer: 0, byteOffset: chunk.length, byteLength: bytes.length }) - 1 });
  source.materials[0].pbrMetallicRoughness.baseColorTexture = { index: source.textures.push({ sampler: 0, source: source.images.length - 1 }) - 1 };
  source.materials[0].extras.worldSpecSurface = { family: "Shop inventory", recipe: "stock-panel" };
  delete source.materials[0].emissiveTexture;
  await writeFile(join(dirname(entry), "city-data", "chunk.bin"), Buffer.concat([chunk, bytes]));
  await writeFile(entry, entryBytes(source, tail));
  const destination = join(f.root, "large-medium", "city.glb");
  const report = await stageCityGpuTextures({ ...f.options, source: entry, destination, tier: "medium", maps: { colorCodec: "uastc", streaming: "all" } });
  const { json } = readCityEntry(await readFile(destination)), wall = json.textures[json.materials[0].pbrMetallicRoughness.baseColorTexture.index];
  assert.equal(wall.extensions?.KHR_texture_basisu, undefined);
  assert.deepEqual([json.images[wall.source].name, json.images[wall.source].mimeType], ["large", "image/png"]);
  assert.equal(report.records.filter(record => record.kept).length, 1);
  assert.ok(report.firstFrame.desktopBytes >= side * side * 4, "the core image requires RGBA residency");
  assert.ok(report.firstFrame.phoneBytes >= side * side * 4);
  const pairs = json.scenes[0].extras.worldSpecTextureLod.pairs;
  assert.ok(pairs.length > 0 && pairs.every(pair => json.textures[pair.far].extensions.KHR_texture_basisu && json.textures[pair.near].extensions.KHR_texture_basisu));

  const streamed = join(f.root, "large-core-medium", "city.glb");
  const selected = await stageMediumCity(entry, streamed, { ...f.options, streamCore: true });
  const result = readCityEntry(await readFile(streamed)), { json: alternate } = result;
  const nearId = alternate.materials[0].pbrMetallicRoughness.baseColorTexture.index;
  const core = alternate.scenes[0].extras.worldSpecTextureLod.pairs.find(pair => pair.near === nearId);
  assert.equal(selected.coreTexturePairs, 1);
  assert.ok(selected.firstFrame.desktopBytes < side * side * 4, "the editor starts from the coarse core companion");
  const near = alternate.textures[core.near], far = alternate.textures[core.far];
  assert.equal(near.sampler, far.sampler);
  assert.deepEqual([near.extensions, far.extensions], [undefined, undefined]);
  assert.deepEqual([alternate.images[near.source].mimeType, alternate.images[far.source].mimeType], ["image/png", "image/png"]);
  const image = index => imageBytes(alternate, result.tail, dirname(streamed), alternate.images[index]);
  assert.deepEqual(await image(near.source), bytes, "ordinary glTF readers use the exact existing full-resolution image");
  const coarse = await sharp(await image(far.source)).metadata();
  assert.deepEqual([coarse.width, coarse.height], [side / 4, side / 4]);
  assert.equal((await stageMediumCity(entry, streamed, { ...f.options, streamCore: true })).reusedCoreTextures, 1);

  const ordinary = join(f.root, "large-no-streaming", "city.glb");
  const disabled = await stageMediumCity(entry, ordinary, { ...f.options, streaming: false, streamCore: true });
  assert.equal(disabled.coreTexturePairs, undefined);
  const fallback = readCityEntry(await readFile(ordinary));
  assert.equal(fallback.json.scenes[0].extras.worldSpecTextureLod, undefined);
  const original = fallback.json.images[fallback.json.textures[nearId].source];
  assert.deepEqual(await imageBytes(fallback.json, fallback.tail, dirname(ordinary), original), bytes);
});

test("an image past the stated edge stays portable while the other textures are encoded", async t => {
  const f = await fixture(t), { json: source, tail } = readCityEntry(await readFile(f.source)), entry = join(f.root, "wide", "city.glb");
  await mkdir(join(dirname(entry), "city-data"), { recursive: true });
  const bytes = await sharp({ create: { width: 4104, height: 8, channels: 4, background: { r: 90, g: 120, b: 60, alpha: 1 } } }).png().toBuffer();
  const chunk = await readFile(join(dirname(f.source), "city-data", "chunk.bin"));
  source.buffers[0].byteLength = chunk.length + bytes.length;
  source.images.push({ name: "wide", mimeType: "image/png", bufferView: source.bufferViews.push({ buffer: 0, byteOffset: chunk.length, byteLength: bytes.length }) - 1 });
  source.materials[0].pbrMetallicRoughness.baseColorTexture = { index: source.textures.push({ sampler: 0, source: source.images.length - 1 }) - 1 };
  await writeFile(join(dirname(entry), "city-data", "chunk.bin"), Buffer.concat([chunk, bytes]));
  await writeFile(entry, entryBytes(source, tail));
  const stage = async (name, maps) => {
    const destination = join(f.root, name, "city.glb");
    await stageCityGpuTextures({ ...f.options, source: entry, destination, tier: "high", maps });
    const result = readCityEntry(await readFile(destination));
    const texture = result.json.textures[result.json.materials[0].pbrMetallicRoughness.baseColorTexture.index];
    return { ...result, destination, texture, image: result.json.images[texture.source] };
  };
  const kept = await stage("wide-kept", { ...gpuTextureTiers.high, keepEdgeAbove: 4096 });
  assert.equal(kept.texture.extensions?.KHR_texture_basisu, undefined);
  assert.deepEqual(await imageBytes(kept.json, kept.tail, dirname(kept.destination), kept.image), bytes);
  assert.ok(kept.json.textures.some(texture => texture.extensions?.KHR_texture_basisu), "The ordinary textures are still encoded.");
  const encoded = await stage("wide-encoded", gpuTextureTiers.high);
  assert.ok(encoded.texture.extensions?.KHR_texture_basisu, "Without a stated edge the wide image is encoded with the rest.");
});

test("Very Low keeps colour, emission and finish detail with constant roughness and metalness", async t => {
  const f = await fixture(t);
  const { json, report, image } = await f.staged("very-low", { tier: "very-low" });
  const wall = json.materials[0];
  // Charted texels are G 102 and B 51 of 255: 0.4 rough and 0.2 metal, times the authored 0.5 roughness factor.
  assert.deepEqual([wall.pbrMetallicRoughness.roughnessFactor, wall.pbrMetallicRoughness.metallicFactor], [.2, .2]);
  assert.equal(wall.pbrMetallicRoughness.metallicRoughnessTexture ?? wall.normalTexture ?? wall.occlusionTexture ?? json.materials[1].normalTexture, undefined);
  assert.deepEqual(json.materials[1].pbrMetallicRoughness.roughnessFactor, undefined, "a material without the map keeps its factors");
  assert.deepEqual(json.images.filter(record => record.name).map(record => record.name).sort(), ["colour", "detail", "edge", "glow", "shop", "shop again"]);
  assert.equal((await image(wall.extras.worldSpecSurface.detailTexture)).name, "detail");
  assert.equal((await image(json.scenes[0].extras.worldSpecConcreteDetail.texture)).name, "edge", "the grain reference outlives the occlusion slot");
  assert.equal((await image(wall.emissiveTexture.index)).width, 16);
  assert.equal(report.droppedImages, 3);
  assert.equal(report.resizedImages, 1);
  assert.equal(report.droppedMapBindings, 4, "a dropped occlusion binding is counted even when the grain still uses that image");
  assert.deepEqual([report.byRole.mr.dropped, report.byRole.normal.dropped, report.byRole["grain+occlusion"].dropped], [1, 2, 0]);
});

test("Very Low packed data keeps exact bytes and the shared roughness map keeps per-receiver factors", async t => {
  const f = await fixture(t, { packedSurface: true });
  const { json, bytes } = await f.staged("very-low-packed", { tier: "very-low" });
  for (const [material, expected] of [[json.materials[0], [.2, .2]], [json.materials[1], [.8, .6]]]) {
    const pbr = material.pbrMetallicRoughness;
    assert.equal(pbr.metallicRoughnessTexture, undefined);
    assert.deepEqual([pbr.roughnessFactor, pbr.metallicFactor], expected);
  }
  const { texture } = json.materials[0].extras.materialSpec.live[0].arguments.color.components[1];
  const target = json.images[json.textures[texture].source];
  const input = await readFile(join(dirname(f.source), f.json.buffers[0].uri));
  const source = f.json.bufferViews[f.json.images.find(image => image.name === "surface").bufferView];
  assert.equal(target.mimeType, "image/png");
  assert.deepEqual(await bytes(json.bufferViews[target.bufferView]), input.subarray(source.byteOffset, source.byteOffset + source.byteLength));
});

test("Very Low retains authored crease carriers while still dropping ordinary occlusion slots", async t => {
  const f = await fixture(t, { creaseCarrier: true });
  const delivered = join(f.root, "crease-mobile", "city.glb");
  await stageMobileCity(f.source, delivered, "very-low", {
    gpuTextures: { cli: await materialsCli(), cacheDirectory: f.options.cacheDirectory, workers: 1 } });
  const direct = await f.staged("crease-gpu", { tier: "very-low" });
  const source = f.json.materials[0];
  const edgeTexture = f.json.textures[source.occlusionTexture.index];
  const expected = await imageBytes(f.json, Buffer.alloc(0), dirname(f.source), f.json.images[edgeTexture.source]);
  for (const destination of [direct.destination, delivered]) {
    const { json, tail } = readCityEntry(await readFile(destination));
    const [crease, thin, unmarked] = json.materials;
    assert.deepEqual(crease.extras.materialSpecEdge, source.extras.materialSpecEdge);
    assert.ok(crease.occlusionTexture, "the authored crease still has its real AO carrier");
    assert.deepEqual(crease.occlusionTexture, { ...source.occlusionTexture, index: crease.occlusionTexture.index });
    assert.equal(thin.occlusionTexture, undefined, "the same image does not preserve an unrelated occlusion binding");
    assert.equal(unmarked?.occlusionTexture, undefined, "positive width alone does not keep the carrier");
    const texture = json.textures[crease.occlusionTexture.index];
    assert.deepEqual(json.samplers[texture.sampler], f.json.samplers[edgeTexture.sampler]);
    const image = json.images[texture.source];
    assert.equal(image.mimeType, "image/png");
    assert.equal(json.scenes[0].extras.worldSpecConcreteDetail.texture, crease.occlusionTexture.index);
    assert.deepEqual(await imageBytes(json, tail, dirname(destination), image), expected);
    const attributes = json.meshes[0].primitives[0].attributes;
    assert.ok(Number.isInteger(attributes.TEXCOORD_1));
    assert.equal(json.accessors[attributes._MS_CREASE].type, "VEC4");
  }
});

test("mobile probe volumes round trip external and embedded layouts through the ordinary glTF buffer decoder", async t => {
  const dir = await mkdtemp(join(tmpdir(), "city-probe-delivery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const encoding of ["rgb16f", "sky-bounce-rgba16f"]) {
    const embedded = encoding === "sky-bounce-rgba16f";
    const payload = Buffer.alloc(8 * (encoding === "sky-bounce-rgba16f" ? 96 : 36));
    for (let i = 0; i < payload.length; i++) payload[i] = (i % 13) + Math.floor(i / 64);
    const record = { version: 1, encoding, dimensions: [2, 2, 2], origin: [8, -2, 4], spacing: 2, strength: .8, bufferView: 0 };
    const scene = { asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [],
      extras: { worldSpec: true, superspec: { lighting: { version: 1, probes: record } } } }],
      nodes: [], meshes: [], accessors: [], materials: [],
      buffers: [{ byteLength: payload.length, ...(!embedded && { uri: "probes.bin" }) }],
      bufferViews: [{ buffer: 0, byteLength: payload.length }] };
    const src = join(dir, "source-" + encoding + ".glb"), out = join(dir, "tier-" + encoding, "scene.glb");
    const chunk = Buffer.alloc(embedded ? 8 + payload.length : 0);
    if (embedded) { chunk.writeUInt32LE(payload.length); chunk.write("BIN\0", 4); payload.copy(chunk, 8); }
    else await writeFile(join(dir, "probes.bin"), payload);
    await writeFile(src, entryBytes(scene, chunk));
    await stageMobileCity(src, out, "low", { graphicsDelivery: { tiers: { low: { compressLightmaps: true } },
      profiles: { default: { low: {} } }, entities: {} }, });
    const { json } = readCityEntry(await readFile(out));
    const delivered = json.scenes[0].extras.superspec.lighting.probes;
    assert.deepEqual(delivered, record);
    const view = json.bufferViews[delivered.bufferView], compressed = view.extensions.EXT_meshopt_compression;
    assert.ok(compressed.byteLength < payload.length);
    assert.equal(view.byteLength, payload.length);
    assert.equal(compressed.byteStride, encoding === "sky-bounce-rgba16f" ? 16 : 12);
    // Use a GLB BIN chunk so the shared Three loader, exactly as shipped by the
    // game, reads the external companion bytes without an HTTP fixture.
    const buffer = json.buffers[compressed.buffer];
    assert.equal(compressed.buffer, 0);
    const packed = await readFile(join(dirname(out), buffer.uri));
    delete buffer.uri;
    const bin = Buffer.alloc(8 + packed.length);
    bin.writeUInt32LE(packed.length); bin.write("BIN\0", 4); packed.copy(bin, 8);
    const glb = Uint8Array.from(entryBytes(json, bin));
    const { parser } = await createRenderGltfLoader().parseAsync(glb.buffer, "");
    const first = await parser.getDependency("bufferView", delivered.bufferView);
    assert.deepEqual(Buffer.from(first), payload);
    assert.equal(await parser.getDependency("bufferView", delivered.bufferView), first);
  }
});

test("receiver bakes obey the tier texture ceiling and live numeric input keeps its authored pixels", async t => {
  const f = await fixture(t);
  const wall = f.json.materials[0];
  wall.normalTexture = { ...f.json.materials[1].normalTexture };
  wall.extras.worldSpecTexelDensity = .25;
  wall.extras.materialSpec = { live: [{ arguments: { field: { texture: wall.normalTexture.index } } }] };
  wall.pbrMetallicRoughness.baseColorTexture = { index: wall.emissiveTexture.index, texCoord: 1 };
  await writeFile(f.source, entryBytes(f.json, Buffer.alloc(0)));
  const original = f.json.images[f.json.textures[wall.normalTexture.index].source];
  const raw = await imageBytes(f.json, Buffer.alloc(0), dirname(f.source), original);
  for (const surface of ["authored", "baked-pbr"]) {
    const destination = join(f.root, surface, "scene.glb");
    const report = await stageMobileCity(f.source, destination, "low", { graphicsDelivery: {
      profiles: { default: { low: { surface } } }, tiers: { low: { textureMaxEdge: 32 } }, entities: {},
    } });
    const { json, tail } = readCityEntry(await readFile(destination));
    const material = json.materials.find(item => item.name === "wall");
    const image = async info => {
      const texture = json.textures[info.index];
      const index = texture.extensions?.EXT_texture_webp?.source ?? texture.source;
      return imageBytes(json, tail, dirname(destination), json.images[index]);
    };
    const color = material.pbrMetallicRoughness.baseColorTexture;
    assert.equal(color.texCoord, 1);
    const { width, height } = await sharp(await image(color)).metadata();
    assert.deepEqual([width, height], [32, 32]);
    assert.ok(material.pbrMetallicRoughness.metallicRoughnessTexture && material.normalTexture);
    if (surface === "authored") {
      assert.deepEqual(await image(material.normalTexture), raw);
      assert.deepEqual(report.textureReductions, { resizedImages: 3, resizedAtlasRegions: 0 });
    }
    else {
      assert.equal(material.extras.materialSpec, undefined);
      assert.equal((await sharp(await image(material.normalTexture)).metadata()).width, 32);
      assert.deepEqual(report.textureReductions, { resizedImages: 4, resizedAtlasRegions: 0 });
    }
  }
});

test("Low baked PBR keeps a crease lookup exact through declared GPU packing", async t => {
  const f = await fixture(t, { creaseCarrier: true });
  const source = f.json.materials[0], texture = f.json.textures[source.occlusionTexture.index];
  const expected = await imageBytes(f.json, Buffer.alloc(0), dirname(f.source), f.json.images[texture.source]);
  await writeFile(f.source, entryBytes(f.json, Buffer.alloc(0)));
  const destination = join(f.root, "crease-pbr", "scene.glb");
  await stageMobileCity(f.source, destination, "low", { cli: await materialsCli(), graphicsDelivery: {
    tiers: { low: { gpuTextures: true, textureMaxEdge: 16, } },
    profiles: { default: { low: { surface: "baked-pbr" } } }, entities: {},
  } });
  const { json, tail } = readCityEntry(await readFile(destination));
  const material = json.materials.find(m => m.name === source.name);
  const kept = json.images[json.textures[material.occlusionTexture.index].source];
  assert.equal(kept.mimeType, "image/png");
  assert.deepEqual(await imageBytes(json, tail, dirname(destination), kept), expected);
});

test("an explicit mobile texture edge takes precedence over the GPU encoding preset", async t => {
  const f = await fixture(t);
  const material = f.json.materials[0];
  material.normalTexture = { ...f.json.materials[1].normalTexture };
  await writeFile(f.source, entryBytes(f.json, Buffer.alloc(0)));
  const destination = join(f.root, "explicit-texture-edge", "scene.glb");
  const report = await stageMobileCity(f.source, destination, "low", { cli: await materialsCli(), graphicsDelivery: {
    tiers: { low: { atlas: false, gpuTextures: true, textureMaxEdge: 65 } },
    profiles: { default: { low: { surface: "baked-pbr" } } }, entities: {},
  } });
  const { json, tail } = readCityEntry(await readFile(destination));
  const actual = json.materials.find(item => item.name === material.name);
  assert.ok(actual.normalTexture, "the compact encoder must keep the authored map");
  const image = json.images[gpuTextureImage(json.textures[actual.normalTexture.index])];
  const encoded = await imageBytes(json, tail, dirname(destination), image);
  const original = f.json.images[f.json.textures[material.normalTexture.index].source];
  const input = await sharp(await imageBytes(f.json, Buffer.alloc(0), dirname(f.source), original)).metadata();
  const requested = Math.min(65, Math.max(input.width, input.height));
  const size = image.mimeType === "image/ktx2" ? [encoded.readUInt32LE(20), encoded.readUInt32LE(24)]
    : await sharp(encoded).metadata().then(meta => [meta.width, meta.height]);
  assert.equal(Math.max(...size), requested);
  assert.equal(report.textureReductions?.gpuResizedImages, 0);
  assert.equal(report.textureReductions?.gpuDroppedMapBindings, 0);
});

test("a complete mobile map packs only the profiled component levels and budgets deferred and gameplay resources", async t => {
  const f = await fixture(t);
  const { json, source } = f;
  const tier = "low";
  json.nodes = ["ultra", "street", "distant"].map(name => ({ name, mesh: 0, extras: { objectId: "bay" } }));
  json.nodes[0].extensions = { MSFT_lod: { ids: [1, 2] } };
  json.nodes[0].extras.worldSpecLod = { version: 1, distances: [0, 8, 28] };
  json.extensionsUsed.push("MSFT_lod");
  const lighting = Buffer.from([23, 97, 160, 255]);
  const probes = Buffer.alloc(96 * 8, 19);
  const lightingBuffer = Buffer.concat([lighting, probes]);
  await writeFile(join(dirname(source), "page.bin"), lightingBuffer);
  const buffer = json.buffers.push({ uri: "page.bin", byteLength: lightingBuffer.length }) - 1;
  const sky = json.bufferViews.push({ buffer, byteLength: lighting.length }) - 1;
  const probeView = json.bufferViews.push({ buffer, byteOffset: lighting.length, byteLength: probes.length }) - 1;
  json.scenes[0].extras.superspec = { lighting: { version: 1,
    probes: { version: 1, encoding: "sky-bounce-rgba16f", bufferView: probeView, dimensions: [2, 2, 2], origin: [-3, 1, 2], spacing: 2 }, lightmapPages:
    [7, 8].map(id => ({ id, version: 1, width: 2, height: 2, sky })) } };
  json.meshes[0].primitives[0].extras = { superspecLightmapPage: 7 };
  await writeFile(source, entryBytes(json, Buffer.alloc(0)));
  const destination = join(f.root, "phone", "scene.glb");
  const cli = await materialsCli();
  const report = await stageMobileCity(source, destination, tier, {
    graphicsDelivery: { tiers: { low: { compactGeometry: true, compressLightmaps: true } }, entities: {},
      profiles: { default: { low: { geometryLevels: [1, 2] } } } },
    atlas: true, gpuTextures: { cli, workers: 1, cacheDirectory: f.options.cacheDirectory },
  });
  const result = readCityEntry(await readFile(destination)).json;
  const near = result.nodes[result.scenes[0].nodes[0]];
  assert.ok(report.atlas && result.extensionsUsed.includes("KHR_texture_basisu"));
  assert.deepEqual(near.extras.worldSpecLod.distances, [0, 28]);
  assert.deepEqual([near.name, result.nodes[near.extensions.MSFT_lod.ids[0]].name], ["street", "distant"]);
  assert.equal(result.nodes.length, 2);
  const pages = result.scenes[0].extras.superspec.lighting.lightmapPages;
  assert.deepEqual(pages.map(page => page.id), [7]);
  const view = result.bufferViews[pages[0].sky], start = view.byteOffset ?? 0;
  const deliveredPlane = await readFile(join(dirname(destination), result.buffers[view.buffer].uri));
  assert.deepEqual(gunzipSync(deliveredPlane.subarray(start, start + view.byteLength)), lighting);
  const probeRecord = result.scenes[0].extras.superspec.lighting.probes;
  const packedProbe = result.bufferViews[probeRecord.bufferView].extensions.EXT_meshopt_compression;
  const companion = await readFile(join(dirname(destination), result.buffers[packedProbe.buffer].uri));
  const { MeshoptDecoder } = await import("meshoptimizer");
  await MeshoptDecoder.ready;
  const restored = Buffer.alloc(probes.length);
  MeshoptDecoder.decodeGltfBuffer(restored, packedProbe.count, packedProbe.byteStride,
    companion.subarray(packedProbe.byteOffset, packedProbe.byteOffset + packedProbe.byteLength), packedProbe.mode);
  assert.deepEqual(restored, probes);
  const baked = dirname(source);
  const collision = entryBytes({ asset: { version: "2.0" } }, Buffer.alloc(0));
  await writeFile(join(baked, "collision.glb"), collision);
  await writeFile(join(baked, "game.json"), JSON.stringify({ version: 1, id: "city", collision: "collision.glb", visual: "city.glb", markers: [] }));
  const validation = { navigationStatus: "Sampled", navigation: { vertices: [[1, 2, 3]] } };
  await writeFile(join(baked, "manifest.json"), JSON.stringify({ validation }));
  await assert.rejects(stageGameBundle(baked, destination, report.deliveryBytes), /Complete map needs/);
  await assert.rejects(readFile(join(dirname(destination), "game.json")), { code: "ENOENT" });
  const navigation = join(f.root, "brush-layout.json"), navBytes = Buffer.from(JSON.stringify({ nodes: [1, 2], edges: [[1, 2]] }));
  await writeFile(navigation, navBytes);
  const complete = await stageGameBundle(baked, destination, 32_000_000, { navigation });
  const game = JSON.parse(await readFile(join(dirname(destination), complete.entry)));
  assert.equal(game.visual, "scene.glb");
  const validationBytes = await readFile(join(dirname(destination), game.validation));
  assert.deepEqual(JSON.parse(validationBytes), validation);
  assert.deepEqual(await readFile(join(dirname(destination), game.navigation)), navBytes);
  const gameBytes = (await readFile(join(dirname(destination), "game.json"))).length;
  assert.equal(complete.bytes, report.deliveryBytes + collision.length + validationBytes.length + navBytes.length + gameBytes);
  assert.deepEqual(await stageGameBundle(baked, destination, complete.bytes, { navigation }), { ...complete, maxBytes: complete.bytes });
});

test("a viewer without a renderer refuses a required KTX2 city and still loads other packs", async () => {
  const scene = extensions => ({ asset: { version: "2.0" }, scenes: [{ nodes: [0] }], nodes: [{ name: "structure" }], ...extensions });
  assert.equal(requiresKtx2Transcoder(scene({})), false);
  assert.equal(requiresKtx2Transcoder(scene({ extensionsUsed: ["KHR_texture_basisu"] })), false, "optional KTX2 keeps its PNG fallback");
  const required = scene({ extensionsUsed: ["KHR_texture_basisu"], extensionsRequired: ["KHR_texture_basisu"] });
  assert.equal(requiresKtx2Transcoder(required), true);
  await assert.rejects(createRenderGltfLoader().parseAsync(JSON.stringify(required), ""), /KTX2.*renderer/);
  const plain = await createRenderGltfLoader().parseAsync(JSON.stringify(scene({ extensionsUsed: ["KHR_texture_basisu"] })), "");
  assert.ok(plain.scene.getObjectByName("structure"));
  assert.throws(() => createRenderGltfLoader(undefined, { transcoderPath: "basis/" }), /renderer is required/);
});

test("republishing removes only the files an earlier publication of that entry recorded", async t => {
  const root = await mkdtemp(join(tmpdir(), "city-files-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "city-data"));
  for (const name of ["old.bin", "kept.bin", "shared.bin", "stranger.bin"]) await writeFile(join(root, "city-data", name), name);
  const entry = join(root, "city.glb"), pack = (...names) => ({ buffers: names.map(name => ({ uri: "city-data/" + name })) });
  assert.deepEqual(await settlePublishedFiles(entry, pack("old.bin", "kept.bin", "shared.bin")), []);
  assert.deepEqual(await settlePublishedFiles(join(root, "other.glb"), pack("shared.bin")), []);
  assert.deepEqual(await settlePublishedFiles(entry, pack("kept.bin")), ["city-data/old.bin"]);
  // A file another entry records, and one nobody recorded, stay.
  assert.deepEqual((await readdir(join(root, "city-data"))).sort(), ["kept.bin", "shared.bin", "stranger.bin"]);
  assert.deepEqual(JSON.parse(await readFile(entry + ".files.json", "utf8")), { version: 1, entry: "city.glb", files: ["city-data/kept.bin"] });
  assert.deepEqual(await settlePublishedFiles(entry, pack("kept.bin")), []);
});
