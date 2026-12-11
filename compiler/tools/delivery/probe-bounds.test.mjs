import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readGraphicsDelivery } from "./graphics-delivery.mjs";
import { cropProbeVolumes } from "./probe-bounds.mjs";
import { stageMobileCity } from "../world-delivery/city-mobile-delivery.mjs";
import { entryBytes, readCityEntry } from "../world-delivery/city-data-textures.mjs";
import { createRenderGltfLoader } from "../../adapters/three/src/gltfLoader.ts";
import { bakedLightingBufferViews } from "../../adapters/three/src/lighting/bakedResources.ts";

const bounds = { min: [-5.1, 12.6, 2.1], max: [1, 16, 4.4] };
const profile = probeBounds => readGraphicsDelivery(Buffer.from(JSON.stringify({
  version: 1, tiers: { low: { probeBounds } }, profiles: { default: {} }, entities: {},
})));
const scene = probes => ({ nodes: [], extras: { worldSpec: true, superspec: { lighting: { version: 1, probes } } } });

test("probeBounds requires two finite, ordered XYZ corners", () => {
  assert.deepEqual(profile(bounds).tiers.low.probeBounds, bounds);
  for (const bad of [null, {}, { min: [1, 2], max: [2, 3, 4] }, { ...bounds, max: [0, Infinity, 0] },
    { min: bounds.max, max: bounds.min }, { ...bounds, offset: 1 }])
    assert.throws(() => profile(bad), /tiers.low.probeBounds/);
});

test("equivalent crops share a view while other users of the original bytes remain intact", async () => {
  const p = { version: 1, encoding: "rgb16f", dimensions: [4, 1, 1], origin: [0, 0, 0], spacing: 1, bufferView: 0 };
  const volumes = [{ ...p }, { ...p }, { ...p, spacing: 0.5 }, { ...p, origin: [1, 0, 0] }];
  const views = [Buffer.alloc(144)];
  const doc = { scenes: volumes.map(scene), bufferViews: [{ byteLength: 144 }] };
  const crop = bounds => cropProbeVolumes(doc, bounds, i => views[i], bytes => views.push(bytes) - 1);
  await assert.rejects(crop({ min: [9, 0, 0], max: [10, 1, 1] }), /intersect/);
  await crop({ min: [-1, 0, 0], max: [2, 1, 1] });
  assert.deepEqual(volumes.map(p => p.bufferView), [1, 1, 0, 2]);
  assert.deepEqual(views.map(b => b.length), [144, 108, 72]);
});

test("a delivery crop keeps a local region's spacing and authored fade", async () => {
  const volume = { version: 1, encoding: "sky-bounce-rgba16f", dimensions: [6, 1, 1], origin: [0, 0, 0], spacing: 1, bufferView: 0 };
  const near = { min: [0, 0, 0], max: [5, 0, 0], blend: 0.5, interior: false, priority: 1, volume: { ...volume } };
  const far = { ...near, min: [20, 0, 0], max: [25, 0, 0], volume: { ...volume, origin: [20, 0, 0] } };
  const bytes = lattice(volume.encoding, [0, 0, 0], [5, 0, 0]);
  const views = [bytes];
  const local = scene(undefined);
  local.extras.superspec.lighting.probeRegions = [near, far];
  const doc = { scenes: [local], bufferViews: [{ byteLength: bytes.length }] };
  await cropProbeVolumes(doc, { min: [1.2, 0, 0], max: [2.9, 0, 0] }, index => views[index], blob => views.push(blob) - 1);
  assert.deepEqual(local.extras.superspec.lighting.probeRegions, [near]);
  assert.deepEqual(near.volume, { ...volume, origin: [1, 0, 0], dimensions: [3, 1, 1], bufferView: 1 });
  assert.deepEqual(views[1], lattice(volume.encoding, [1, 0, 0], [3, 0, 0]));
  assert.deepEqual(near.min, [0, 0, 0]);
  assert.deepEqual(near.max, [5, 0, 0]);
  assert.equal(near.blend, 0.5);
  assert.deepEqual(bakedLightingBufferViews(local.extras), [near.volume]);
});

// Physical vertices [-6..2], [12..16], [2..6] enclose the requested
// bounds. Encode distinctive coordinates per channel in native lobe order.
function lattice(encoding, min, max) {
  const channels = encoding === "sky-bounce-rgba16f" ? 8 : 3;
  const words = [];
  for (let l = 0; l < 6; l++)
    for (let z = min[2]; z <= max[2]; z++)
      for (let y = min[1]; y <= max[1]; y++)
        for (let x = min[0]; x <= max[0]; x++)
          for (let c = 0; c < channels; c++)
            words.push(c === 7 ? 0xbc00 : 1000 * l + 100 * z + 10 * y + x + c);
  const bytes = Buffer.alloc(words.length * 2);
  words.forEach((n, i) => bytes.writeUInt16LE(n, 2 * i));
  return bytes;
}

test("both published grids retain exact enclosing lattice samples through meshopt and Three", async t => {
  const dir = await mkdtemp(join(tmpdir(), "probe-bounds-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const encoding of ["rgb16f", "sky-bounce-rgba16f"]) {
    const probes = { version: 1, encoding, dimensions: [9, 5, 5], origin: [-10, 10, 0], spacing: 2, strength: .8, bufferView: 0 };
    const bytes = lattice(encoding, [0, 0, 0], [8, 4, 4]);
    const doc = { asset: { version: "2.0" }, scene: 0, scenes: [scene(probes)],
      nodes: [], meshes: [], accessors: [], materials: [], buffers: [{ byteLength: bytes.length, uri: "probes.bin" }],
      bufferViews: [{ buffer: 0, byteLength: bytes.length }] };
    const src = join(dir, "source.glb"), out = join(dir, encoding, "scene.glb");
    await writeFile(join(dir, "probes.bin"), bytes);
    await writeFile(src, entryBytes(doc, Buffer.alloc(0)));
    await stageMobileCity(src, out, "low", { graphicsDelivery: profile(bounds), });
    const { json } = readCityEntry(await readFile(out));
    assert.deepEqual(json.scenes[0].extras.superspec.lighting.probes,
      { ...probes, origin: [-6, 12, 2], dimensions: [5, 3, 3] });
    assert.equal(json.bufferViews.length, 1);
    assert.ok(json.bufferViews[0].extensions.EXT_meshopt_compression);
    const packed = await readFile(join(dirname(out), json.buffers[0].uri));
    delete json.buffers[0].uri;
    const chunk = Buffer.alloc(8 + packed.length);
    chunk.writeUInt32LE(packed.length);
    chunk.write("BIN\0", 4);
    packed.copy(chunk, 8);
    const { parser } = await createRenderGltfLoader().parseAsync(Uint8Array.from(entryBytes(json, chunk)).buffer, "");
    assert.deepEqual(Buffer.from(await parser.getDependency("bufferView", 0)), lattice(encoding, [2, 1, 1], [6, 3, 3]));
  }
});
