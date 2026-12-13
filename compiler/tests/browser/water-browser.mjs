import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import gltfValidator from "gltf-validator";
import { PNG } from "pngjs";
import { initSync, Compiler } from "../../generated/wasm/superspec_wasm.js";
import { isShaderFailure, launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { nativeExecutable, studioExecutable } from "../../tools/native-executable.mjs";
import { listening } from "../../tools/still-capture.mjs";

const input = resolve("tests/studio/test-scene/water.aml");
const aml = await readFile(input, "utf8");
const cli = nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
const { values: { renderer: requested } } = parseArgs({ options: { renderer: { type: "string", default: "both" } } });
assert.ok(["webgl", "webgpu", "both"].includes(requested), "Choose webgl, webgpu, or both.");
initSync({ module: await readFile("generated/wasm/superspec_wasm_bg.wasm") });
const exportNative = path => execFileSync(cli, ["glb", path, "--textures", "png"], {
  maxBuffer: 16 * 1024 * 1024, windowsHide: true,
});
const glb = exportNative(input);
const compiler = new Compiler();
try {
  assert.ok(glb.equals(compiler.export_glb(aml, false, false)), "Native and Wasm water GLBs differ.");
} finally { compiler.free(); }
const validation = await gltfValidator.validateBytes(glb);
assert.equal(validation.issues.numErrors, 0, JSON.stringify(validation.issues.messages));
const gltf = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
const water = gltf.materials.find(material => material.extras?.materialSpec?.live?.some(operation => operation.id === "waterRipples"));
assert.equal(water?.alphaMode, "BLEND");
assert.ok(water.normalTexture, "Portable water must carry a frozen ripple normal.");

const root = resolve("generated/water-browser");
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, "run-"));
await writeFile(join(out, "water.glb"), glb);
const stillSource = join(out, "still.aml");
await writeFile(stillSource, aml.replace('recipe-mapping="metric"', `recipe-mapping="metric" recipe-parameters='{"rippleSpeed":0}'`));
await writeFile(join(out, "still.glb"), exportNative(stillSource));
const studio = spawn(studioExecutable(), ["serve", "--artifacts", out, "--ui", resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer")], {
  windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
});
const exited = once(studio, "close");
let browser;
try {
  const origin = await listening(studio, exited);
  browser = await launchBrowser({ webgpu: requested !== "webgl" });
  for (const renderer of requested === "both" ? ["webgl", "webgpu"] : [requested]) {
    const page = await browser.newPage({ viewport: { width: 720, height: 540 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (isShaderFailure(message.text())) errors.push(message.text()); });
    const capture = async (model, time) => {
      const query = new URLSearchParams({
        gltf: `/artifacts/${model}.glb`, renderer, graphics: "medium",
        camera: "0.76,4.72,4.14", target: "3,1,0",
      });
      if (time !== undefined) {
        query.set("gpuprobe", "");
        query.set("water-time", String(time));
      }
      await page.goto(origin + "/native.html?" + query, { waitUntil: "domcontentloaded" });
      await page.locator('#status:is([data-state="ready"], [data-state="error"])').waitFor();
      const status = page.locator("#status");
      assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
      assert.equal(await status.getAttribute("data-renderer"), renderer);
      await waitForFrames(page);
      return PNG.sync.read(await page.locator("#viewport canvas").screenshot({ path: join(out, `${renderer}-${model}-${time ?? "live"}.png`) }));
    };
    const changes = (a, b) => {
      assert.deepEqual([a.width, a.height], [b.width, b.height]);
      let changed = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) changed++;
      }
      return changed;
    };
    const still = changes(await capture("still", 0), await capture("still", 1));
    const moving = changes(await capture("water", 0), await capture("water", 1));
    // WebGL draws plain PBR: ripples are a live operation, so the water holds still there.
    if (renderer === "webgl") {
      assert.ok(moving <= Math.max(10, 3 * still), `webgl draws water without live ripples: ${moving} animated pixels and ${still} still pixels.`);
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    assert.ok(moving > Math.max(10, 3 * still), `${renderer} changed ${moving} animated pixels and ${still} still pixels.`);
    // Fixed phases verify the shader. An ordinary idle viewer must also request its next frame.
    const elapsed = async model => {
      const first = await capture(model);
      await waitForFrames(page, 18);
      return changes(first, PNG.sync.read(await page.locator("#viewport canvas").screenshot()));
    };
    const stillAtRest = await elapsed("still"), movingAtRest = await elapsed("water");
    assert.ok(movingAtRest > Math.max(10, 3 * stillAtRest),
      `${renderer} changed ${movingAtRest} moving-water pixels and ${stillAtRest} still-water pixels on an idle camera.`);
    assert.deepEqual(errors, []);
    await page.close();
  }
  const authoring = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const ready = async () => {
    const status = authoring.locator('#status:is([data-state="ready"], [data-state="error"])');
    await status.waitFor({ state: "attached" });
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
  };
  const viewport = authoring.locator("#viewport");
  const changed = revision => authoring.waitForFunction(previous => {
    const current = document.querySelector("#viewport")?.dataset.inputRevision;
    return current && current !== previous;
  }, revision);
  for (const [page, key, control, value] of [
    ["material", "@standard/water/calm.material.ts", '#parameters [data-parameter="rippleSpeed"]', "0"],
    ["geometry", "@standard/water/surface.geometry.json", 'textarea[data-parameter="outline"]', "[[-1,-1],[1,-1],[1,1],[0,1],[0,0],[-1,0]]"],
  ]) {
    await authoring.goto(`${origin}/${page}.html?renderer=${requested === "webgl" ? "webgl" : "webgpu"}&water-time=0`);
    await ready();
    await authoring.locator("#starter").selectOption(key);
    await ready();
    assert.equal(await viewport.getAttribute("data-backend"), "webgl", `The standalone ${page} starter uses its baked preview.`);
    const parameter = authoring.locator(control);
    const revision = await viewport.getAttribute("data-input-revision");
    await parameter.fill(value);
    await parameter.dispatchEvent("change");
    await changed(revision);
    await ready();
    const deepTint = authoring.locator('#parameters [data-parameter="deepTint"]').first();
    const deepValue = page === "material" ? "0.03" : "#155465";
    const beforeTint = await viewport.getAttribute("data-input-revision");
    await deepTint.fill(deepValue);
    await deepTint.dispatchEvent("change");
    await changed(beforeTint);
    await ready();
    const download = authoring.waitForEvent("download");
    await authoring.locator("#save-project").click();
    const saved = await download;
    const path = join(out, saved.suggestedFilename());
    await saved.saveAs(path);
    const edited = await viewport.getAttribute("data-input-revision");
    await authoring.locator("#open-project").setInputFiles(path);
    await changed(edited);
    await ready();
    assert.equal(await parameter.inputValue(), value);
    assert.equal(await deepTint.inputValue(), deepValue);
  }
  if (requested !== "webgl") {
    const recipe = "@standard/water/calm.material.ts";
    const project = {
      schemaVersion: 1, kind: "geometry", entry: recipe,
      modules: { [recipe]: await readFile("crates/engine/src/materialspec/assets/water/calm.material.ts", "utf8") },
      assets: {}, parameters: {}, seed: 0, resolution: 128, profile: "preview", inspection: "final", mapping: "metric", domain: [1, 1],
      models: [{ id: "world", kind: "aml", source: aml }],
      materials: [{ id: "calm", entry: recipe, parameters: {}, seed: 0, meshes: ["world/fountain", "world/river"] }],
      base: { kind: "swatch" }, target: { scope: "mesh", enabled: false }, gravity: [0, 0, -1], edges: [],
    };
    const linkedErrors = [];
    authoring.on("pageerror", error => linkedErrors.push(error.message));
    authoring.on("console", message => { if (isShaderFailure(message.text())) linkedErrors.push(message.text()); });
    await authoring.goto(`${origin}/geometry.html?renderer=webgpu&preview=shader&water-time=0`, { waitUntil: "domcontentloaded" });
    await ready();
    const opened = await viewport.getAttribute("data-input-revision");
    await authoring.locator("#open-project").setInputFiles({ name: "water-scene.project.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(project)) });
    await changed(opened);
    await ready();
    assert.equal(await viewport.getAttribute("data-backend"), "webgpu", await viewport.getAttribute("data-backend-error"));
    assert.match(await authoring.locator("#status").textContent(), /WebGPU shader preview/);
    const tint = authoring.locator('#parameters [data-parameter="deepTint"]').first();
    const revision = await viewport.getAttribute("data-input-revision");
    await tint.fill("0.2");
    await tint.dispatchEvent("change");
    await changed(revision);
    await ready();
    assert.equal(await viewport.getAttribute("data-backend"), "webgpu");
    assert.equal(await tint.inputValue(), "0.2");
    await waitForFrames(authoring);
    assert.deepEqual(linkedErrors, []);
  }
  await authoring.goto(origin + "/index.html?builder=1&water-time=0");
  await ready();
  const pick = (name, role = "button") => authoring.getByRole(role, { name, exact: true });
  const control = name => authoring.locator(`[data-value="${name}"]`);
  const source = authoring.locator("#aml");
  await pick("Water").click();
  await control("water-z").fill("0.3");
  await pick("Saved water outline", "combobox").selectOption({ label: "rectangle 1" });
  await pick("Use saved outline").click();
  await ready();
  assert.match(await source.inputValue(), /<water id="water-1".*elevation="0.3"/);
  await authoring.locator(".level-plan-coordinates summary").click();
  for (const [x, y] of [[18, 0], [20, 0], [20, 2], [19, 2], [19, 1], [18, 1]]) {
    await control("vertex-x").fill(String(x));
    await control("vertex-y").fill(String(y));
    await pick("Add vertex").click();
  }
  await pick("Close outline").click();
  await ready();
  await pick("Saved water", "combobox").selectOption("2");
  await control("water-flowSpeed").fill("0.16");
  await control("water-deepTint").fill("#155465");
  await pick("Apply water settings").click();
  await ready();
  const authored = await source.inputValue();
  assert.match(authored, /<water id="water-2".*elevation="0.3"/);
  assert.match(authored, /&quot;flowSpeed&quot;:0.16/);
  await authoring.locator("#open-aml").setInputFiles({ name: "water.aml", mimeType: "application/xml", buffer: Buffer.from(authored) });
  await ready();
  await pick("Saved water", "combobox").selectOption("2");
  assert.equal(await control("water-flowSpeed").inputValue(), "0.16");
  assert.equal(await control("water-deepTint").inputValue(), "#155465");
  await authoring.close();
  console.log(`Water screenshots: ${out}`);
} finally {
  try { await browser?.close(); }
  finally { studio.kill(); await exited; }
}
