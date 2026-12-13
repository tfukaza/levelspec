import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { Mesh, writeGlb } from "../studio/test-scene/geometry.mjs";

const invoke = promisify(execFile);
const root = resolve("generated/surface-detail-test");
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, "run-"));
const ui = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
const board = new Mesh("Finish panel", [.45, .45, .45]);
board.quad([-4, 0, 0], [4, 0, 0], [4, 0, 6], [-4, 0, 6], [0, -1, 0]);
const plain = writeGlb([board], "Surface detail fixture");
const end = 20 + plain.readUInt32LE(12);
const gltf = JSON.parse(plain.subarray(20, end));
gltf.materials[0].extras = { materialSpec: { version: 2, live: [{ id: "surfaceDetail", version: 2, stage: "surface-detail",
  arguments: { cellSize: { value: .012 }, relief: { value: .15 }, pigment: { value: .25 } } }] } };
const bytes = Buffer.from(JSON.stringify(gltf));
const json = Buffer.alloc(Math.ceil(bytes.length / 4) * 4, 0x20);
bytes.copy(json);
const header = Buffer.from(plain.subarray(0, 20));
header.writeUInt32LE(json.length, 12);
header.writeUInt32LE(20 + json.length + plain.length - end, 8);
const views = [["near", .45], ["transition", 1.85], ["far", 6]].map(([id, distance]) => ({
  id, position: [0, -distance, 2], target: [0, 0, 2], fov: 45, frameAspect: 1.5,
}));
const viewFile = join(output, "views.json");
await Promise.all([
  writeFile(join(output, "plain.glb"), plain),
  writeFile(join(output, "detail.glb"), Buffer.concat([header, json, plain.subarray(end)])),
  writeFile(viewFile, JSON.stringify(views)),
]);

async function capture(backend, camera, quality, material) {
  const image = join(output, [backend, camera, quality, material].join("-") + ".png");
  const { stdout } = await invoke(process.execPath, ["tools/capture-still.mjs", join(output, `${material}.glb`), viewFile,
    camera, image, "--renderer", backend, "--graphics", quality, "--width", "540", "--supersample", "1",
    "--ui", ui, "--ao", "off", "--aa", "none", "--timeout", "45000"], { windowsHide: true, timeout: 60000 });
  assert.equal(JSON.parse(stdout).renderer, backend);
  return PNG.sync.read(await readFile(image));
}

function difference({ width, height, data }, control) {
  let total = 0, count = 0;
  for (let y = height / 4; y < height * 3 / 4; y++) {
    for (let x = width / 4; x < width * 3 / 4; x++) {
      const at = (y * width + x) * 4;
      total += Math.abs(data[at] - control.data[at]);
      count++;
    }
  }
  return total / count;
}

const report = {};
for (const backend of (process.env.RENDER_SMOKE_RENDERER ?? "both") === "both" ? ["webgl", "webgpu"] : [process.env.RENDER_SMOKE_RENDERER]) {
  const measure = async (view, quality) => difference(await capture(backend, view, quality, "detail"), await capture(backend, view, quality, "plain"));
  const near = await measure("near", "high");
  const far = await measure("far", "high");
  const veryHigh = await measure("transition", "high");
  const low = await measure("transition", "low");
  report[backend] = { near, far, veryHigh, low };
  // WebGL draws plain PBR: detail is a live operation, so it must not appear there.
  if (backend === "webgl") {
    assert.ok(near < .25 && veryHigh < .25, `webgl draws the plain material without detail. ${JSON.stringify(report[backend])}`);
    continue;
  }
  assert.ok(near > 2 && far < .25, `${backend} must show detail nearby and fade it at a distance. ${JSON.stringify(report[backend])}`);
  assert.ok(veryHigh > low + 1, `${backend} must retain the same grain further away on High. ${JSON.stringify(report[backend])}`);
}
await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ output, ...report }));
