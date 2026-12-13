import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import { createServer } from "vite";
import { isShaderFailure } from "../../tools/browser.mjs";

const fixturePage = '<!doctype html><meta charset="utf-8"><style>body{margin:0}</style>' +
  '<script type="module" src="/tests/browser/fixtures/published-shadow-batches.ts"></script>';
const fixture = { name: "published-shadow-batches-parity", configureServer(server) {
  server.middlewares.use((request, response, next) => {
    if (request.url !== "/published-shadow-batches-parity") return next();
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end(fixturePage);
  });
} };
const root = resolve("generated/published-shadow-batches-parity");
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, "run-"));
let server;
const softwareOnlyArgs = ["--use-gl=angle", "--use-angle=swiftshader", "--use-webgpu-adapter=swiftshader",
  "--enable-unsafe-swiftshader", "--enable-unsafe-webgpu", "--enable-blink-features=WebGPUDeveloperFeatures"];
const poses = [
  { name: "first", x: 3.45 },
  { name: "repeat", x: 3.45 },
  { name: "move", x: 4.15 },
  { name: "hidden", x: 4.15, hideMover: true },
  { name: "edited", x: 4.15, edit: true },
  { name: "no-actor-shadow", x: 4.15, actorShadow: false },
  { name: "no-cutout-shadow", x: 4.15, cutoutShadow: false },
];
const modes = [
  { name: "stock", batches: false, cache: false },
  { name: "batches", batches: true, cache: false },
  { name: "cached", batches: true, cache: true },
];
const lights = ["sun", "fixture"];

function difference(expected, actual) {
  assert.equal(actual.width, expected.width);
  assert.equal(actual.height, expected.height);
  let channels = 0, notable = 0;
  for (let i = 0; i < expected.data.length; i += 4) {
    let peak = 0;
    for (let channel = 0; channel < 3; channel++) {
      const delta = Math.abs(expected.data[i + channel] - actual.data[i + channel]);
      channels += delta;
      peak = Math.max(peak, delta);
    }
    if (peak >= 12) notable++;
  }
  const pixels = expected.width * expected.height;
  return { meanChannel: channels / (pixels * 3), largeDeltaFraction: notable / pixels, largeDeltaPixels: notable };
}

let browser;
const skipUnavailableSoftware = Symbol();
const errors = [];
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_PATH, args: softwareOnlyArgs });
  const page = await browser.newPage({ viewport: { width: 384, height: 288 }, deviceScaleFactor: 1 });
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (isShaderFailure(message.text()) || /(?:GPUValidationError|uncaptured WebGPU|copyTextureToTexture.*fail)/i.test(message.text())) errors.push(message.text());
  });
  const preflightUrl = "http://127.0.0.1:7563/published-shadow-adapter-preflight";
  await page.route(preflightUrl, route => route.fulfill({ contentType: "text/html", body: "<title>SwiftShader preflight</title>" }));
  await page.goto(preflightUrl);
  const adapterInfo = await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter({ forceFallbackAdapter: true });
    if (!adapter) return null;
    const { vendor, architecture, device, description, isFallbackAdapter } = adapter.info;
    return { vendor, architecture, device, description, isFallbackAdapter };
  });
  if (!adapterInfo?.isFallbackAdapter || !/swiftshader/i.test(JSON.stringify(adapterInfo))) {
    const cdp = await browser.newBrowserCDPSession();
    const { gpu } = await cdp.send("SystemInfo.getInfo");
    const status = { valid: false, browser: browser.version(), args: softwareOnlyArgs, adapter: adapterInfo, webgpu: gpu.featureStatus.webgpu };
    await writeFile(join(output, "receipt.json"), JSON.stringify(status, null, 2) + "\n");
    const message = `No verified SwiftShader WebGPU adapter. Evidence in ${output}.`;
    if (process.argv.includes("--allow-missing-software-adapter")) {
      console.warn(message);
      throw skipUnavailableSoftware;
    }
    throw Error(message);
  }
  server = await createServer({ configFile: false, resolve: { dedupe: ["three"] }, plugins: [fixture],
    optimizeDeps: { noDiscovery: true, include: ["three", "three/webgpu", "three/tsl"] },
    server: { host: "127.0.0.1", port: 0, watch: null },
  });
  await server.listen();
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  await page.goto(`${origin}/published-shadow-batches-parity`);
  try { await page.waitForFunction(() => window.publishedShadowBatchParity, undefined, { timeout: 15_000 }); } catch (error) { throw Error(`Fixture did not start: ${errors.join("\n")}`, { cause: error }); }
  const results = {};
  const images = {};
  const diffs = {};
  for (const { name, ...mode } of modes) {
    const adapter = await page.evaluate(mode => window.publishedShadowBatchParity.open(mode), mode);
    assert.equal(adapter.isFallbackAdapter, true);
    assert.match(JSON.stringify(adapter), /swiftshader/i);
    results[name] = { adapter, frames: {} };
    images[name] = {};
    for (const { name: poseName, ...pose } of poses) {
      const receipt = await page.evaluate(pose => window.publishedShadowBatchParity.draw(pose), pose);
      const screenshot = await page.locator("canvas").screenshot();
      images[name][poseName] = PNG.sync.read(screenshot);
      await writeFile(join(output, `${name}-${poseName}.png`), screenshot);
      results[name].frames[poseName] = receipt;
    }
    await page.evaluate(() => window.publishedShadowBatchParity.close());
  }
  for (const pose of poses) {
    diffs[pose.name] = Object.fromEntries(["batches", "cached"].map(mode => [mode, difference(images.stock[pose.name], images[mode][pose.name])]));
  }
  await writeFile(join(output, "receipt.json"), JSON.stringify({ results, diffs, errors }, null, 2) + "\n");
  assert.deepEqual(errors, []);
  for (const pose of poses) {
    for (const mode of modes) {
      const frame = results[mode.name].frames[pose.name];
      assert.ok(frame.visibility.world && frame.visibility.actor && frame.visibility.edited, `${mode.name}/${pose.name} restores camera visibility`);
      assert.equal(frame.visibility.mover, !pose.hideMover);
      for (const light of lights) {
        const count = frame.lights[light];
        assert.ok(count?.all > 0, `${mode.name}/${pose.name} must exercise ${light}`);
        assert.equal(count.actor, pose.actorShadow === false ? 0 : 1, `${mode.name}/${pose.name} live host caster for ${light}`);
        assert.equal(count.moving, pose.hideMover ? 0 : 1, `${mode.name}/${pose.name} live map caster for ${light}`);
      }
    }
    for (const [mode, diff] of Object.entries(diffs[pose.name])) {
      assert.ok(diff.meanChannel < .25 && diff.largeDeltaFraction < .005,
        `${mode}/${pose.name} changed the stock shadow image ${JSON.stringify(diff)}`);
    }
  }
  for (const light of lights) {
    const stock = results.stock.frames.first.lights[light], batch = results.batches.frames.first.lights[light];
    assert.ok(stock.originals >= 12, `${light} must cover the repeated casters`);
    assert.ok(batch.originals < stock.originals && batch.all < stock.all, `${light} static batching must reduce submitted casters`);
    assert.equal(batch.cutout, 1, `${light} keeps individual alpha-cutout depth`);
    const warm = results.cached.frames.repeat.lights[light];
    assert.ok(warm.all < results.cached.frames.first.lights[light].all, `${light} reuses static depth on the second frame`);
    const edited = results.cached.frames.edited.lights[light];
    assert.ok(edited.all > warm.all && edited.cutout === 1, `${light} rebuilds static depth after invalidation`);
  }
  assert.ok(difference(images.stock.edited, images.stock["no-actor-shadow"]).largeDeltaPixels > 25, "The actor's cast shadow is visible in the reference.");
  assert.ok(difference(images.stock.edited, images.stock["no-cutout-shadow"]).largeDeltaPixels > 25, "The cutout's cast shadow is visible in the reference.");
  console.log(`SwiftShader published shadow batching and cache parity passed. Evidence in ${output}`);
} catch (error) {
  if (error !== skipUnavailableSoftware) throw error;
} finally {
  try { await browser?.close(); } finally { await server?.close(); }
}
