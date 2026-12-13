import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";

// Stacked textures on a real WebGPU device: each layer of a stacked data texture and of a stacked compressed texture
// samples its own texels, and each level of a compressed layer its own level.
const route = "/texture-stacks";
const fixture = { name: "texture-stacks", configureServer(server) {
  server.middlewares.use((request, response, next) => {
    if (request.url !== route) return next();
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><meta charset="utf-8"><script type="module" src="/tests/browser/fixtures/texture-stacks.ts"></script>');
  });
} };
const softwareOnlyArgs = ["--use-gl=angle", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader",
  "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--enable-blink-features=WebGPUDeveloperFeatures"];
const skipUnavailable = Symbol();
const errors = [];
const near = (found, expected, label) =>
  assert.ok(found.every((value, i) => Math.abs(value - expected[i]) <= 8), `${label}: found ${found}, expected ${expected}`);
let browser, server;
try {
  // BROWSER_ARGS runs on a real GPU instead, as the repository's GPU runs do.
  browser = process.env.BROWSER_ARGS ? await launchBrowser({ webgpu: true })
    : await chromium.launch({ headless: true, executablePath: process.env.BROWSER_PATH, args: softwareOnlyArgs });
  const page = await browser.newPage();
  page.on("pageerror", error => errors.push(error.message));
  server = await createServer({ root: resolve("."), configFile: false, resolve: { dedupe: ["three"] }, plugins: [fixture],
    optimizeDeps: { noDiscovery: true, include: ["three", "three/webgpu", "three/tsl"] }, server: { host: "127.0.0.1", port: 0, watch: null } });
  await server.listen();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${route}`);
  const available = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter() ?? await navigator.gpu?.requestAdapter({ forceFallbackAdapter: true })));
  if (!available) {
    const message = "No WebGPU adapter.";
    if (process.argv.includes("--allow-missing-software-adapter")) { console.warn(message); throw skipUnavailable; }
    throw Error(message);
  }
  try { await page.waitForFunction(() => window.textureStacks, undefined, { timeout: 15_000 }); }
  catch (error) { throw Error(`Fixture did not start: ${errors.join("\n")}`, { cause: error }); }
  const receipt = await page.evaluate(() => window.textureStacks.run());
  console.log(JSON.stringify(receipt));
  assert.deepEqual(errors, []);
  assert.deepEqual(receipt.errors, [], "the stacked textures upload and bind");
  near(receipt.dataLayers[0], [255, 0, 0], "data layer 0");
  near(receipt.dataLayers[1], [0, 0, 255], "data layer 1");
  if (receipt.compressedLayers) {
    near(receipt.compressedLayers[0], [255, 0, 0], "compressed layer 0");
    near(receipt.compressedLayers[1], [0, 0, 255], "compressed layer 1");
    near(receipt.compressedLevels[0], [0, 255, 0], "compressed layer 0, level 1");
    near(receipt.compressedLevels[1], [255, 255, 0], "compressed layer 1, level 1");
  } else console.warn("The adapter has no BC compression: compressed stacks were not sampled.");
  console.log("Texture stacks passed.");
} catch (error) {
  if (error !== skipUnavailable) throw error;
} finally {
  try { await browser?.close(); } finally { await server?.close(); }
}
