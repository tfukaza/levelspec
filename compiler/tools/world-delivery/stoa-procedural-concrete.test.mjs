import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { entryBytes, readCityEntry } from "./city-data-textures.mjs";
import { stageStoaConcrete } from "./stoa-procedural-concrete.mjs";

test("the Stoa concrete pilot removes only unshared maps and keeps receiver and lightmap bindings", async t => {
  const dir = await mkdtemp("generated/stoa-concrete-test-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "original.glb"), recipe = join(dir, "concrete.glb"), destination = join(dir, "pilot");
  const lighting = { superspec: { lighting: { version: 1, lightmapPages: [{ version: 1, uri: "lightmap.png" }] } } };
  const geometry = { attributes: { POSITION: 0, TEXCOORD_1: 0 }, extras: { superspecLightmapPage: 0 } };
  const concrete = {
    pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 2 } },
    normalTexture: { index: 3 },
    extras: { materialSpec: { version: 2, live: [
      { id: "edgeGlint", arguments: { screenWidth: { value: 1 }, directDiffuse: { value: 0.2 } } },
      { id: "surfaceDetail", arguments: {} },
      { id: "pigmentLod", arguments: { color: { components: [{ value: 0.2 }, { value: 0.3 }, { value: 0.4 }] }, edgeDistance: { texture: 4 } } },
    ] } },
  };
  const json = {
    asset: { version: "2.0" }, extras: {}, scene: 0,
    scenes: [{ nodes: [0], extras: { ...lighting, worldSpecTextureLod: { version: 1, exclusive: true, pairs: [{ near: 0, far: 1 }, { near: 2, base: 5 }] } } }],
    nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ ...geometry, material: 0 }, { ...geometry, material: 1 }, { ...geometry, material: 2 }] }],
    materials: [concrete, { pbrMetallicRoughness: { baseColorTexture: { index: 2 } } }, { normalTexture: { index: 6 } }],
    accessors: [{ bufferView: 0 }], buffers: [{ byteLength: 24 }],
    bufferViews: Array.from({ length: 6 }, (_, i) => ({ buffer: 0, byteOffset: i * 4, byteLength: 4 })),
    images: [{ bufferView: 1 }, { uri: "far.png" }, { bufferView: 2 }, { bufferView: 3 }, { bufferView: 0 }, { uri: "base.png" }, { bufferView: 3 }],
    textures: Array.from({ length: 7 }, (_, i) => ({ source: i })),
  };
  const tail = Buffer.alloc(32);
  tail.writeUInt32LE(24);
  tail.writeUInt32LE(0x004e4942, 4);
  [1, 2, 3, 4, 5, 6].forEach((value, i) => tail.writeUInt32LE(value, 8 + i * 4));
  const program = { version: 1, procedural: true, values: { tint: [0.5, 0.5, 0.5], roughness: 0.74 },
    shader: { inputs: [], relief: { inputs: [] } } };
  await Promise.all([
    writeFile(source, entryBytes(json, tail)),
    writeFile(recipe, entryBytes({ materials: [{ extras: { materialSpec: { wgsl: program } } }] }, Buffer.alloc(0))),
    ...["far.png", "base.png", "lightmap.png"].map(name => writeFile(join(dir, name), name)),
  ]);
  const receipt = await stageStoaConcrete(source, recipe, destination);
  const output = readCityEntry(await readFile(join(destination, "scene.glb")));
  const result = output.json;
  assert.equal(receipt.materials, 1);
  assert.equal(receipt.removedTextures, 4);
  assert.equal(receipt.removedImages, 4);
  assert.equal(receipt.removedViews, 1);
  assert.equal(result.materials[0].extras.materialSpec.surfaceMaps, "procedural");
  assert.deepEqual(result.materials[0].pbrMetallicRoughness.baseColorFactor, [0.2, 0.3, 0.4, 1]);
  assert.equal(result.extras.superspec.sharedMaterialPrograms["cast-concrete-v1"].mapping, "metric");
  assert.deepEqual(result.meshes, json.meshes);
  assert.deepEqual(result.accessors, json.accessors);
  assert.deepEqual(result.scenes[0].extras.superspec, lighting.superspec);
  assert.equal(result.scenes[0].extras.worldSpecTextureLod.pairs[0].near, result.materials[1].pbrMetallicRoughness.baseColorTexture.index);
  assert.equal(output.tail.readUInt32LE(8), 1);
  const image = result.images[result.textures[result.materials[2].normalTexture.index].source];
  assert.equal(output.tail.readUInt32LE(8 + result.bufferViews[image.bufferView].byteOffset), 4);
  assert.equal(await readFile(join(destination, "lightmap.png"), "utf8"), "lightmap.png");
  await assert.rejects(readFile(join(destination, "far.png")), { code: "ENOENT" });

  const hybridRecipe = join(dir, "hybrid.glb"), hybridPath = join(dir, "hybrid");
  const diffuse = tail.subarray(8, 12);
  await writeFile(hybridRecipe, entryBytes({
    materials: [{ extras: { materialSpec: {
      wgsl: { ...program, procedural: undefined, images: { original: "concrete" } },
      wgslImageViews: { concrete: 0 },
    } } }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: diffuse.length }],
  }, tail));
  const hybridReceipt = await stageStoaConcrete(source, hybridRecipe, hybridPath);
  const hybrid = readCityEntry(await readFile(join(hybridPath, "scene.glb"))).json;
  const imageId = hybrid.extras.superspec.sharedMaterialImageViews["cast-concrete-v1"].concrete;
  const diffuseView = hybrid.bufferViews[imageId];
  assert.equal(hybridReceipt.diffuseBytes, diffuse.length);
  assert.equal(hybrid.images.length, result.images.length);
  assert.deepEqual(await readFile(join(hybridPath, hybrid.buffers[diffuseView.buffer].uri)), diffuse);
});
