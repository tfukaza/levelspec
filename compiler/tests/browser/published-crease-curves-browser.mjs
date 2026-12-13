import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { createServer } from "vite";
import { isShaderFailure } from "../../tools/browser.mjs";

// A mesh's `_CREASE` corner distances drive the edge glint's curve arguments in a real WebGPU
// frame: the glint follows each material's own table, and a mesh without the signal has none.
const route = "/published-crease-curves";
const fixture = { name: "published-crease-curves", configureServer(server) {
  server.middlewares.use((request, response, next) => {
    if (request.url !== route) return next();
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><meta charset="utf-8"><style>body{margin:0}canvas{display:block}</style>' +
      '<script type="module" src="/tests/browser/fixtures/published-crease-curves.ts"></script>');
  });
} };
const root = resolve("generated/published-crease-curves");
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, "run-"));
const softwareOnlyArgs = ["--use-gl=angle", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader",
  "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--enable-blink-features=WebGPUDeveloperFeatures"];
const skipUnavailableSoftware = Symbol();
const errors = [];
let browser, server;
try {
  // BROWSER_ARGS renders on a real GPU instead, as the repository's GPU runs do.
  const hardwareArgs = (process.env.BROWSER_ARGS ?? "").split(" ").filter(Boolean);
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_PATH,
    args: hardwareArgs.length ? hardwareArgs : softwareOnlyArgs });
  const page = await browser.newPage({ viewport: { width: 480, height: 200 }, deviceScaleFactor: 1 });
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (isShaderFailure(message.text()) || /(?:GPUValidationError|uncaptured WebGPU|share a shader but not)/i.test(message.text())) errors.push(message.text());
  });
  const preflight = "http://127.0.0.1:7563/published-crease-curves-preflight";
  await page.route(preflight, r => r.fulfill({ contentType: "text/html", body: "<title>SwiftShader preflight</title>" }));
  await page.goto(preflight);
  const software = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter({ forceFallbackAdapter: true });
    return !!adapter?.info.isFallbackAdapter && /swiftshader/i.test(JSON.stringify([adapter.info.vendor, adapter.info.architecture, adapter.info.device, adapter.info.description]));
  });
  if (!software && !hardwareArgs.length) {
    const message = "No verified SwiftShader WebGPU adapter.";
    if (process.argv.includes("--allow-missing-software-adapter")) { console.warn(message); throw skipUnavailableSoftware; }
    throw Error(message);
  }
  server = await createServer({ configFile: false, resolve: { dedupe: ["three"] }, plugins: [fixture],
    optimizeDeps: { noDiscovery: true, include: ["three", "three/webgpu", "three/tsl"] },
    server: { host: "127.0.0.1", port: 0, watch: null },
  });
  await server.listen();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}${route}`);
  try { await page.waitForFunction(() => window.publishedCreaseCurves, undefined, { timeout: 15_000 }); }
  catch (error) { throw Error(`Fixture did not start: ${errors.join("\n")}`, { cause: error }); }
  const receipt = await page.evaluate(() => window.publishedCreaseCurves.run());
  const screenshot = await page.locator("canvas").screenshot();
  await writeFile(join(output, "frame.png"), screenshot);
  const image = PNG.sync.read(screenshot);
  const luma = ([x, y]) => {
    let sum = 0;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const i = ((y + dy) * image.width + x + dx) * 4;
      sum += image.data[i] + image.data[i + 1] + image.data[i + 2];
    }
    return sum / 75;
  };
  const light = Object.fromEntries(Object.entries(receipt.samples).map(([name, points]) =>
    [name, Object.fromEntries(Object.entries(points).map(([where, point]) => [where, luma(point)]))]));
  await writeFile(join(output, "receipt.json"), JSON.stringify({ ...receipt, light, errors }, null, 2) + "\n");
  console.log(JSON.stringify(light));
  assert.deepEqual(errors, []);
  assert.ok(receipt.attributes.falling.includes(receipt.creaseAttribute), `the loader keeps _CREASE as ${receipt.creaseAttribute}: ${receipt.attributes.falling}`);
  assert.ok(!receipt.attributes.plain.includes(receipt.creaseAttribute));
  const { falling, rising, plain } = light;
  const clear = 12;
  assert.ok(plain.middle > 8, "the squares are lit");
  assert.ok(falling.edge > falling.middle + clear, `a crease is brighter than the middle of its face ${JSON.stringify(falling)}`);
  assert.ok(falling.edge > falling.half && falling.half > falling.middle + clear / 3, `the glint fades along the table ${JSON.stringify(falling)}`);
  assert.ok(Math.abs(plain.edge - plain.middle) < clear / 4 && Math.abs(plain.half - plain.middle) < clear / 4,
    `a mesh without the signal has no glint ${JSON.stringify(plain)}`);
  assert.ok(Math.abs(plain.middle - falling.middle) < clear / 4, "and reads the far value, as the creased mesh does beyond the reach");
  assert.ok(rising.middle > rising.edge + clear, `the second material follows its own table ${JSON.stringify(rising)}`);
  assert.ok(receipt.sourcesShared, "one portable material serves the creased and the plain mesh");
  assert.equal(receipt.distinctMaterials, 3);
  assert.equal(receipt.programs.falling, receipt.programs.rising, "two tables share one shader");
  assert.notEqual(receipt.programs.falling, receipt.programs.plain, "a mesh without the signal has another");
  console.log(`Published crease curves passed. Evidence in ${output}`);
} catch (error) {
  if (error !== skipUnavailableSoftware) throw error;
} finally {
  try { await browser?.close(); } finally { await server?.close(); }
}
