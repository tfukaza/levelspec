// On WebGPU the Studio draws each baked mesh either as its per-pixel WGSL program or as its GPU-baked maps on a plain
// standard material. The same material under the same light must receive the same light terms either way: shadowed and
// indirect regions read the sky's environment light as well as the sunlit ones read the sun. Every per-pixel program
// of the scene is compiled in one preparation, the baked looks one at a time, so this also checks that a preparation
// gives every material it compiles the frame's environment (EditableWebGpuScene.prepare).
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { preview } from "vite";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { buildProject } from "../studio/test-scene/build.mjs";

const { project } = buildProject(64, undefined, { batches: false, authoredUvs: true });
const entry = "look-parity.material.ts";
project.entry = entry;
// Screen-space occlusion samples depth, not the material, and is the same for both looks; leave it out of the comparison.
project.style = { version: 1, finish: { ambientOcclusion: false } };
project.modules = { [entry]: `import { defineMaterial, mul, uv, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.22, 0.15, 0.2), height: mul(uv.x, 0.01), roughness: 0.6 } });` };
project.materials = project.materials.map(material => ({ ...material, entry, parameters: {} }));
for (const asset of Object.keys(project.assets)) if (asset !== "test-scene.glb") delete project.assets[asset];

const server = process.env.STUDIO_URL ? undefined : await preview({ configFile: false, build: { outDir: resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor") },
  preview: { host: "127.0.0.1", port: 0 } });
const origin = process.env.STUDIO_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
let browser;
try {
  browser = await launchBrowser({ webgpu: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
  const status = page.locator("#status"), host = page.locator("#viewport");
  const ready = async (after = 0) => {
    await page.waitForFunction(after => {
      const state = document.getElementById("status").dataset.state;
      return state === "error" || state === "ready" && +document.getElementById("viewport").dataset.inputRevision > after;
    }, after, { timeout: 300000 });
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
  };
  await page.goto(`${origin}/geometry.html?${new URLSearchParams({ renderer: "webgpu", gpuprobe: "" })}`);
  await ready();
  const baseline = +(await host.getAttribute("data-input-revision") ?? 0);
  await page.locator("#open-project").setInputFiles({ name: "test-scene.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)) });
  await ready(baseline);
  assert.equal(await host.getAttribute("data-backend"), "webgpu", `the WebGPU editor draws the scene: ${await host.getAttribute("data-backend-error")}`);
  await page.waitForFunction(() => JSON.parse(document.getElementById("viewport").dataset.sceneBake ?? "null")?.state === "baked", {}, { timeout: 300000 });
  await waitForFrames(page);

  const frame = async () => (await host.locator("canvas[data-renderer=webgpu]").screenshot()).toString("base64");
  /** Shows every baked mesh's per-pixel program, or puts its baked look back. */
  const show = look => page.evaluate(look => {
    const scene = window.__scene, editable = scene.editableLook;
    window.__bakedLooks ??= new Map([...editable.perPixel.keys()].map(mesh => [mesh, editable.materials.get(mesh)]));
    for (const [mesh, perPixel] of editable.perPixel) editable.materials.set(mesh, look === "shader" ? perPixel : window.__bakedLooks.get(mesh));
    scene.invalidate();
    return [...editable.perPixel].filter(([mesh, perPixel]) => window.__bakedLooks.get(mesh) !== perPixel).length;
  }, look);
  assert.ok(await show("baked") > 0, "the scene shows baked looks distinct from the per-pixel programs");
  await waitForFrames(page);
  const baked = await frame();
  await show("shader");
  await waitForFrames(page);
  const shader = await frame();
  await show("baked");

  // Mean absolute difference per channel (0-255), and the share of pixels where the baked look is visibly lighter.
  const { mean, lighter } = await page.evaluate(async ([a, b]) => {
    const pixels = async data => {
      const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + data)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    };
    const [first, second] = [await pixels(a), await pixels(b)];
    let sum = 0, lighter = 0;
    for (let index = 0; index < first.length; index += 4) {
      const difference = (first[index] + first[index + 1] + first[index + 2] - second[index] - second[index + 1] - second[index + 2]) / 3;
      sum += Math.abs(difference);
      if (difference > 4) lighter++;
    }
    return { mean: sum / (first.length / 4), lighter: lighter / (first.length / 4) };
  }, [baked, shader]);
  // Without the environment the per-pixel programs' shadowed regions were about 40/255 darker (mean 8.4 over the frame).
  assert.ok(mean < 1, `the per-pixel and baked looks light the material alike: mean difference ${mean.toFixed(3)}`);
  assert.ok(lighter < 0.005, `no region of the baked look receives light the per-pixel program misses: ${(lighter * 100).toFixed(2)}%`);
  assert.deepEqual(errors, []);
  console.log(`WebGPU look parity ${JSON.stringify({ mean: +mean.toFixed(4), lighter: +lighter.toFixed(5) })}`);
} finally {
  await browser?.close();
  if (server) await new Promise((done, reject) => server.httpServer.close(error => error ? reject(error) : done()));
}
