import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";

/** Reopen one composed pipe with changed values and the same checked stack. */
export async function checkOrderedLayerEdit({ page, origin, query, project, ready, revision }) {
  const item = "items/washroom-pipe.geometry.json";
  const entry = "studio-pipe-finish.material.ts";
  const layer = "studio-pipe-coat.material.ts";
  const appended = "studio-pipe-dust.material.ts";
  const shell = JSON.parse(await readFile(new URL("../../../crates/asset-kernels/src/geometry_recipes/definition/fixtures/washroom-pipe.geometry.json", import.meta.url)));
  shell.layers = { steel: [{ entry: appended, parameters: { amount: 0.18 }, seed: 7 }] };
  const candidate = {
    ...project, entry, assets: {}, batches: [],
    modules: {
      [item]: JSON.stringify(shell),
      [entry]: `import { defineMaterial, mul, param, sampleColor, uv, vec3 } from "@superspec/material/v1";
const gain = param.scalar({ default: 0.3, range: [0, 1] });
export default defineMaterial({ base: {
  baseColor: mul(vec3(gain, 0.45, 0.35), sampleColor("superspec-material:rust.png", uv)), roughness: 0.5
} });`,
      [layer]: `import { defineLayer, param, vec3 } from "@superspec/material/v1";
const amount = param.scalar({ default: 0.1, range: [0, 1] });
export default defineLayer({ coverage: amount, baseColor: vec3(0.16, 0.48, 0.83) });`,
      [appended]: `import { defineLayer, param, vec3 } from "@superspec/material/v1";
const amount = param.scalar({ default: 0.05, range: [0, 1] });
export default defineLayer({ coverage: amount, baseColor: vec3(0.4, 0.35, 0.25) });`,
    },
    models: [{ id: "pipe", kind: "geometry", entry: item, slots: { steel: "coat" } }],
    materials: [{ id: "coat", entry, parameters: {}, seed: 7, meshes: [],
      layers: [{ entry: layer, parameters: { amount: 0.1 }, seed: 7 }] }],
  };
  const open = async (gain, amount) => {
    const spec = candidate.materials[0];
    const values = { ...candidate, materials: [{ ...spec, parameters: { gain },
      layers: [{ ...spec.layers[0], parameters: { amount } }],
    }] };
    await page.locator("#open-project").setInputFiles({ name: "rustwater-ordered-layers.json",
      mimeType: "application/json", buffer: Buffer.from(JSON.stringify(values)) });
  };
  await page.addInitScript(() => {
    window.layeredEditUploads = 0;
    if (!globalThis.GPUQueue) return;
    const copy = GPUQueue.prototype.copyExternalImageToTexture;
    GPUQueue.prototype.copyExternalImageToTexture = function (...args) {
      window.layeredEditUploads++;
      return copy.apply(this, args);
    };
  });
  await page.goto(`${origin}/geometry.html?${query}`);
  await ready();
  const first = await revision();
  const canvas = page.locator("#viewport canvas[data-renderer=webgpu]");
  await open(0.3, 0.1);
  await ready(first);
  assert.match(await page.locator("#status").textContent(), /weathering layers composed per pixel/);
  const accepted = await revision();
  const baseline = await page.evaluate(() => {
    const view = window.__scene;
    view.setContinuous(false);
    view.measureFrame();
    window.layeredEditLook = view.editableLook;
    return { pipelines: window.__webGpuPipelines, uploads: window.layeredEditUploads, opening: document.querySelector("#viewport").dataset.sceneOpen,
      bindings: [...view.editableLook.bindings.keys()] };
  });
  assert.deepEqual(baseline.bindings, ["coat.pipe.steel"], "The edited assignment must inherit the actual ItemSpec weathering layer.");
  assert.equal(JSON.parse(baseline.opening).revision, accepted);
  const beforePng = await canvas.screenshot();
  const before = PNG.sync.read(beforePng).data;

  await open(0.3, 0.85);
  await ready(accepted);
  const acceptedEdit = await revision();
  const editedPng = await canvas.screenshot();
  const changed = PNG.sync.read(editedPng).data;
  let pixels = 0;
  for (let i = 0; i < changed.length; i += 4) {
    if ([0, 1, 2].some(channel => Math.abs(changed[i + channel] - before[i + channel]) > 4)) pixels++;
  }
  assert.ok(pixels > 300, `Changing the inherited pipe coat changed only ${pixels} pixels.`);
  const state = () => page.evaluate(() => ({
    sameLook: window.__scene.editableLook === window.layeredEditLook,
    pipelines: window.__webGpuPipelines, uploads: window.layeredEditUploads, opening: document.querySelector("#viewport").dataset.sceneOpen,
  }));
  const unchanged = { sameLook: true, pipelines: baseline.pipelines, uploads: baseline.uploads, opening: baseline.opening };
  assert.ok(baseline.pipelines > 0 && baseline.uploads > 0, "The first look must submit real pipelines and load its image.");
  assert.deepEqual(await state(), unchanged, "Uniform edits must retain the objects, textures and shader pipelines on the displayed scene.");

  await open(0.95, "invalid");
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.equal(await revision(), acceptedEdit, "A rejected layer edit must keep the last accepted revision.");
  assert.match(await page.locator("#status").textContent(), /studio-pipe-coat\.material\.ts: WGSL parameter amount requires a scalar/);
  assert.deepEqual(await state(), unchanged);
  assert.deepEqual(PNG.sync.read(await canvas.screenshot()).data, changed,
    "A rejected layer edit must leave the accepted base and every layer untouched.");

  await open(0.3, 0.1);
  await ready(acceptedEdit);
  assert.deepEqual(await state(), unchanged);
  assert.deepEqual(PNG.sync.read(await canvas.screenshot()).data, before);
  const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
  return { pixels, pipelines: baseline.pipelines, uploads: baseline.uploads, before: sha256(beforePng), edited: sha256(editedPng) };
}
