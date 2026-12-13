import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { build, preview } from "vite";
import { PNG } from "pngjs";
import { isShaderFailure, launchBrowser, testContext } from "../../tools/browser.mjs";
import { nativeExecutable } from "../../tools/native-executable.mjs";
import { publishDrawGroups } from "../../tools/world-delivery/draw-groups.mjs";
import { readCityEntry } from "../../tools/world-delivery/city-data-textures.mjs";

function changedPixels(before, after) {
  assert.equal(before.width, after.width);
  assert.equal(before.height, after.height);
  let count = 0;
  for (let i = 0; i < before.data.length; i += 4) {
    if ([0, 1, 2].some(channel => Math.abs(after.data[i + channel] - before.data[i + channel]) > 12)) count++;
  }
  return count;
}

const { values } = parseArgs({ options: { delivery: { type: "string" } } });
const evidence = resolve("generated/studiospec-gate");
await mkdir(evidence, { recursive: true });
const out = await mkdtemp(resolve(evidence, "run-"));
const root = resolve("editor");
const base = "/studio-test/";
await build({ configFile: false, resolve: { dedupe: ["three"] }, root, base, logLevel: "error", publicDir: false,
  build: { outDir: out, rollupOptions: { input: [resolve(root, "play.html"), resolve(root, "gate-game.html")] } } });
const delivered = resolve(out, "map");
const cli = nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
async function bake(fixture, destination) {
  await promisify(execFile)(cli, ["bake", `crates/engine/src/studiospec/fixtures/${fixture}.aml`, "--game",
    "--resolution", "128", "--probes", "3", "--reflections", "32", "--out", destination, "--json"],
    { windowsHide: true, timeout: 120000 }).catch(error => { throw Error(error.stdout || error.stderr || error.message); });
}
if (values.delivery) {
  await cp(resolve(values.delivery), delivered, { recursive: true });
} else {
  await bake("gates", delivered);
}
const signs = resolve(out, "signs");
await bake("signs", signs);
const signGame = JSON.parse(await readFile(resolve(signs, "game.json")));
const emptyCollision = readCityEntry(await readFile(resolve(signs, signGame.collision)));
assert.equal(emptyCollision.tail.length, 0);
assert.equal(emptyCollision.json.extras.superspec.purpose, "collision");
assert.equal(emptyCollision.json.meshes, undefined);
await publishDrawGroups(resolve(signs, signGame.visual));
const signTier = readCityEntry(await readFile(resolve(signs, signGame.visual))).json;
for (const id of ["east", "west"]) {
  assert.ok(signTier.nodes.some(n => n.extras?.dynamic && n.extras.objectId === id + "/__root/leaf/panel/face"),
    `Tier lost imported sign owner ${id}`);
}
const game = JSON.parse(await readFile(resolve(delivered, "game.json")));
const grouped = await publishDrawGroups(resolve(delivered, game.visual));
assert.ok(grouped.planned || grouped.existing, "The baked gate fixture must exercise the draw plan");
assert.deepEqual(game.gameObjects.placements.map(placement => placement.id).sort(), ["east", "west"]);
const collision = readCityEntry(await readFile(resolve(delivered, game.collision))).json;
const owners = collision.nodes.flatMap(node => node.extras?.objectId ?? []);
for (const gate of ["west", "east"]) {
  assert.ok(owners.includes(gate + "/__root/posts/0"), `Missing baked ${gate} gate post`);
  assert.ok(!owners.some(id => id.startsWith(gate + "/__root/leaf/")), `Duplicate static ${gate} leaf collider`);
}
const server = await preview({ configFile: false, resolve: { dedupe: ["three"] }, root, base, build: { outDir: out },
  preview: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
let browser;
try {
  browser = await launchBrowser();
  const context = await testContext(browser, { viewport: { width: 800, height: 620 } });
  const page = await context.newPage();
  const errors = [], requests = new Set();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (isShaderFailure(message.text())) errors.push(message.text()); });
  page.on("request", request => requests.add(new URL(request.url()).pathname));
  async function state(id, expected) {
    await page.waitForFunction(([id, expected]) => {
      const status = document.querySelector("#status")?.value;
      if (status && status !== "Loading scene…") throw Error(status);
      return document.querySelector(`[data-gate-state="${id}"]`)?.value === expected;
    }, [id, expected]);
  }
  const url = `http://127.0.0.1:${server.httpServer.address().port}${base}`;
  await page.goto(url + "play.html");
  await state("east", "closed · passage blocked");
  await page.locator("#yaw").focus();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.getByRole("button", { name: "Open west gate" }).click();
  await state("west", "open · passage clear");
  await state("east", "closed · passage blocked");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await state("west", "closed · passage blocked");
  assert.equal(await page.locator("#yaw").inputValue(), "5");
  await page.getByRole("link", { name: "Open game" }).click();
  await state("east", "closed · passage blocked");
  const canvas = page.locator("canvas");
  const closed = PNG.sync.read(await canvas.screenshot({ path: resolve(out, "closed.png") }));
  await page.getByRole("button", { name: "Open east gate" }).click();
  await state("east", "open · passage clear");
  await state("west", "closed · passage blocked");
  const opened = PNG.sync.read(await canvas.screenshot({ path: resolve(out, "open.png") }));
  assert.ok(changedPixels(closed, opened) > 500, "Opening the gate did not change its rendered pose");
  await page.getByRole("button", { name: "Close east gate" }).click();
  await state("east", "closed · passage blocked");
  await page.goto(url + "gate-game.html?game=map/game.json");
  await state("east", "closed · passage blocked");
  assert.ok(Number(await page.locator("#viewport").getAttribute("data-replaced-draws")) >= 24);
  const publishedRest = PNG.sync.read(await canvas.screenshot());
  await page.getByRole("button", { name: "Open east gate" }).click();
  await state("east", "open · passage clear");
  await state("west", "closed · passage blocked");
  const publishedOpen = PNG.sync.read(await canvas.screenshot({ path: resolve(out, "published.png") }));
  assert.ok(changedPixels(publishedRest, publishedOpen) > 500, "Published gate did not move on screen");
  assert.ok([...requests].some(path => path.endsWith("/map/" + game.visual)));
  await page.goto(url + "gate-game.html?game=signs/game.json");
  await state("east", "closed · passage blocked");
  const signRest = PNG.sync.read(await canvas.screenshot());
  await page.getByRole("button", { name: "Open east gate" }).click();
  await state("east", "open · passage clear");
  await state("west", "closed · passage blocked");
  const signOpen = PNG.sync.read(await canvas.screenshot({ path: resolve(out, "published-sign.png") }));
  assert.ok(changedPixels(signRest, signOpen) > 350, "Imported GLB sign did not turn on screen");
  assert.deepEqual([...requests].filter(path => /compiler|building-generator|superspec_wasm/.test(path)), []);
  assert.deepEqual(errors, []);
  console.log("Studio Play and the packaged game passed gate rendering and collision checks.", out);
} finally {
  await browser?.close();
  await server.close();
}
