import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { nativeExecutable } from "../tools/native-executable.mjs";

const cli = nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
const output = resolve("generated/tokyo-stair");
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(output, "bundle-"));
const run = promisify(execFile);

function inventory(bytes) {
  assert.equal(bytes.toString("ascii", 0, 4), "glTF");
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString("utf8", 20, jsonEnd));
  const binary = bytes.subarray(jsonEnd + 8);
  const resources = indexes => {
    const unique = new Map();
    let stored = 0;
    for (const index of new Set(indexes)) {
      const { byteOffset = 0, byteLength } = gltf.bufferViews[index];
      const hash = createHash("sha256").update(binary.subarray(byteOffset, byteOffset + byteLength)).digest("hex");
      unique.set(hash, byteLength);
      stored += byteLength;
    }
    return { stored, unique: [...unique.values()].reduce((total, length) => total + length, 0), hashes: [...unique.keys()].sort() };
  };
  const primitives = gltf.meshes.flatMap(mesh => mesh.primitives);
  const geometry = resources(primitives.flatMap(primitive => [primitive.indices, ...Object.values(primitive.attributes)])
    .filter(index => index !== undefined).map(index => gltf.accessors[index].bufferView));
  const images = resources(gltf.images.map(image => image.bufferView));
  const owners = new Set(gltf.nodes.map(node => node.extras?.objectId).filter(id => id?.startsWith("entry-")));
  return { bytes: bytes.length, geometry, images, nodes: gltf.nodes.length, owners: owners.size };
}

const reports = [];
for (const count of [1, 10, 50]) {
  const stairs = Array.from({ length: count }, (_, index) =>
    `<stairs id="entry-${index}" path="axis" width="1.8" count="3"
      src="@standard/tokyo-office/stair.geometry.json" position="${index * 3} 0 0" rotation="0 0 ${(index % 4) * 90}"
      parameters='{"treadFinish":"tile","nosing":"metal"}'/>`);
  const path = join(directory, `stair-${count}.aml`);
  await writeFile(path, `<architecture version="1" id="stair-bundle" validation="premap">
    <path id="axis" points="0 0 0; 0 0.9 0.45"/>${stairs.join("\n")}</architecture>`);
  const { stdout } = await run(cli, ["glb", path, "--no-uv", "--textures", "png"], {
    encoding: "buffer", maxBuffer: 128 * 1024 ** 2, timeout: 180_000, windowsHide: true,
  });
  const report = inventory(stdout);
  assert.equal(report.owners, count, "each stair retains its own source identity");
  assert.ok(report.geometry.unique > 0 && report.images.unique > 0, "the scene includes finished stair geometry");
  if (reports.length) {
    assert.deepEqual(report.geometry, reports[0].geometry, "rigid placements share the stored vertex and index streams");
    assert.deepEqual(report.images, reports[0].images, "rigid placements share the stored material images");
  }
  reports.push(report);
}
await writeFile(join(directory, "report.json"), JSON.stringify(reports, null, 2));
console.table(reports.map(({ owners, bytes, geometry, images, nodes }) => ({
  stairs: owners, bytes, geometry: geometry.stored, materialImages: images.stored, placementAndMetadata: bytes - geometry.stored - images.stored, nodes,
})));
