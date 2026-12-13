import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build, preview } from "vite";
import { isShaderFailure, launchBrowser } from "../../tools/browser.mjs";
import { libraryPath } from "../../tools/libraries.mjs";
import { studioExecutable } from "../../tools/native-executable.mjs";

const root = resolve("generated/water-attachments");
await mkdir(root, { recursive: true });
const outDir = await mkdtemp(join(root, "run-"));
await build({ configFile: false, publicDir: false, logLevel: "error", resolve: { dedupe: ["three"] }, build: { outDir,
  lib: { entry: resolve("tests/browser/fixtures/water-attachments.ts"), formats: ["es"], fileName: () => "check.js" } } });
await writeFile(join(outDir, "index.html"), '<!doctype html><script type="module" src="./check.js"></script>');
// Start the host with a field and zero receivers. The first reflective asset arrives through loadAsset.
const rgb = Buffer.from(Array.from({ length: 32 }, () => [250, 5, 4]).flat()).toString("base64");
const reflections = { version: 1, width: 8, height: 4, probes: [
  { id: "host-fountain", min: [-2,-2,-2], max: [2,2,2], center: [0,0,0], fade: .25, rgb },
] };
await writeFile(join(outDir, "host.gltf"), JSON.stringify({ asset: { version: "2.0" }, scene: 0,
  scenes: [{ nodes: [], extras: { superspec: { lighting: { version: 1, reflections } } } }] }));
for (const [file, key] of [["water", "@standard/water/surface.geometry.json"], ["finish", "@standard/water/calm.material.ts"]]) {
  const glb = execFileSync(studioExecutable(), ["glb", libraryPath(key), "--profile", "preview", "--resolution", "64", "--textures", "png"],
    { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  const document = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
  assert.ok(document.materials.some(material => material.extras?.materialSpec?.live?.some(op => op.id === "waterOptics")), key);
  await writeFile(join(outDir, file + ".glb"), glb);
}
const server = await preview({ configFile: false, logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await launchBrowser({ webgpu: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", msg => { if (isShaderFailure(msg.text())) errors.push(msg.text()); });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
  await page.waitForFunction(() => window.inspectWaterAttachments);
  for (const backend of ["webgl", "webgpu"]) {
    const response = await page.evaluate(backend => window.inspectWaterAttachments(backend), backend);
    // WebGL draws plain PBR without material reflection probes; it still attaches, moves, restores and disposes.
    if (backend === "webgpu") {
      for (const key of ["inside", "material", "moved"]) assert.match(response[key], /host-fountain/, `${backend} ${key}`);
      assert.ok(response.mode !== "pbr");
    }
    assert.doesNotMatch(response.outside, /host-fountain/);
    assert.ok(response.restored, `${backend} restores the receiver's own material`);
    assert.equal(response.disposedAtlases, 0, "Disposing an attached prop destroyed a shared texture array.");
    assert.deepEqual(errors, []);
    console.log(backend, response);
  }
} finally {
  await browser?.close();
  await new Promise(done => server.httpServer.close(done));
}
