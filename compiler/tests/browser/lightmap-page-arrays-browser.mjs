// A merged receiver whose light coordinates carry the page reads page arrays, and must light
// each of its triangles as a receiver of that page alone would, under a sun its baked masks shade too,
// and a material table over such a receiver must draw each member as its own group does. Real WebGPU on SwiftShader.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { createServer } from "vite";
import { isShaderFailure } from "../../tools/browser.mjs";

const fixturePage = '<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>' +
  '<script type="module" src="/tests/browser/fixtures/lightmap-page-arrays.ts"></script>';
const fixture = { name: "lightmap-page-arrays", configureServer(server) {
  server.middlewares.use((request, response, next) => {
    if (request.url !== "/lightmap-page-arrays") return next();
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(fixturePage);
  });
} };
const root = resolve("generated/lightmap-page-arrays");
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, "run-"));
const args = process.argv.includes("--hardware") ? ["--enable-unsafe-webgpu", "--use-angle=d3d11", "--ignore-gpu-blocklist"] : ["--use-gl=angle", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader",
  "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--enable-blink-features=WebGPUDeveloperFeatures"];

function difference(expected, actual) {
  let channels = 0, notable = 0;
  for (let i = 0; i < expected.data.length; i += 4) {
    let peak = 0;
    for (let channel = 0; channel < 3; channel++) {
      const delta = Math.abs(expected.data[i + channel] - actual.data[i + channel]);
      channels += delta; peak = Math.max(peak, delta);
    }
    if (peak >= 12) notable++;
  }
  const pixels = expected.width * expected.height;
  return { meanChannel: channels / (pixels * 3), largeDeltaFraction: notable / pixels };
}

/** Mean of one channel over a box given in fractions of the image. */
function mean(image, [x0, y0, x1, y1], channel) {
  let sum = 0, count = 0;
  for (let y = Math.floor(y0 * image.height); y < Math.floor(y1 * image.height); y++)
    for (let x = Math.floor(x0 * image.width); x < Math.floor(x1 * image.width); x++) { sum += image.data[(y * image.width + x) * 4 + channel]; count++; }
  return sum / count;
}

// --hardware runs on the default adapter, for hosts without SwiftShader WebGPU.
const hardware = process.argv.includes("--hardware");
let browser, server;
const errors = [];
const skipUnavailableSoftware = Symbol();
try {
  // The bundled headless shell on Windows offers no SwiftShader WebGPU adapter; installed Chrome does.
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_PATH, args,
    ...(!process.env.BROWSER_PATH && process.platform === "win32" ? { channel: "chrome" } : {}) });
  const page = await browser.newPage({ viewport: { width: 384, height: 192 }, deviceScaleFactor: 1 });
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    const text = message.text();
    if (isShaderFailure(text) || /GPUValidationError|uncaptured WebGPU|spans lightmap page classes|could not share texture arrays/i.test(text)) errors.push(text);
  });
  server = await createServer({ configFile: false, resolve: { dedupe: ["three"] }, plugins: [fixture],
    optimizeDeps: { noDiscovery: true, include: ["three", "three/webgpu", "three/tsl"] },
    server: { host: "127.0.0.1", port: 0, watch: null } });
  await server.listen();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/lightmap-page-arrays`);
  try { await page.waitForFunction(() => window.lightmapPageArrays, undefined, { timeout: 15_000 }); }
  catch (error) { throw Error(`Fixture did not start: ${errors.join("\n")}`, { cause: error }); }
  const diffs = {};
  // Hosts without SwiftShader WebGPU may skip when asked; --hardware still verifies there.
  if (!hardware && process.argv.includes("--allow-missing-software-adapter")) {
    const available = await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter({ forceFallbackAdapter: true }))?.info.isFallbackAdapter);
    if (!available) {
      console.warn("No SwiftShader WebGPU adapter; skipped. Run with --hardware to verify on this host.");
      throw skipUnavailableSoftware;
    }
  }
  for (const [cubic, sun] of [[false, false], [true, false], [false, true]]) {
    const images = {}, mode = `${cubic ? "cubic" : "linear"}${sun ? "-sun" : ""}`;
    for (const paged of [false, true]) {
      const { adapter } = await page.evaluate(options => window.lightmapPageArrays.draw(options), { paged, cubic, hardware, sun });
      if (!hardware) assert.equal(adapter.isFallbackAdapter, true);
      const screenshot = await page.locator("canvas").screenshot();
      await writeFile(join(output, `${mode}-${paged ? "paged" : "single"}.png`), screenshot);
      images[paged] = PNG.sync.read(screenshot);
    }
    const single = images[false], paged = images[true];
    if (sun) {
      // The reference shows the masks: page 2's masked half is darker than its open half at equal u.
      assert.ok(mean(single, [.3, .6, .4, .75], 1) > mean(single, [.3, .25, .4, .4], 1) + 20, "page 2's mask shades the sun");
    } else {
      // The reference itself shows both pages: the left page brightens to the right, the right page upwards,
      // and their chroma differs.
      assert.ok(mean(single, [.35, .25, .45, .75], 1) > mean(single, [.1, .25, .2, .75], 1) + 20, "left page brightens along u");
      assert.ok(mean(single, [.6, .1, .9, .2], 1) > mean(single, [.6, .8, .9, .9], 1) + 20, "right page brightens along v");
    }
    diffs[mode] = difference(single, paged);
  }
  // A table draws each member as its group did: its own colour, metalness and roughness under the same light.
  for (const sun of [false, true]) {
    const images = {}, mode = `table${sun ? "-sun" : ""}`;
    for (const table of [false, true]) {
      await page.evaluate(options => window.lightmapPageArrays.draw(options), { paged: true, cubic: false, hardware, sun, members: true, table });
      const screenshot = await page.locator("canvas").screenshot();
      await writeFile(join(output, `${mode}-${table ? "table" : "groups"}.png`), screenshot);
      images[table] = PNG.sync.read(screenshot);
    }
    diffs[mode] = difference(images[false], images[true]);
  }
  await writeFile(join(output, "receipt.json"), JSON.stringify({ diffs, errors }, null, 2) + "\n");
  assert.deepEqual(errors, []);
  for (const [mode, diff] of Object.entries(diffs))
    assert.ok(diff.meanChannel < 1 && diff.largeDeltaFraction < .005, `${mode} page arrays changed the lit image ${JSON.stringify(diff)}`);
  console.log(`Lightmap page arrays match single-page receivers. Evidence in ${output}`);
} catch (error) {
  if (error !== skipUnavailableSoftware) throw error;
} finally {
  try { await browser?.close(); } finally { await server?.close(); }
}
