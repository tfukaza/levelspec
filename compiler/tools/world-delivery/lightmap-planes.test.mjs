import assert from "node:assert/strict";
import { link, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { compressLightmapPlanes, lightmapConvergenceWarning } from "./lightmap-planes.mjs";

function glb(json, binary = Buffer.alloc(0)) {
  let text = Buffer.from(JSON.stringify(json));
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - text.length % 4, 0x20)]);
  const header = Buffer.alloc(20), chunk = Buffer.alloc(binary.length ? 8 : 0);
  if (binary.length) { chunk.writeUInt32LE(binary.length, 0); chunk.writeUInt32LE(0x004e4942, 4); }
  header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + text.length + chunk.length + binary.length, 8);
  header.writeUInt32LE(text.length, 12); header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, text, chunk, binary]);
}
const document = bytes => JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8"));

test("a tier's raw lightmap planes are compressed losslessly and its other bytes are kept", async t => {
  const cache = await mkdtemp(join(tmpdir(), "lightmap-planes-cache-")), tier = await mkdtemp(join(tmpdir(), "lightmap-planes-tier-"));
  t.after(() => Promise.all([cache, tier].map(directory => rm(directory, { recursive: true, force: true }))));
  const geometry = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  // Page 0 has block-compressed luminance; page 1 has raw luminance. Sizes are for 8 x 8 texels.
  const planes = [[21, 32, 64, 64], [128, 32, 64, 64]].map((lengths, page) => lengths.map((length, plane) =>
    Buffer.from(Array.from({ length }, (_, i) => plane === 0 && page === 0 ? (i * 37 + 11) & 255 : (i >> 3) + plane))));
  const views = [{ buffer: 0, byteOffset: 0, byteLength: geometry.length }], buffers = [{ byteLength: geometry.length }], pages = [];
  for (const [id, page] of planes.entries()) {
    let offset = 0;
    const [transport, chroma, sky, shadow] = page.map(plane => {
      views.push({ buffer: buffers.length, byteOffset: offset, byteLength: plane.length });
      offset += plane.length;
      return views.length - 1;
    });
    buffers.push({ uri: `lightmap-${String(id).repeat(64)}.bin`, byteLength: offset });
    await writeFile(join(cache, buffers.at(-1).uri), Buffer.concat(page));
    pages.push({ id, version: 1, width: 8, height: 8, transport, chroma, sky, shadow,
      transportFormat: id ? "split-luma-chroma" : "uastc-hdr-luma-chroma" });
  }
  await writeFile(join(cache, "scene.glb"), glb({ asset: { version: "2.0" }, scene: 0, buffers, bufferViews: views,
    scenes: [{ extras: { superspec: { lighting: { version: 1, lightmapPages: pages } } } }] }, geometry));
  // The publisher stages a tier as hard links into the bake output.
  for (const name of await readdir(cache)) await link(join(cache, name), join(tier, name));
  const before = Object.fromEntries(await Promise.all((await readdir(cache)).map(async name => [name, await readFile(join(cache, name))])));

  const result = await compressLightmapPlanes(tier);
  assert.equal(result.pages, 2);
  const staged = await readFile(join(tier, "scene.glb")), json = document(staged);
  const tierFiles = await readdir(tier);
  assert.equal(tierFiles.length, 3, "The raw page buffers are replaced.");
  let after = staged.length;
  for (const [id, page] of json.scenes[0].extras.superspec.lighting.lightmapPages.entries()) {
    assert.equal(page.encoding, "gzip");
    const buffer = json.buffers[json.bufferViews[page.transport].buffer];
    const bytes = await readFile(join(tier, buffer.uri));
    assert.equal(bytes.length, buffer.byteLength);
    after += bytes.length;
    const read = view => bytes.subarray(json.bufferViews[view].byteOffset, json.bufferViews[view].byteOffset + json.bufferViews[view].byteLength);
    for (const [plane, key] of ["transport", "chroma", "sky", "shadow"].entries()) {
      const restored = plane === 0 && id === 0 ? read(page[key]) : gunzipSync(read(page[key]));
      assert.deepEqual(restored, planes[id][plane], `Page ${id} ${key} changed.`);
    }
  }
  const total = Object.values(before).reduce((sum, bytes) => sum + bytes.length, 0);
  assert.equal(total - after, result.savedBytes);
  assert.ok(result.savedBytes > 0);
  // The embedded geometry chunk and the bake output behind the links are untouched.
  assert.deepEqual(staged.subarray(staged.length - geometry.length), geometry);
  for (const [name, bytes] of Object.entries(before)) assert.deepEqual(await readFile(join(cache, name)), bytes);
  assert.deepEqual(await compressLightmapPlanes(tier), { pages: 0, savedBytes: 0 });
});

test("only a bake that stopped at its sample cap is reported as a preview", () => {
  const settings = { maxSamples: 128, targetError: 0.045 };
  assert.equal(lightmapConvergenceWarning({ settings, lightmapPages: [{ status: "complete", validTexels: 100, cappedTexels: 0 }] }), undefined);
  assert.equal(lightmapConvergenceWarning({ settings }), undefined);
  const warning = lightmapConvergenceWarning({ settings, lightmapPages: [
    { status: "preview", validTexels: 100, cappedTexels: 50 }, { status: "complete", validTexels: 100, cappedTexels: 0 }] });
  assert.match(warning, /25% of lit texels/);
  assert.match(warning, /128/);
});
