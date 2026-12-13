import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";

// The static table's compute pass on a real WebGPU device: every chain's level matches the CPU's
// `selectAuthoredLod` along a camera path, hysteresis included, material chains at the material height, and each kind
// gathers exactly the rows its chains show inside the view, a material level's row only while both its chains show it.
const route = "/static-table";
const fixture = { name: "static-table", configureServer(server) {
  server.middlewares.use((request, response, next) => {
    if (request.url !== route) return next();
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><meta charset="utf-8"><script type="module" src="/tests/browser/fixtures/static-table.ts"></script>');
  });
} };
const softwareOnlyArgs = ["--use-gl=angle", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader",
  "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--enable-blink-features=WebGPUDeveloperFeatures"];
const skipUnavailable = Symbol();
const errors = [];
let browser, server;
try {
  // BROWSER_ARGS runs on a real GPU instead, as the repository's GPU runs do.
  browser = process.env.BROWSER_ARGS ? await launchBrowser({ webgpu: true })
    : await chromium.launch({ headless: true, executablePath: process.env.BROWSER_PATH, args: softwareOnlyArgs });
  const page = await browser.newPage();
  page.on("pageerror", error => errors.push(error.message));
  server = await createServer({ root: resolve("."), configFile: false, resolve: { dedupe: ["three"] }, plugins: [fixture],
    optimizeDeps: { noDiscovery: true, include: ["three"] }, server: { host: "127.0.0.1", port: 0, watch: null } });
  await server.listen();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${route}`);
  const available = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter() ?? await navigator.gpu?.requestAdapter({ forceFallbackAdapter: true })));
  if (!available) {
    const message = "No WebGPU adapter.";
    if (process.argv.includes("--allow-missing-software-adapter")) { console.warn(message); throw skipUnavailable; }
    throw Error(message);
  }
  try { await page.waitForFunction(() => window.staticTable, undefined, { timeout: 15_000 }); }
  catch (error) { throw Error(`Fixture did not start: ${errors.join("\n")}`, { cause: error }); }
  const receipt = await page.evaluate(() => window.staticTable.run());
  console.log(JSON.stringify(receipt));
  assert.deepEqual(errors, []);
  assert.deepEqual(receipt.errors, [], "the table's shaders and bindings are valid");
  // Coverage is computed in 32-bit floats on the GPU: a box sitting on a threshold may land on the other side.
  assert.ok(receipt.levelMismatches <= receipt.levelChecks * .005,
    `levels match the CPU's selection (${receipt.levelMismatches} of ${receipt.levelChecks} differ)`);
  assert.ok(Object.keys(receipt.shownLevels).length >= 3, `the path shows several levels ${JSON.stringify(receipt.shownLevels)}`);
  assert.deepEqual(receipt.gatherMismatches, [], "each kind gathers exactly the rows shown in view");
  assert.ok(receipt.materialChains > 0 && receipt.materialLevelsShown >= 2,
    `material chains choose several levels at their own height (${receipt.materialLevelsShown} of ${receipt.materialChains})`);
  console.log("Static table passed.");
} catch (error) {
  if (error !== skipUnavailable) throw error;
} finally {
  try { await browser?.close(); } finally { await server?.close(); }
}
