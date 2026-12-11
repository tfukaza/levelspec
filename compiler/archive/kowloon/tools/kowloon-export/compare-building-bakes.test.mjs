import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Document, NodeIO, TextureInfo } from "@gltf-transform/core";
import sharp from "sharp";
import { compareBuildingBakes } from "./compare-building-bakes.mjs";

test("building bake receipts distinguish raster changes from geometry, binding and missing pages", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superspec-bake-comparison-"));
  const io = new NodeIO();
  async function bake(name, { green = 30, position = 1, wrapS = TextureInfo.WrapMode.REPEAT, normal = true } = {}) {
    const document = new Document();
    const buffer = document.createBuffer();
    const image = await sharp(Uint8Array.from([10, 20, 30, 255, 20, green, 50, 255]), {
      raw: { width: 2, height: 1, channels: 4 },
    }).png().toBuffer();
    const texture = document.createTexture().setImage(image).setMimeType("image/png");
    const material = document.createMaterial().setBaseColorTexture(texture);
    material.getBaseColorTextureInfo().setWrapS(wrapS);
    if (normal) material.setNormalTexture(texture);
    const positions = document.createAccessor().setBuffer(buffer).setType("VEC3")
      .setArray(new Float32Array([0, 0, 0, position, 0, 0, 0, 1, 0]));
    const primitive = document.createPrimitive().setMaterial(material).setAttribute("POSITION", positions);
    document.createScene().addChild(document.createNode().setMesh(document.createMesh().addPrimitive(primitive)));
    const path = join(directory, name + ".glb");
    await io.write(path, document);
    return path;
  }
  try {
    const reference = await bake("reference");
    const same = await compareBuildingBakes(reference, reference);
    assert.equal(same.structureMatches, true);
    assert.equal(same.pixelsMatch, true);
    assert.ok(same.pages.every(page => page.encodedEqual));

    const badBounds = await readFile(reference);
    const max = badBounds.indexOf('"max":[1,1,0]');
    assert.ok(max > 0);
    badBounds.write('"max":[2,1,0]', max);
    const boundsPath = join(directory, "bounds.glb");
    await writeFile(boundsPath, badBounds);
    const bounds = await compareBuildingBakes(reference, boundsPath);
    assert.deepEqual(bounds.accessorChanges, [0]);
    assert.equal(bounds.structureMatches, false);

    const color = await compareBuildingBakes(reference, await bake("color", { green: 60 }));
    assert.equal(color.structureMatches, true);
    assert.equal(color.pixelsMatch, false);
    assert.deepEqual(color.pages.map(page => page.role), ["baseColor", "normal"]);
    for (const page of color.pages) {
      assert.deepEqual(page.materials, [0]);
      assert.equal(page.changedPixels, 1);
      assert.equal(page.maxByteDelta, 30);
      assert.equal(page.meanByteDelta, 30 / 8);
      assert.deepEqual(page.channelMaxima, { red: 0, green: 30, blue: 0, alpha: 0 });
      assert.deepEqual(page.worst, { x: 1, y: 0, channel: "green", reference: 30, candidate: 60 });
    }

    const structure = await compareBuildingBakes(reference, await bake("structure", {
      position: 2, wrapS: TextureInfo.WrapMode.CLAMP_TO_EDGE, normal: false,
    }));
    assert.equal(structure.structureMatches, false);
    assert.deepEqual(structure.accessorChanges, [0]);
    assert.deepEqual(structure.bindingChanges, ["materials", "samplers"]);
    assert.deepEqual(structure.pages.find(page => page.role === "normal"), { role: "normal", materials: [0], missing: "candidate" });
  } finally {
    await rm(directory, { recursive: true });
  }
});
