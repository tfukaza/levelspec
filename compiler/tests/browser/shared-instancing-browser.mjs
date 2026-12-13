import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";

// Instanced meshes sharing one shader build on a real WebGPU device: each mesh still draws its own instances in its
// own colours, the second mesh of a shape adds no build, and matrices written in place or replaced draw where given.
const route = "/shared-instancing";
const fixture = { name: "shared-instancing", configureServer(server) {
  server.middlewares.use((request, response, next) => {
    if (request.url !== route) return next();
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><meta charset="utf-8"><script type="module" src="/tests/browser/fixtures/shared-instancing.ts"></script>');
  });
} };
const softwareOnlyArgs = ["--use-gl=angle", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader",
  "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--enable-blink-features=WebGPUDeveloperFeatures"];
const skipUnavailable = Symbol();
const errors = [];
const near = (found, expected, label) =>
  assert.ok(found.every((value, i) => Math.abs(value - expected[i]) <= 8), `${label}: found ${found}, expected ${expected}`);
const black = [0, 0, 0], red = [255, 0, 0], green = [0, 255, 0], blue = [0, 0, 255];
let browser, server;
try {
  // BROWSER_ARGS runs on a real GPU instead, as the repository's GPU runs do.
  browser = process.env.BROWSER_ARGS ? await launchBrowser({ webgpu: true })
    : await chromium.launch({ headless: true, executablePath: process.env.BROWSER_PATH, args: softwareOnlyArgs });
  const page = await browser.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (/not found on geometry|GPUValidationError/i.test(message.text())) errors.push(message.text()); });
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
  try { await page.waitForFunction(() => window.sharedInstancing, undefined, { timeout: 15_000 }); }
  catch (error) { throw Error(`Fixture did not start: ${errors.join("\n")}`, { cause: error }); }
  const receipt = await page.evaluate(() => window.sharedInstancing.run());
  console.log(JSON.stringify(receipt));
  assert.deepEqual(errors, []);
  assert.deepEqual(receipt.errors, [], "instance attributes bind");
  near(receipt.one[-2], red, "first mesh, instance 0"); near(receipt.one[-1], green, "first mesh, instance 1");
  near(receipt.one[0], black, "nothing before the second mesh");
  assert.ok(receipt.firstBuilds > 0, "the first mesh builds its shader");
  near(receipt.two[0], blue, "second mesh draws its own instance");
  near(receipt.two[-2], red, "first mesh unchanged"); near(receipt.two[-1], green, "first mesh unchanged");
  assert.equal(receipt.secondBuilds, 0, "the second mesh of the shape reuses the build");
  near(receipt.moved[2], blue, "a matrix written in place moves the instance"); near(receipt.moved[0], black, "and leaves its old place");
  near(receipt.replaced[1], green, "replaced attributes draw where given"); near(receipt.replaced[2], black, "and not where the old ones were");
  assert.equal(receipt.replacedBuilds, 0, "replacing attributes rebinds without a build");
  console.log("Shared instancing passed.");
} catch (error) {
  if (error !== skipUnavailable) throw error;
} finally {
  try { await browser?.close(); } finally { await server?.close(); }
}
