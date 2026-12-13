/** Built studio acceptance uses native exports and the production Wasm workers, without a substitute engine. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";
import { resolve, dirname, extname, sep } from "node:path";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { libraryAssets } from "../../tools/libraries.mjs";

const root = resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor");
const output = resolve("generated/studio-acceptance");
const folder = resolve(output, "relocated material scene");
await mkdir(resolve(folder, "textures"), { recursive: true });
const aml = `<architecture version="1" id="studio-panels" name="Material acceptance panels">
<material id="stone" color="#aaa89c" texture="textures/source.png"/>
<material id="other" color="#706d64"/>
<box id="panel-a" width="1" depth="0.1" height="1" material="stone"/>
<box id="panel-b" position="2 0 0" width="1" depth="0.1" height="1" material="stone"/>
<box id="panel-c" position="4 0 0" width="1" depth="0.1" height="1" material="other"/>
</architecture>`;
await writeFile(resolve(folder, "scene.aml"), aml);
await copyFile("tests/fixtures/aml/asymmetric-heightmap.png", resolve(folder, "textures/source.png"));
const executable = resolve(process.env.RUST_CLI ?? `target/release/levelspec-compiler${process.platform === "win32" ? ".exe" : ""}`);
const studio = resolve(process.env.STUDIO_CLI ?? resolve(dirname(executable), `superspec-studio${process.platform === "win32" ? ".exe" : ""}`));
const glb = execFileSync(executable, ["glb", resolve(folder, "scene.aml")], { maxBuffer: 64 * 1024 * 1024 });
await writeFile(resolve(output, "panels.glb"), glb);
const shifted = resolve(output, "shifted.aml");
await writeFile(shifted, aml.replace('position="2 0 0"', 'position="20 0 0"').replace('textures/source.png', 'relocated material scene/textures/source.png'));
await writeFile(resolve(output, "shifted.glb"), execFileSync(executable, ["glb", shifted], { maxBuffer: 64 * 1024 * 1024 }));

/** Reads the exported material image to compare actual native and Wasm recipe results. */
function nativeChannel(project) {
  const packet = execFileSync(studio, ["scene", project], { maxBuffer: 64 * 1024 * 1024 });
  assert.equal(packet.subarray(0, 4).toString(), "LSP1");
  const jsonLength = packet.readUInt32LE(4);
  const manifest = JSON.parse(packet.subarray(8, 8 + jsonLength).toString());
  const material = manifest.materials.find(material => material.texture !== null);
  const asset = manifest.assets.find(asset => asset.id === material.texture);
  const start = 8 + jsonLength + manifest.vertexCount * 44 + manifest.indexCount * 4 + asset.byteStart;
  return createHash("sha256").update(packet.subarray(start, start + asset.byteLength)).digest("hex");
}
const server = createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const path = resolve(root, name === "/" ? "index.html" : `.${name}`);
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    response.setHeader("Content-Type", { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" }[extname(path)] ?? "application/octet-stream");
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
let browser, page;
try {
  browser = await launchBrowser();
  page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const address = `http://127.0.0.1:${server.address().port}`;
  const ready = async () => {
    await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status")?.dataset.state), {}, { timeout: 120000 });
    assert.equal(await page.locator("#status").getAttribute("data-state"), "ready", await page.locator("#status").textContent());
  };
  const state = () => page.evaluate(() => ({
    meshes: JSON.parse(document.querySelector("#viewport").dataset.meshes).map(({ id, bounds }) => ({ id, bounds })),
    // OrbitControls round-trips spherical coordinates; nanometer precision distinguishes actual view changes.
    camera: JSON.stringify(JSON.parse(document.querySelector("#viewport").dataset.camera), (_key, value) => typeof value === "number" ? Math.round(value * 1e9) / 1e9 : value),
    selection: document.querySelector("#mesh")?.value,
  }));
  const channel = () => page.locator("#channels img").first().evaluate(async image => {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await (await fetch(image.src)).arrayBuffer()));
    return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
  });
  const save = async name => {
    const downloaded = page.waitForEvent("download");
    await page.locator("#save-project").click();
    const download = await downloaded;
    const path = resolve(output, name); await download.saveAs(path); return path;
  };
  const exportGlb = async (project, name) => {
    const before = await state();
    const pending = page.waitForEvent("download");
    await page.locator("#export-glb").click();
    const download = await pending;
    const path = resolve(output, name); await download.saveAs(path); await ready();
    const bytes = await readFile(path);
    assert.equal(bytes.subarray(0, 4).toString(), "glTF");
    assert.equal(bytes.readUInt32LE(8), bytes.length);
    assert.deepEqual(bytes, execFileSync(studio, ["glb", project], { maxBuffer: 64 * 1024 * 1024 }), "download uses the same full-project native exporter");
    assert.deepEqual(await state(), before, "export preserves camera, selection and displayed geometry");
  };
  const channelHasLight = () => page.locator("#channels img").first().evaluate(async image => {
    await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    return context.getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 !== 3 && value > 0);
  });

  await page.goto(`${address}/material.html`); await ready();
  assert.equal(await page.locator("#starter").inputValue(), "@standard/concrete/photographic.material.ts");
  const starterColors = await page.locator("#channels img").first().evaluate(async image => {
    await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data, colors = new Set();
    for (let at = 0; at < pixels.length; at += 4) if (pixels[at + 3]) colors.add(pixels.subarray(at, at + 3).join(","));
    return colors.size;
  });
  assert.ok(starterColors > 16, "the approved photographic concrete loads and varies across the startup swatch");
  const startupRevision = Number(await page.locator("#viewport").getAttribute("data-input-revision"));
  await page.locator("#starter").selectOption("@standard/concrete/chipped.material.ts");
  await page.waitForFunction(revision => Number(document.querySelector("#viewport").dataset.inputRevision) > revision, startupRevision);
  await ready();
  await waitForFrames(page);
  const litFrame = await page.locator("#viewport").screenshot();
  const litState = await state();
  const litRevision = await page.locator("#viewport").getAttribute("data-input-revision");
  const litChannel = await channel();
  await page.locator("#exposure").press("Home"); await waitForFrames(page);
  assert.notDeepEqual(await page.locator("#viewport").screenshot(), litFrame, "exposure changes the rendered lighting");
  assert.deepEqual(await state(), litState); assert.equal(await channel(), litChannel);
  assert.equal(await page.locator("#viewport").getAttribute("data-input-revision"), litRevision, "view lighting does not recompile authored inputs");
  for (let step = 0; step < 15; step++) await page.locator("#exposure").press("ArrowRight");
  await waitForFrames(page);
  const first = await channel();
  const chipSize = page.getByLabel("chipSize", { exact: true });
  await chipSize.fill("0.17");
  await chipSize.press("Tab"); await ready();
  assert.notEqual(await channel(), first, "metadata parameter changes the real generated material");
  assert.equal(await page.locator("#add-models, #open-glb, #open-aml").count(), 0, "MaterialSpec exposes only preset geometry");
  const presets = ["sphere", "wall", "suzanne", "swatch", "cube"];
  assert.deepEqual(await page.locator("#preview-mesh option").evaluateAll(options => options.map(option => option.value).sort()), [...presets].sort());
  for (const mesh of presets) {
    await page.locator("#preview-mesh").selectOption(mesh); await ready();
    assert.equal((await state()).meshes.length, 1, "each preset is one receiver");
    assert.equal(await page.locator("#preview-mesh").inputValue(), mesh);
  }
  const original = await state();
  const valid = await channel();
  const source = await page.locator("#code").inputValue();
  await page.locator("#code").fill(source.replace("roughness: mix", "roughness: missingField"));
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.ok(await page.locator("#export-glb").isDisabled(), "invalid drafts cannot export stale or partial output");
  assert.deepEqual(await state(), original); assert.equal(await channel(), valid);
  assert.ok(await page.locator("#diagnostics button").count(), "compiler error links to source");
  await page.locator("#diagnostics button").first().click();
  assert.ok(await page.locator("#code").evaluate(input => input.selectionEnd > input.selectionStart));
  await page.locator("#code").fill(source); await ready();
  for (const mapping of ["uv", "world", "object"]) {
    await page.locator("#mapping").selectOption(mapping); await ready();
    assert.deepEqual(await state(), original);
  }
  await page.locator("#inspection").selectOption("chips"); await ready();
  assert.notEqual(await channel(), valid, "intermediate field inspection comes from the compiled recipe");
  await page.locator("#inspection").selectOption("normal"); await ready();
  await page.locator("#inspection").selectOption("final"); await ready();
  const project = await save("material.project.json");
  const saved = JSON.parse(await readFile(project, "utf8"));
  assert.equal(saved.schemaVersion, 1); assert.ok(saved.modules["@standard/modules/common.material.ts"]);
  assert.equal(saved.base.kind, "aml");
  assert.match(saved.base.source, /<box/);
  assert.equal(saved.target.enabled, true);
  const savedChannel = await channel();
  assert.equal(nativeChannel(project), savedChannel, "the preset compiles to the same image in native and Wasm engines");
  await exportGlb(project, "material.glb");
  const cancelledDownloads = [];
  const recordCancelledDownload = download => cancelledDownloads.push(download);
  page.on("download", recordCancelledDownload);
  await page.evaluate(() => {
    const original = Worker.prototype.postMessage;
    window.exportGate = {};
    Worker.prototype.postMessage = function(message, ...options) {
      if (message.action !== "export-project") return original.call(this, message, ...options);
      Worker.prototype.postMessage = original;
      window.exportGate.release = () => { original.call(this, message, ...options); window.exportGate.finished = true; };
    };
    window.exportGate.restore = () => { Worker.prototype.postMessage = original; };
  });
  try {
    await page.locator("#export-glb").click();
    await page.waitForFunction(() => window.exportGate.release);
    assert.ok(await page.locator("#export-glb").isDisabled());
    await page.locator("#code").fill(source + "\n// Supersedes the pending export.\n"); await ready();
    await page.evaluate(() => window.exportGate.release());
    await page.waitForFunction(() => window.exportGate.finished); await waitForFrames(page);
    assert.equal(cancelledDownloads.length, 0, "a newer edit cancels the pending project download");
  } finally {
    await page.evaluate(() => window.exportGate.restore()); page.off("download", recordCancelledDownload);
  }
  await page.locator("#code").fill(source); await ready();
  const rejected = resolve(output, "rejected.project.json");
  await writeFile(rejected, JSON.stringify({ ...saved, modules: { ...saved.modules, [saved.entry]: "import { defineMaterial } from \"@superspec/material/v1\"; export default defineMaterial({ base: { baseColor: missing } });" } }));
  await page.locator("#open-project").setInputFiles(rejected);
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.equal(await page.locator("#code").inputValue(), source);
  assert.equal(await page.locator("#diagnostics button:not(:disabled)").count(), 0, "rejected source findings cannot navigate unrelated retained text");
  assert.deepEqual(await state(), original);
  await page.locator("#open-project").setInputFiles(project); await ready();

  // Hold only browser file reading; the newer draft still compiles through the real worker.
  await page.evaluate(() => {
    const original = File.prototype.text;
    window.heldRead = { release: undefined, finished: false };
    File.prototype.text = async function() {
      File.prototype.text = original;
      await new Promise(resolve => { window.heldRead.release = resolve; });
      const text = await original.call(this); window.heldRead.finished = true; return text;
    };
  });
  await page.locator("#open-project").setInputFiles(project);
  await page.waitForFunction(() => window.heldRead.release);
  await page.locator("#code").fill(source + "\n// Newer draft stays selected.\n"); await ready();
  const newerRevision = await page.locator("#viewport").getAttribute("data-input-revision");
  await page.evaluate(() => window.heldRead.release());
  await page.waitForFunction(() => window.heldRead.finished); await waitForFrames(page);
  assert.match(await page.locator("#code").inputValue(), /Newer draft stays selected/);
  assert.equal(await page.locator("#viewport").getAttribute("data-input-revision"), newerRevision);
  await page.locator("#open-project").setInputFiles(project); await ready();

  const imageRecipe = resolve(output, "image-recipe.project.json");
  await writeFile(imageRecipe, JSON.stringify({ ...saved, parameters: {},
    modules: { ...saved.modules, [saved.entry]: 'import { defineMaterial, sampleColor, uv } from "@superspec/material/v1"; export default defineMaterial({ base: { baseColor: sampleColor("recipe.png", uv), roughness: 0.5 } });' },
    assets: { "recipe.png": (await readFile(resolve(folder, "textures/source.png"))).toString("base64") } }));
  await page.locator("#open-project").setInputFiles(imageRecipe); await ready();
  await page.locator("#preview-mesh").selectOption("suzanne"); await ready();
  const preserved = JSON.parse(await readFile(await save("preserved-image.project.json"), "utf8"));
  assert.ok(preserved.assets["recipe.png"], "switching preview shapes retains recipe images");
  assert.ok(preserved.assets["preview-mesh/suzanne.glb"], "Suzanne travels with a saved project");
  await page.locator("#open-project").setInputFiles(resolve(output, "preserved-image.project.json")); await ready();
  assert.equal(await page.locator("#preview-mesh").inputValue(), "suzanne");

  const runoff = resolve(output, "runoff.project.json");
  await writeFile(runoff, JSON.stringify({ ...saved, parameters: {}, base: { kind: "swatch" }, target: { scope: "mesh", enabled: false },
    modules: { ...saved.modules, [saved.entry]: "import { defineMaterial, runoff, vec3 } from \"@superspec/material/v1\"; export default defineMaterial({ base: { baseColor: vec3(runoff(0.1, 2)), roughness: 0.7 } });" },
    edges: [], gravity: [0, 0, -1] }));
  await page.locator("#open-project").setInputFiles(runoff); await ready();
  assert.equal(await channelHasLight(), false, "runoff requires an explicit finite source edge");
  await page.locator("#preview-mesh").selectOption("wall"); await ready();
  await page.locator("#swatch-edge").click(); await ready();
  assert.deepEqual(JSON.parse(await page.locator("#environment").inputValue()).edges,
    [{ start: [-2.5, -0.125, 3], end: [2.5, -0.125, 3] }]);
  assert.equal(await channelHasLight(), true, "the large wall uses its real top edge for runoff");
  await page.locator("#preview-mesh").selectOption("swatch"); await ready();
  const runoffEnvironment = { edges: [{ start: [0, 0, 1], end: [1, 0, 1] }], gravity: [0, 0, -1] };
  await page.locator("#environment").fill(JSON.stringify(runoffEnvironment)); await ready();
  assert.equal(await channelHasLight(), true, "the authored top edge contributes to the swatch");
  await page.locator("#environment").fill(JSON.stringify({ ...runoffEnvironment, edges: [{ start: [10, 0, 1], end: [11, 0, 1] }] })); await ready();
  assert.equal(await channelHasLight(), false, "an edge outside the receiver cannot create infinite runoff");
  await page.locator("#environment").fill(JSON.stringify({ ...runoffEnvironment, gravity: [0, 0, 0] }));
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.equal(await channelHasLight(), false, "invalid physical inputs retain the previous complete material");
  await page.locator("#environment").fill('{"edges":');
  await page.locator("#code").fill((await page.locator("#code").inputValue()) + "\n// Other edits cannot hide invalid physical inputs.\n");
  await page.locator("#compile").click();
  assert.equal(await page.locator("#status").getAttribute("data-state"), "error");
  assert.equal(await page.locator("#environment").inputValue(), '{"edges":');
  assert.ok(await page.locator("#export-glb").isDisabled());
  await page.locator("#environment").fill(JSON.stringify(runoffEnvironment)); await ready();
  const runoffSaved = await save("runoff-saved.project.json");
  const runoffInputs = JSON.parse(await readFile(runoffSaved, "utf8"));
  assert.deepEqual(runoffInputs.edges, runoffEnvironment.edges); assert.deepEqual(runoffInputs.gravity, runoffEnvironment.gravity);
  assert.equal(nativeChannel(runoffSaved), await channel());
  await page.locator("#open-project").setInputFiles(runoffSaved); await ready();
  assert.deepEqual(JSON.parse(await page.locator("#environment").inputValue()), runoffEnvironment);
  await page.locator("#open-project").setInputFiles(project); await ready();
  assert.equal(await page.locator("#preview-mesh").inputValue(), "cube", "the saved preview shape reopens");
  const legacy = resolve(output, "legacy-panels.project.json");
  const legacyProject = { ...saved, base: { kind: "aml", source: aml }, target: { scope: "binding", binding: "stone", enabled: true },
    assets: { "textures/source.png": (await readFile(resolve(folder, "textures/source.png"))).toString("base64") } };
  await writeFile(legacy, JSON.stringify(legacyProject));
  await page.locator("#open-project").setInputFiles(legacy);
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.match(await page.locator("#status").textContent(), /Open this project in StudioSpec/);
  assert.deepEqual(await state(), original);
  await page.goto(`${address}/geometry.html`); await ready();
  const catalogItems = libraryAssets().filter(asset => asset.key.startsWith("@standard/") && asset.key.endsWith(".geometry.json"));
  const pickerKeys = await page.locator('#starter optgroup[label="Standard asset library"] option')
    .evaluateAll(options => options.map(option => option.value));
  // The group also holds composed sample starters (a rusted pipe, the concrete yard) beside the catalog entries.
  assert.deepEqual(pickerKeys.filter(key => key.startsWith("@standard/")).sort(), catalogItems.map(asset => asset.key).sort());
  const windowEntry = "@standard/industrial/office-window.geometry.json";
  await page.locator("#starter").selectOption(windowEntry);
  await page.waitForFunction(entry => document.querySelector("#module")?.value === entry, windowEntry);
  await ready();
  assert.ok((await state()).meshes.length > 1, "The catalog window opens with its nested profile");
  // A material project is not migrated into an item: the geometry page refuses it and keeps the accepted window.
  const acceptedWindow = await state();
  await page.locator("#open-project").setInputFiles(legacy);
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.match(await page.locator("#status").textContent(), /not a supported version 1 studio project/);
  assert.deepEqual(await state(), acceptedWindow);
  const panels = { ...saved, kind: "geometry", base: { kind: "swatch" }, target: { scope: "mesh", enabled: false },
    assets: legacyProject.assets, models: [{ id: "model", kind: "aml", source: aml }],
    materials: [{ id: "stone", entry: saved.entry, parameters: saved.parameters, seed: saved.seed, meshes: ["model/panel-a", "model/panel-b"] }] };
  await page.locator("#open-project").setInputFiles({ name: "stale.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
    ...panels, materials: [{ ...panels.materials[0], meshes: ["model/panel-a", "model/removed-surface"] }],
  })) });
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.match(await page.locator("#diagnostics").textContent(), /\.material\.ts:\d+:\d+ .*removed-surface/, "the stale mesh error links to the recipe source");
  // Without a recipe assignment the AML material's own texture companion shows.
  const imageScene = { ...panels, materials: [] };
  await page.locator("#open-project").setInputFiles({ name: "image-scene.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(imageScene)) });
  await ready();
  const beforeReplacement = await page.locator("#viewport").screenshot();
  const assetFolder = resolve(output, "replacement-inputs");
  await mkdir(resolve(assetFolder, "textures"), { recursive: true });
  const replacement = resolve(assetFolder, "textures/source.png");
  const onePixelRed = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([255, 25, 10, 255]) });
  await writeFile(replacement, onePixelRed);
  await page.locator("#open-modules-folder").setInputFiles(assetFolder); await ready();
  await waitForFrames(page);
  const replacedFrame = await page.locator("#viewport").screenshot();
  assert.notDeepEqual(replacedFrame, beforeReplacement, "replacing a companion rebuilds ItemSpec's preview");
  await writeFile(replacement, "not an image");
  await page.locator("#open-modules-folder").setInputFiles(assetFolder);
  await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error");
  assert.deepEqual(await page.locator("#viewport").screenshot(), replacedFrame, "an invalid companion leaves the accepted image visible");
  await page.reload(); await ready();
  const pipe = await state();
  await page.getByLabel("roughness", { exact: true }).fill("0.8");
  await page.getByLabel("roughness", { exact: true }).press("Tab"); await ready();
  assert.deepEqual(await state(), pipe, "finish changes preserve item geometry and camera");
  const item = await save("pipe.item.project.json");
  assert.equal(nativeChannel(item), await channel(), "saved item finish matches native and Wasm compilation");
  await exportGlb(item, "pipe.glb");
  const itemSaved = JSON.parse(await readFile(item, "utf8"));
  assert.equal(itemSaved.parameters.roughness, 0.8);
  assert.ok(JSON.parse(itemSaved.modules[itemSaved.entry]).slots.surface);
  await page.locator("#starter").selectOption("duct"); await ready();
  assert.notDeepEqual((await state()).meshes, pipe.meshes);
  await page.locator("#open-project").setInputFiles(item); await ready();
  assert.deepEqual((await state()).meshes, pipe.meshes);
  assert.match(await page.locator("#metadata").textContent(), /start|end/);
  await page.locator("#collision").check();
  assert.equal(await page.locator("#viewport").getAttribute("data-collision-visible"), "true");
  await page.locator("#open-glb").setInputFiles(resolve(output, "panels.glb")); await ready();
  assert.equal(await page.locator("#mesh option").count(), 3);
  const imported = await state();
  await page.locator("#open-glb").setInputFiles(resolve(output, "shifted.glb")); await ready();
  assert.notEqual((await state()).camera, imported.camera, "a different imported mesh frames its new bounds");
  await page.locator("#assign-material").click(); await ready();
  await waitForFrames(page); await page.screenshot({ path: resolve(output, "item.png") });
  for (const kind of ["material", "geometry"]) {
    await page.goto(`${address}/${kind}.html`); await ready();
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 1280, height: 900 }]) {
      await page.setViewportSize(viewport); await waitForFrames(page);
      const layout = await page.evaluate(() => ({
        width: innerWidth, documentWidth: document.documentElement.scrollWidth,
        panels: [...document.querySelectorAll(".source-panel,.preview-panel,.inspector")].map(panel => {
          const bounds = panel.getBoundingClientRect(); return { left: bounds.left, right: bounds.right, width: bounds.width, height: bounds.height };
        }),
      }));
      assert.ok(layout.documentWidth <= layout.width, "studio has no horizontal page overflow");
      assert.ok(layout.panels.every(panel => panel.left >= 0 && panel.right <= layout.width && panel.width > 200 && panel.height > 300));
      await page.screenshot({ path: resolve(output, `${kind}-${viewport.width}.png`) });
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(resolve(output, "result.json"), JSON.stringify({ success: true, errors }, null, 2));
  console.log("Material and Item studio real-engine browser acceptance passed.");
} catch (error) {
  if (page) {
    await page.screenshot({ path: resolve(output, "failure.png") }).catch(() => {});
    await writeFile(resolve(output, "failure.json"), JSON.stringify(await page.evaluate(() => ({
      status: document.querySelector("#status")?.textContent,
      diagnostics: document.querySelector("#diagnostics")?.textContent,
      meshes: document.querySelector("#viewport")?.dataset.meshes,
      source: document.querySelector("#code")?.value,
    })).catch(() => ({ closed: true })), null, 2));
  }
  console.error(error);
  throw error;
} finally { await browser?.close(); await new Promise(done => server.close(done)); }
