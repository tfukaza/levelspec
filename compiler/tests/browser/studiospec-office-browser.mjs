import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { build, preview } from "vite";
import { officeStarter } from "../../plugins/buildings/office-starter.ts";
import { buildNarrowStepped } from "../../plugins/buildings/narrow-stepped.ts";
import { buildFramedWindow } from "../../plugins/buildings/framed-window.ts";
import { publishModelLibrary } from "../../tools/publish-model-library.mjs";
import { isShaderFailure, launchBrowser, testContext } from "../../tools/browser.mjs";

const evidence = resolve("generated/studiospec-office");
await mkdir(evidence, { recursive: true });
const outDir = await mkdtemp(resolve(evidence, "run-"));
const root = resolve("editor"), base = "/construction-game/";
await build({ configFile: false, resolve: { dedupe: ["three"] }, root, base, publicDir: false, plugins: [officeStarter()], logLevel: "error",
  build: { outDir, rollupOptions: { input: resolve(root, "office.html") } } });
const library = join(outDir, "tower");
await mkdir(library);
const towerFile = join(library, "tower.prefab.json");
await writeFile(towerFile, JSON.stringify(buildNarrowStepped({
  parameters: {floors: 8}, context: {}, seed: 0, signal: new AbortController().signal,
})));
const cli = process.env.STUDIO_CLI ?? (process.env.CARGO_TARGET_DIR && join(process.env.CARGO_TARGET_DIR, "release",
  process.platform === "win32" ? "superspec-studio.exe" : "superspec-studio"));
await publishModelLibrary(towerFile, library, cli);
const framedLibrary = join(outDir, "framed");
await mkdir(framedLibrary);
const stockOffice = join(framedLibrary, "stock.prefab.json"), tallOffice = join(framedLibrary, "tall.prefab.json");
for (const [file, floors] of [[stockOffice, 4], [tallOffice, 5]]) {
  await writeFile(file, JSON.stringify(buildFramedWindow({
    parameters: {floors}, context: {}, seed: 0, signal: new AbortController().signal,
  })));
}
await publishModelLibrary(stockOffice, framedLibrary, cli, [tallOffice]);
const server = await preview({ configFile: false, resolve: { dedupe: ["three"] }, root, base, build: { outDir }, logLevel: "error",
  preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await launchBrowser();
  const context = await testContext(browser, { viewport: { width: 960, height: 720 } });
  const page = await context.newPage();
  const requests = [], errors = [];
  page.on("request", request => requests.push(new URL(request.url()).pathname));
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", m => { if (isShaderFailure(m.text())) errors.push(m.text()); });
  const url = `http://127.0.0.1:${server.httpServer.address().port}${base}office.html`;
  await page.goto(url);
  await page.waitForFunction(() => !document.querySelector("#edit").disabled);
  assert(requests.some(path => path.endsWith("starters/framed-office.prefab.json")));
  const generator = /\/assets\/framed-office-[^/]+\.js$/;
  assert(!requests.some(path => generator.test(path) || /\.wasm$/.test(path)));
  await page.locator("canvas").screenshot({ path: resolve(outDir, "published.png") });
  await page.getByRole("button", { name: "Edit building" }).click();
  await page.locator("#width").fill("15.79");
  await page.locator("#floors").fill("5");
  await page.getByRole("button", { name: "Apply" }).click();
  await page.waitForFunction(() => document.querySelector("#status").value.includes("collision updated"));
  assert(requests.some(path => generator.test(path)), "Edit must fetch the construction plugin");
  await page.locator("canvas").screenshot({ path: resolve(outDir, "resized.png") });
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download prefab" }).click();
  const artifact = JSON.parse(await readFile(await (await downloaded).path(), "utf8"));
  assert.equal(artifact.root.children.find(n => n.id === "east").transform.position[0], 8.59);
  requests.length = 0;
  await page.goto(url + "?library=./tower/model-library.json&kit=narrow-stepped");
  await page.waitForFunction(() => !document.querySelector("#edit").disabled);
  assert.equal(requests.filter(path => path.endsWith(".glb")).length, 16, "each stock kit prototype is fetched once");
  const narrowGenerator = /\/assets\/narrow-stepped-[^/]+\.js$/;
  assert(!requests.some(path => narrowGenerator.test(path) || /\.wasm$/.test(path)));
  await page.locator("canvas").screenshot({ path: resolve(outDir, "stock-tower.png") });
  await page.getByRole("button", { name: "Edit building" }).click();
  await page.locator("#floors").fill("11");
  await page.getByRole("button", { name: "Apply" }).click();
  await page.waitForFunction(() => document.querySelector("#status").value.includes("collision updated"));
  assert(requests.some(path => narrowGenerator.test(path)));
  assert.equal(requests.filter(path => path.endsWith(".glb")).length, 16, "a height edit reuses every model");
  await page.locator("canvas").screenshot({ path: resolve(outDir, "resized-tower.png") });
  requests.length = 0;
  await page.goto(url + "?library=./framed/model-library.json&kit=framed-window");
  await page.waitForFunction(() => !document.querySelector("#edit").disabled, undefined, {timeout: 120000});
  const stockTemplates = requests.filter(path => path.endsWith(".glb")).length;
  const framedGenerator = /\/assets\/framed-window-[^/]+\.js$/;
  assert(stockTemplates > 20 && !requests.some(path => framedGenerator.test(path)));
  await page.locator("canvas").screenshot({ path: resolve(outDir, "catalog-office.png") });
  await page.getByRole("button", { name: "Edit building" }).click();
  await page.locator("#floors").fill("5");
  await page.getByRole("button", { name: "Apply" }).click();
  await page.waitForFunction(() => document.querySelector("#status").value.includes("collision updated"));
  assert(requests.some(path => framedGenerator.test(path)));
  assert.equal(requests.filter(path => path.endsWith(".glb")).length, stockTemplates + 1,
    "only the five-floor terminal shell changes geometry when a course is added");
  assert.deepEqual(errors, []);
  console.log("Published and regenerated office passed on a static subdirectory host.", outDir);
} finally { await browser?.close(); await server.close(); }
