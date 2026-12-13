/** Multi-model, multi-material scenes in the built ItemSpec Studio, through the production Wasm worker. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { libraryPath } from "../../tools/libraries.mjs";

const root = resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor");
const server = createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const path = resolve(root, name === "/" ? "index.html" : `.${name}`);
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    response.setHeader("Content-Type", { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png" }[extname(path)] ?? "application/octet-stream");
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));

const timings = {};
const origin = process.env.STUDIO_URL ?? `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  // The Studio draws its looks on WebGPU by default; its WebGL fallback draws plain PBR, with no live operations.
  browser = await launchBrowser({ webgpu: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  await page.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
  const errors = [];
  let invalidDraft = false;
  page.on("pageerror", error => errors.push(error.message));
  // Shader compile and link failures surface as console errors from Three.js. The item catalog is served by the native
  // Studio alone; this static server answers it with 404, which the page ignores.
  page.on("console", message => {
    if (message.type() === "error" && !(invalidDraft && /status of 422/.test(message.text()))
      && !message.location().url.includes("/api/geometry-catalog")) errors.push(message.text());
  });
  const status = () => page.locator("#status");
  const ready = async (message = "") => {
    await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status")?.dataset.state), {}, { timeout: 240000 });
    const state = await status().getAttribute("data-state");
    const findings = state === "ready" ? "" : (await page.locator("#diagnostics button").allTextContents()).join("\n");
    assert.equal(state, "ready", `${message} ${await status().textContent()}\n${findings}`);
  };
  /** Waits for a build that starts after `action`, then for it to finish. */
  const rebuilt = async (action, message) => {
    const before = Number(await page.locator("#viewport").getAttribute("data-input-revision") ?? 0);
    await action();
    await page.waitForFunction(start => document.querySelector("#status").dataset.state === "error"
      || Number(document.querySelector("#viewport").dataset.inputRevision ?? 0) > start, before, { timeout: 240000 });
    await ready(message); await waitForFrames(page);
  };
  const bindings = () => page.evaluate(() => JSON.parse(document.querySelector("#viewport").dataset.bindings ?? "{}"));
  /** The rendered material identity of each visible mesh. */
  const shown = () => page.evaluate(() => Object.fromEntries(window.__studioScene?.() ?? []));
  const meshes = () => page.evaluate(() => JSON.parse(document.querySelector("#viewport").dataset.meshes).map(({ id }) => id));
  const materialRows = () => page.locator("#material-list li").evaluateAll(rows => rows.map(row => row.dataset.material));
  const activeRow = () => page.locator('#material-list .scene-choose[aria-pressed="true"]').textContent();
  const savedProject = async () => {
    const pending = page.waitForEvent("download");
    await page.locator("#save-project").click();
    return JSON.parse(await readFile(await (await pending).path(), "utf8"));
  };

  await page.goto(`${origin}/geometry.html?workspace=scene`);
  await ready("StudioSpec starter");
  const roomSource = await page.locator("#code").inputValue();
  assert.match(roomSource, /id="room-perimeter"/);
  const beforeAml = await meshes();
  const beforeAmlBounds = await page.locator("#viewport").getAttribute("data-meshes");
  assert.ok(beforeAml.some(id => id.startsWith("room/")));
  invalidDraft = true;
  await page.locator("#code").fill(roomSource.replace('height="3"', 'height="bad"'));
  await page.waitForFunction(() => document.querySelector("#status")?.dataset.state === "error");
  assert.deepEqual(await meshes(), beforeAml, "invalid AML retains the assembled preview");
  const finding = page.locator("#diagnostics button").filter({ hasText: "room.aml:" }).first();
  assert.equal(await finding.isEnabled(), true);
  await finding.click();
  assert.equal(await page.locator("#code").evaluate(field => field === document.activeElement), true);
  invalidDraft = false;
  const editedRoom = roomSource.replace('height="3"', 'height="3.5"');
  await rebuilt(() => page.locator("#code").fill(editedRoom), "edited source in the assembled level");
  assert.notEqual(await page.locator("#viewport").getAttribute("data-meshes"), beforeAmlBounds);
  const workspace = await savedProject();
  assert.equal(workspace.models[0].source, editedRoom);
  await page.locator("#mesh").selectOption(await page.locator('#mesh option[value^="room/"]').first().getAttribute("value"));
  await page.locator("#edit-picked-source").click();
  assert.equal(await page.locator("#code").inputValue(), editedRoom);
  await rebuilt(() => page.locator("#open-project").setInputFiles({ name: "scene.project.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(workspace)) }), "reopen the assembled level");
  await page.getByRole("button", { name: "Edit source for room" }).click();
  assert.equal(await page.locator("#code").inputValue(), editedRoom);
  const tree = JSON.parse(await readFile(libraryPath("@standard/trees/street.tree.json"), "utf8"));
  for (const rule of Object.values(tree.growth.rules)) rule.shape.count = 3;
  const levelWithImport = editedRoom.replace("</architecture>", '  <visual-mesh id="statue" src="statue.glb" position="2 2 0"/>\n  <foliage id="tree" src="tree.tree.json" position="3 3 0"/>\n</architecture>');
  await rebuilt(async () => page.locator("#open-aml").setInputFiles([
    { name: "scene.aml", mimeType: "text/xml", buffer: Buffer.from(levelWithImport) },
    { name: "statue.glb", mimeType: "model/gltf-binary", buffer: await readFile("editor/studio/meshes/suzanne.glb") },
    { name: "tree.tree.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(tree)) },
  ]), "open an AML scene with its GLB companion");
  assert.ok((await meshes()).some(id => id.startsWith("level/statue")));
  const reopenedLevel = await savedProject();
  assert.deepEqual(reopenedLevel.models.map(({ id, kind }) => [id, kind]), [["level", "aml"]]);
  assert.ok(reopenedLevel.assets["statue.glb"], "the import stays a companion of AML");
  await page.locator("#foliage-source").selectOption("tree.tree.json");
  assert.match(await page.locator("#code").inputValue(), /"treespec"/);
  const beforeFoliage = await page.locator("#viewport").getAttribute("data-batches");
  assert.match(beforeFoliage, /level\/tree/);
  tree.trunk.height *= 0.8;
  await rebuilt(() => page.locator("#code").fill(JSON.stringify(tree, null, 2)), "edit in-level TreeSpec foliage source");
  assert.notEqual(await page.locator("#viewport").getAttribute("data-batches"), beforeFoliage);
  await page.locator("#module").selectOption("main.geometry.json");
  await rebuilt(() => page.getByRole("button", { name: "Place item" }).click(), "place an editable ItemSpec beside the level");
  assert.ok((await meshes()).some(id => id.startsWith("main/")));
  await page.getByRole("button", { name: "Edit source for main" }).click();
  assert.match(await page.locator("#code").inputValue(), /"format": "studiospec-geometry"/);
  const ambient = page.locator("#lighting-ambient-intensity");
  const intensity = Number(await ambient.inputValue()) + 0.2;
  await ambient.fill(String(intensity));
  await page.waitForFunction(value => JSON.parse(document.querySelector("#viewport").dataset.lighting).ambient.intensity === value, intensity);
  assert.equal((await savedProject()).lighting.ambient.intensity, intensity);

  await page.goto(`${origin}/geometry.html`);
  await ready("initial");

  // 1. The Standard yard sample binds four finishes to an editable ItemSpec definition.
  let started = Date.now();
  await rebuilt(() => page.locator("#starter").selectOption("concrete-yard"), "yard");
  timings.yardFirstFull = Date.now() - started;
  const yardBindings = await bindings();
  const yardMeshes = id => Object.keys(yardBindings).filter(mesh => yardBindings[mesh] === id);
  assert.deepEqual(await materialRows(), ["concrete-wall", "concrete-slab", "rusted-steel", "painted-steel"]);
  assert.ok((await materialRows()).every(id => yardMeshes(id).length > 0));
  assert.match(await activeRow(), /concrete-wall/);
  const concreteEntry = "@standard/concrete/cast.material.ts";
  assert.equal(await page.locator("#module").inputValue(), concreteEntry);
  assert.equal(await page.locator("#viewport").getAttribute("data-backend"), "webgpu", "the Studio draws the yard on WebGPU");
  // What each mesh draws once its look settles: the per-pixel look first, then its baked maps with the same operations.
  await page.waitForFunction(() => {
    const bake = document.querySelector("#viewport").dataset.sceneBake;
    return !bake || JSON.parse(bake).state === "baked";
  }, {}, { timeout: 240000 });
  await waitForFrames(page);
  const live = await page.evaluate(() => JSON.parse(document.querySelector("#viewport").dataset.liveOperations ?? "{}"));
  const drawn = mesh => [...live[mesh] ?? []].sort();
  for (const mesh of [...yardMeshes("rusted-steel"), ...yardMeshes("painted-steel")])
    assert.deepEqual(drawn(mesh), ["bandLuminance", "edgeGlint", "filterEnvironment", "grazingFalloff", "modulateDiffuse", "scaleSpecular"], mesh);
  for (const mesh of [...yardMeshes("concrete-wall"), ...yardMeshes("concrete-slab")])
    assert.deepEqual(drawn(mesh), ["edgeGlint", "modulateDiffuse"], mesh);
  await waitForFrames(page);
  assert.equal(errors.length, 0, errors.join("\n"));
  assert.ok(await page.getByRole("spinbutton", { name: "Edge finish width", exact: true }).isVisible());
  const yardProject = await savedProject();
  assert.equal(yardProject.kind, "geometry");
  assert.equal(yardProject.schemaVersion, 1);
  assert.equal(yardProject.models[0].kind, "geometry");
  assert.ok(yardProject.assets["textures/standard-concrete-v1-variation.png"]);
  const post = yardMeshes("painted-steel")[0];
  await rebuilt(() => page.locator("#resolution").selectOption("128"), "reduce bake size for the interaction checks");

  // 2. Switching material shows its own source and controls; editing one leaves the others alone.
  const before = await page.evaluate(() => document.querySelector("#channels")?.innerHTML.length ?? 0);
  await rebuilt(() => page.locator('#material-list li[data-material="rusted-steel"] .scene-choose').click(), "activate steel");
  assert.equal(await page.locator("#module").inputValue(), "@standard/metal/rusted-steel.material.ts");
  const edgeRust = page.getByRole("spinbutton", { name: "Edge rust", exact: true });
  assert.ok(await edgeRust.isVisible());
  started = Date.now();
  await rebuilt(async () => { await edgeRust.fill("0"); await edgeRust.press("Tab"); }, "edge rust off");
  timings.steelParameterEdit = Date.now() - started;
  const afterEdit = await savedProject();
  const rusted = afterEdit.materials.find(material => material.id === "rusted-steel");
  const painted = afterEdit.materials.find(material => material.id === "painted-steel");
  assert.equal(rusted.parameters.edgeRust, 0, "the edit belongs to the active material");
  assert.equal(painted.parameters.edgeRust, undefined, "the other steel material keeps its own parameters");
  assert.deepEqual(afterEdit.materials.find(material => material.id === "concrete-wall").parameters, {});
  void before;

  // 3. A mesh can move to another material, and a new material starts from the current module.
  await page.locator("#mesh").selectOption(post);
  await rebuilt(() => page.locator("#assign-mesh").click(), "post to rusted steel");
  assert.equal((await bindings())[post], "rusted-steel");
  assert.match(await page.locator('#material-list li[data-material="painted-steel"]').textContent(), /0 meshes/);
  const copiedEntry = await page.locator("#module").inputValue();
  await rebuilt(() => page.locator("#new-material").click(), "new material");
  assert.equal(await activeRow(), `material · ${copiedEntry} · 0 meshes`);
  const paintedSource = (await readFile(libraryPath("@standard/metal/painted.material.ts"), "utf8"))
    .replace("@standard/modules/common.material", "./common.material");
  const paintedModules = [
    { name: "painted.material.ts", mimeType: "text/plain", buffer: Buffer.from(paintedSource) },
    { name: "common.material.ts", mimeType: "text/plain",
      buffer: await readFile("crates/engine/src/materialspec/assets/modules/common.material.ts") },
  ];
  await rebuilt(() => page.locator("#open-modules").setInputFiles(paintedModules), "add painted metal");
  await page.locator("#module").selectOption("painted.material.ts");
  await rebuilt(() => page.locator("#set-entry").click(), "painted metal entry");
  await page.locator("#mesh").selectOption(post);
  await rebuilt(() => page.locator("#assign-mesh").click(), "post to painted metal");
  assert.equal((await bindings())[post], "material");
  assert.equal(await page.locator("#module").inputValue(), "painted.material.ts");

  // 4. Several models can be added at once; their meshes keep separate identities.
  const crate = `<architecture version="1" id="extra"><material id="paint" color="#445566"/><box id="wall" position="0 -0.8 0" width="0.5" depth="0.1" height="0.4" material="paint"/></architecture>`;
  await rebuilt(() => page.locator("#add-models").setInputFiles([
    { name: "extra.aml", mimeType: "text/plain", buffer: Buffer.from(crate) },
    { name: "extra two.aml", mimeType: "text/plain", buffer: Buffer.from(crate.replace('position="0 -0.8 0"', 'position="1 -0.8 0"')) },
  ]), "added models");
  const added = await meshes();
  assert.ok(added.includes("extra/wall") && added.includes("extra-two/wall") && added.includes(yardMeshes("concrete-wall")[0]), `${added}`);
  assert.deepEqual(await page.locator("#model-list li").evaluateAll(rows => rows.map(row => row.dataset.model)), ["yard", "extra", "extra-two"]);
  await page.locator('#material-list li[data-material="concrete-wall"] .scene-choose').click(); await ready("concrete active");
  await page.locator("#mesh").selectOption("extra/wall");
  await rebuilt(() => page.locator("#assign-mesh").click(), "extra wall to concrete");
  assert.equal((await bindings())["extra/wall"], "concrete-wall");

  // 5. A saved scene reopens with every model, material and assignment.
  const saved = await savedProject();
  const expectedBindings = await bindings();
  await page.reload(); await ready("reloaded");
  await rebuilt(() => page.locator("#open-project").setInputFiles({ name: "scene.studio.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(saved)) }), "reopened");
  assert.deepEqual(await bindings(), expectedBindings);
  assert.deepEqual(await materialRows(), saved.materials.map(material => material.id));
  assert.equal((await savedProject()).kind, "geometry", "reopening preserves the ItemSpec project kind");

  // 6. The same project exports through build_project.
  const pending = page.waitForEvent("download", { timeout: 180000 });
  await page.locator("#export-glb").click();
  const exported = await Promise.race([pending, page.waitForFunction(() => document.querySelector("#status").dataset.state === "error",
    {}, { timeout: 180000 }).then(async () => {
      throw new Error(`${await status().textContent()}\n${(await page.locator("#diagnostics button").allTextContents()).join("\n")}`);
    })]);
  const glb = await readFile(await exported.path());
  assert.equal(glb.subarray(0, 4).toString("latin1"), "glTF");
  const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
  assert.ok(gltf.images.length > 4, `GLB carries baked maps (${gltf.images.length} images)`);
  await ready("exported");

  // 7. Strict TypeScript runs on demand in its own worker, over every recipe module.
  const typeStatus = () => page.locator("#type-status");
  started = Date.now();
  await page.locator("#check-types").click();
  await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#type-status")?.dataset.state), {}, { timeout: 120000 });
  timings.firstTypeCheck = Date.now() - started;
  assert.equal(await typeStatus().getAttribute("data-state"), "ready", `${await typeStatus().textContent()}\n${(await page.locator("#type-diagnostics button").allTextContents()).join("\n")}`);
  assert.match(await typeStatus().textContent(), /no problems/);
  await page.locator('#material-list li[data-material="concrete-wall"] .scene-choose').click(); await ready("concrete active for types");
  const concreteModule = await page.locator("#module").inputValue();
  const concreteSource = await page.locator("#code").inputValue();
  invalidDraft = true;
  await page.locator("#code").fill(concreteSource + "\nconst broken: Scalar = vec3(1, 1, 1);\n");
  await page.locator("#check-types").click();
  await page.waitForFunction(() => document.querySelector("#type-status")?.dataset.state === "error", {}, { timeout: 120000 });
  const typeFindings = await page.locator("#type-diagnostics button").allTextContents();
  assert.ok(typeFindings.some(text => text.startsWith(`${concreteModule}:`) && text.includes(" TS2322")),
    typeFindings.join("\n"));
  await page.locator("#code").fill(concreteSource); await ready("restored concrete");
  invalidDraft = false;

  // 8. Removing a model drops its meshes from every material.
  await rebuilt(() => page.getByRole("button", { name: "Remove model extra-two" }).click(), "removed model");
  assert.ok(!(await meshes()).some(id => id.startsWith("extra-two/")));
  assert.equal(errors.filter(error => !/Source could not be compiled|Material evaluation|MS_/.test(error)).length, 0, errors.join("\n"));
  void shown;
  console.log(`ItemSpec scene browser acceptance passed. Timings (ms, 128 px scene, includes the 64 px draft): ${JSON.stringify(timings)}`);
} finally {
  await browser?.close();
  server.close();
}
