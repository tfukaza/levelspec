import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { libraryPath } from "../../tools/libraries.mjs";
import { nativeExecutable, studioExecutable } from "../../tools/native-executable.mjs";
import { checkBranchExports, checkTreeStudio, specimenAml } from "./tree-studio-browser.mjs";

const root = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
const fixture = await readFile(new URL("../studio/test-scene/painterly-planting.aml", import.meta.url), "utf8");
const entries = new Set([
  "@standard/grass/painted.grass.json",
  ...Array.from(fixture.matchAll(/<foliage\b[^>]*\bsrc="([^"]+)"/g), match => match[1]),
]);
for (const match of fixture.matchAll(/<object\b[^>]*\bsrc="([^"]+)"/g)) {
  const prefab = JSON.parse(await readFile(libraryPath(match[1]), "utf8"));
  for (const component of prefab.root.components ?? []) {
    if (component.type === "treespec.plant") entries.add(component.config.src);
  }
}

const generated = resolve("generated");
await mkdir(generated, { recursive: true });
const output = await mkdtemp(join(generated, "foliage-starters-"));
const studio = spawn(studioExecutable(), ["serve", "--ui", root, "--artifacts", output, "--port", "0"],
  { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
const stopped = once(studio, "exit");
let browser;
try {
  const origin = await Promise.race([
    (async () => {
      for await (const line of createInterface({ input: studio.stderr })) {
        const match = line.match(/Native Studio listening at (http:\/\/\S+)/);
        if (match) return match[1];
      }
      throw Error("Native Studio closed before reporting its address.");
    })(),
    stopped.then(([code]) => { throw Error(`Native Studio exited with status ${code}.`); }),
  ]);
  browser = await launchBrowser();
  await checkTreeStudio(browser, origin);
  const specimenPath = join(output, "specimen.aml");
  await writeFile(specimenPath, specimenAml);
  await checkBranchExports(async source => {
    await writeFile(join(output, "tree.tree.json"), source);
    const { stdout } = await promisify(execFile)(nativeExecutable("levelspec-compiler"), ["glb", specimenPath, "--textures", "png"],
      { encoding: "buffer", maxBuffer: 16 << 20, windowsHide: true });
    return stdout;
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(new URL("native.html", origin).href);
  const picker = page.getByRole("combobox", { name: "Foliage starter" });
  const status = page.locator("#status");
  for (const key of entries) {
    const { id, kind } = JSON.parse(await readFile(libraryPath(key), "utf8"));
    const [response] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith("/scene") && response.request().method() === "POST",
        { timeout: 120_000 }).catch(error => { throw Error(`${key}: ${error.message}`); }),
      picker.selectOption(key),
    ]);
    assert.equal(response.request().headers()["x-input"], kind, key);
    if (kind === "tree") {
      const rules = Object.values(response.request().postDataJSON().growth.rules);
      assert.ok(rules.every(rule => rule.arrangement.kind === "angles"), key);
    }
    assert.equal(response.ok(), true, key);
    await page.waitForFunction(name => {
      const status = document.querySelector("#status");
      return status.dataset.state === "error" ||
        (status.dataset.state === "ready" && document.querySelector("#title").textContent === name);
    }, id);
    assert.equal(await status.getAttribute("data-state"), "ready", await page.locator("#diagnostics").textContent());
    assert.match(await status.textContent(), /\b[1-9]\d* batches?\b/, key);
  }

  const [, download] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith("/glb") && response.request().method() === "POST",
      { timeout: 120_000 }).then(async response => {
      assert.equal(response.ok(), true, response.ok() ? undefined : await response.text());
    }),
    page.waitForEvent("download", { timeout: 120_000 }),
    page.getByRole("button", { name: "Export GLB" }).click(),
  ]);
  const file = await open(await download.path());
  try {
    const header = Buffer.alloc(4);
    await file.read(header);
    assert.equal(header.toString("ascii"), "glTF");
  } finally { await file.close(); }
  const source = join(output, "tussock.aml");
  await writeFile(source, `
<architecture version="1" id="tussock-ao" validation="premap" theme="standard-painterly">
  <box id="ground" position="-1 -1 -0.2" width="2" depth="2" height="0.2"/>
  <foliage id="tussock" src="@standard/trees/painterly/oatgrass-tussock.tree.json" position="0 0 0"/>
</architecture>`);
  const { stdout: glb } = await promisify(execFile)(nativeExecutable("levelspec-compiler"),
    ["glb", source, "--textures", "png"], { encoding: "buffer", maxBuffer: 8 << 20, windowsHide: true });
  await writeFile(join(output, "tussock.glb"), glb);
  const view = new URL("native.html", origin);
  view.search = new URLSearchParams({ gltf: "/artifacts/tussock.glb", renderer: "webgl", ao: "on", gpuprobe: "",
    camera: "0.1,-1.2,0.6", target: "0,0,0.25", warmup: "off", "wind-time": "0" }).toString();
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  const openPublished = async () => {
    await page.goto(view.href);
    await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status").dataset.state));
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    await waitForFrames(page);
  };
  await openPublished();
  const depthDraws = await page.evaluate(async () => {
    const { renderer, render, settle } = window.__worldSpecView;
    const draw = renderer.renderBufferDirect;
    const seen = { blend: 0, solid: 0 };
    renderer.renderBufferDirect = function (...args) {
      const [, , , material, object] = args;
      if (object.name.includes("foundation") && renderer.getRenderTarget()?.depthTexture) {
        if (material.transparent && !material.depthWrite) seen.blend++;
        else seen.solid++;
      }
      return draw.apply(this, args);
    };
    try { render(); await settle?.(); } finally { renderer.renderBufferDirect = draw; }
    return seen;
  });
  assert.ok(depthDraws.blend > 0, "the soft foundation contributes coverage to the WebGL occlusion pass");
  assert.equal(depthDraws.solid, 0, "brush quads must never enter the occlusion depth as solid geometry");
  const joins = await page.evaluate(() => {
    const meshes = { fans: undefined, strands: undefined };
    window.__worldSpecView.scene.traverse(object => {
      for (const name of Object.keys(meshes)) {
        if (object.visible && object.isMesh && object.name.includes(name) && !meshes[name]) meshes[name] = object;
      }
    });
    const keysAtJoin = mesh => {
      const bend = mesh.geometry.getAttribute("_wind_bend");
      const pivot = mesh.geometry.getAttribute("_wind_pivot");
      const phase = mesh.geometry.getAttribute("_wind_phase");
      const keys = [];
      for (let i = 0; i < bend.count; i++) {
        if (bend.getX(i) !== 0.0625) continue;
        keys.push([pivot.getX(i), pivot.getY(i), pivot.getZ(i), phase.getX(i)].join(","));
      }
      return keys;
    };
    const fans = new Set(keysAtJoin(meshes.fans));
    const strands = new Set(keysAtJoin(meshes.strands));
    return { total: strands.size, matched: [...strands].filter(key => fans.has(key)).length };
  });
  assert.ok(joins.total > 0 && joins.matched === joins.total, "exported strands share their fan's wind at each join");

  const still = async () => PNG.sync.read(await page.locator("#viewport canvas").screenshot());
  const first = await still();
  view.searchParams.set("wind-time", "2");
  await openPublished();
  const second = await still();
  assert.deepEqual([first.width, first.height], [second.width, second.height]);
  let changed = 0;
  for (let i = 0; i < first.data.length; i += 4) {
    const difference = Math.abs(first.data[i] - second.data[i])
      + Math.abs(first.data[i + 1] - second.data[i + 1]) + Math.abs(first.data[i + 2] - second.data[i + 2]);
    changed += Number(difference > 24);
  }
  assert.ok(changed > 100, `the visible foliage moves with the published wind clock (${changed} pixels)`);
  assert.deepEqual(errors, []);
  console.log(`Opened ${entries.size} foliage starters and verified tussock export, wind, and WebGL occlusion coverage.`);
} finally {
  await browser?.close();
  studio.kill();
  await stopped;
  await rm(output, { recursive: true, force: true });
}
