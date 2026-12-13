// The Studio's GPU-baked scene preview under the WebGPU editor: the bake draws on the hidden WebGL view and each
// mesh's maps are read over to WebGPU (browser/renderer/bake-bridge.webgpu.ts). Checks that the WebGPU view shows the
// maps with the program's live operation (its argument computed from a parameter), that an edit goes back to the
// per-pixel look and is baked again, that a rebuilt scene releases the looks of the one it replaces, that a program with
// no per-pixel WGSL look (one reading CPU-baked fields) is drawn from its maps while the rest of the scene stays on
// WebGPU, and that WebGL and WebGPU bake the same meshes.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { preview } from "vite";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { buildProject } from "../studio/test-scene/build.mjs";

const { project } = buildProject(64, undefined, { batches: false, authoredUvs: true });
// The courtyard tile's runoff is a CPU-baked field, which its WGSL look cannot bind without the receiver's atlas.
const hybrid = structuredClone(project);
const entry = "studio-bake.material.ts";
project.entry = entry;
project.style = { version: 1, finish: { ambientOcclusion: false } };
project.modules = { [entry]: `import { defineMaterial, mul, param, specularBands, uv, vec3 } from "@superspec/material/v1";
const gain = param.scalar({ label: "Red gain", default: 0.22, range: [0, 1] });
const bands = param.scalar({ label: "Band strength", default: 0.75, range: [0, 1] });
export default defineMaterial({ base: { baseColor: vec3(gain, 0.15, 0.2), height: mul(uv.x, 0.01), roughness: 0.6 },
  live: [specularBands({ amount: mul(bands, 0.8) })] });` };
project.materials = project.materials.map(material => ({ ...material, entry, parameters: {} }));
for (const asset of Object.keys(project.assets)) if (asset !== "test-scene.glb") delete project.assets[asset];
hybrid.modules = { ...hybrid.modules, [entry]: project.modules[entry] };
hybrid.materials = hybrid.materials.map(material => material.id === "tile" ? material : { ...material, entry, parameters: {} });

const server = process.env.STUDIO_URL ? undefined : await preview({ configFile: false, build: { outDir: resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor") },
  preview: { host: "127.0.0.1", port: 0 } });
const origin = process.env.STUDIO_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
let browser;
try {
  browser = await launchBrowser({ webgpu: true });
  const open = async (renderer, scene = project) => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
    const status = page.locator("#status"), host = page.locator("#viewport");
    const revision = async () => +(await host.getAttribute("data-input-revision") ?? 0);
    const ready = async (after = 0) => {
      await page.waitForFunction(after => {
        const state = document.getElementById("status").dataset.state;
        return state === "error" || state === "ready" && +document.getElementById("viewport").dataset.inputRevision > after;
      }, after, { timeout: 300000 });
      assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    };
    const baked = async () => {
      await page.waitForFunction(() => JSON.parse(document.getElementById("viewport").dataset.sceneBake ?? "null")?.state === "baked", {}, { timeout: 300000 });
      await waitForFrames(page);
      return JSON.parse(await host.getAttribute("data-scene-bake"));
    };
    await page.goto(`${origin}/geometry.html?${new URLSearchParams({ renderer, gpuprobe: "" })}`);
    await ready();
    const baseline = await revision();
    await page.locator("#open-project").setInputFiles({ name: "test-scene.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(scene)) });
    await ready(baseline);
    return { page, errors, status, host, revision, ready, baked };
  };

  const webgpu = await open("webgpu");
  assert.equal(await webgpu.host.getAttribute("data-backend"), "webgpu",
    `the WebGPU editor draws the scene: ${await webgpu.host.getAttribute("data-backend-error")} ${webgpu.errors.join(" | ")}`);
  const first = await webgpu.baked();
  assert.ok(first.meshes > 0 && first.baked === first.meshes, JSON.stringify(first));
  assert.deepEqual(first.unsupported, {}, "every mesh of the test scene shows GPU-baked maps on WebGPU");
  assert.equal(await webgpu.host.getAttribute("data-preview"), "gpu-bake");
  assert.match(await webgpu.status.textContent(), /GPU-baked preview/);
  const looks = () => webgpu.page.evaluate(() => {
    const look = window.__scene.editableLook;
    return [...look.perPixel.entries()].map(([mesh, perPixel]) => {
      const shown = look.materials.get(mesh);
      return { mesh: mesh.name, baked: shown !== perPixel, mips: shown.map?.mipmaps?.length ?? 0, uploaded: shown.map?.isDataTexture === true,
        operations: mesh.userData.liveOperations ?? [] };
    });
  });
  const shown = await looks();
  assert.ok(shown.length > 0 && shown.every(look => look.baked), "baked meshes draw their maps, not their per-pixel looks");
  assert.ok(shown.every(look => look.uploaded && look.mips > 1), "the maps are WebGPU textures with the bake's mips");
  assert.ok(shown.every(look => look.operations.includes("specularBands")),
    `the baked look draws the live operation whose argument a parameter computes: ${JSON.stringify(shown)}`);
  const frame = () => webgpu.host.locator("canvas[data-renderer=webgpu]").screenshot();
  const before = await frame();

  // An edit shows per pixel at once and is baked again when it settles; the new maps show the new value.
  const editing = await webgpu.revision();
  const gain = webgpu.page.getByRole("spinbutton", { name: "Red gain", exact: true });
  await gain.fill("0.9");
  await gain.press("Tab");
  await webgpu.ready(editing);
  const again = await webgpu.baked();
  assert.equal(again.baked, again.meshes);
  assert.ok((await looks()).every(look => look.baked));
  assert.notDeepEqual(await frame(), before, "the baked look follows the edited value");

  // A rebuilt scene releases what the scene it replaces held: the bake targets' looks, the baked looks and their maps.
  const held = await webgpu.page.evaluate(() => {
    const scene = window.__scene, previous = { receivers: 0, baked: 0, disposed: 0 };
    window.__previousLooks = previous;
    for (const material of scene.editableLook.receiverLooks) {
      previous.receivers++;
      material.addEventListener("dispose", () => previous.disposed++);
    }
    for (const look of scene.webGpuBakedLooks.values()) {
      previous.baked++;
      look.node.addEventListener("dispose", () => previous.disposed++);
    }
    return { ...previous, copies: scene.bakeBridge.size };
  });
  assert.ok(held.receivers > 0 && held.baked > 0, JSON.stringify(held));
  const rebuilding = await webgpu.revision();
  await webgpu.page.locator("#open-project").setInputFiles({ name: "test-scene.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)) });
  await webgpu.ready(rebuilding);
  const rebuilt = await webgpu.baked();
  assert.equal(rebuilt.baked, rebuilt.meshes);
  const released = await webgpu.page.evaluate(() => ({ ...window.__previousLooks, copies: window.__scene.bakeBridge.size }));
  assert.equal(released.disposed, held.receivers + held.baked, `every look of the replaced scene is disposed: ${JSON.stringify(released)}`);
  assert.equal(released.copies, held.copies, "the replaced scene's map copies are released with their looks");
  assert.deepEqual(webgpu.errors, []);

  // A hybrid program stays on WebGPU: its meshes show their baked maps, the others their per-pixel WGSL looks first.
  const mixed = await open("webgpu", hybrid);
  assert.equal(await mixed.host.getAttribute("data-backend"), "webgpu",
    `a material without a per-pixel WGSL look keeps the scene on WebGPU: ${await mixed.host.getAttribute("data-backend-error")}`);
  const mixedBake = await mixed.baked();
  assert.equal(mixedBake.baked, mixedBake.meshes, JSON.stringify(mixedBake));
  assert.deepEqual(mixedBake.unsupported, {});
  assert.equal(await mixed.host.getAttribute("data-preview"), "gpu-bake");
  assert.match(await mixed.status.textContent(), /GPU-baked preview/);
  const split = await mixed.page.evaluate(() => {
    const scene = window.__scene, look = scene.editableLook;
    const meshes = material => scene.sceneBaker.current.entries.filter(entry => entry.target.material === material).map(entry => entry.target.mesh);
    const baked = mesh => look.materials.get(mesh) !== look.perPixel.get(mesh);
    return { tileBound: look.bindings.has("tile"), tile: meshes("tile").map(baked), others: [...look.bindings.keys()] };
  });
  assert.equal(split.tileBound, false, "the tile has no per-pixel WGSL look");
  assert.ok(split.tile.length > 0 && split.tile.every(Boolean), "the tile's meshes draw their baked maps");
  assert.ok(split.others.length > 0, "the other materials keep their per-pixel WGSL looks");
  assert.deepEqual(mixed.errors, []);
  await mixed.page.close();

  // WebGL bakes the same meshes, at the same atlas sizes, and draws them as before.
  const webgl = await open("webgl");
  assert.equal(await webgl.host.getAttribute("data-backend"), "webgl");
  const plain = await webgl.baked();
  assert.deepEqual({ meshes: plain.meshes, baked: plain.baked, atlases: plain.atlases, unsupported: plain.unsupported },
    { meshes: first.meshes, baked: first.baked, atlases: first.atlases, unsupported: first.unsupported });
  assert.deepEqual(webgl.errors, []);
  console.log(`WebGPU scene bake ${JSON.stringify({ meshes: first.meshes, ms: first.ms, rebakeMs: again.ms })}`);
} finally {
  await browser?.close();
  if (server) await new Promise((done, reject) => server.httpServer.close(error => error ? reject(error) : done()));
}
