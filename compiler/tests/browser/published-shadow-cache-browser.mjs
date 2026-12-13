import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { createServer } from "vite";
import { PNG } from "pngjs";
import { launchBrowser } from "../../tools/browser.mjs";
import { installRenderPackage } from "../../tools/install-render-package.mjs";

const { values } = parseArgs({ options: { package: { type: "string" }, three: { type: "string" } } });
const { stdout } = await promisify(execFile)(process.execPath, ["tests/browser/render-smoke.mjs", "--bake-only"],
  { timeout: 45_000, windowsHide: true });
const root = resolve("generated/published-shadow-cache");
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, "run-"));
const installed = values.package || values.three ? await installRenderPackage(output, { tarball: values.package, three: values.three }) : undefined;
const site = installed?.project ?? output;
const fixture = await readFile(new URL("./fixtures/published-shadow-cache.ts", import.meta.url), "utf8");
await cp(JSON.parse(stdout).out, join(site, "public"), { recursive: true });
await writeFile(join(site, "case.ts"), installed ? fixture.replace("#render-engine", "@superspec/render") : fixture);
await writeFile(join(site, "index.html"), '<!doctype html><meta charset="utf-8"><script type="module" src="/case.ts"></script>');

const server = await createServer({ root: site, configFile: false, resolve: { dedupe: ["three"] }, server: { host: "127.0.0.1", port: 0, fs: { allow: [process.cwd()] } } });
let browser;
try {
  await server.listen();
  const address = server.httpServer.address();
  const origin = `http://127.0.0.1:${address.port}`;
  browser = await launchBrowser({ webgpu: true });
  const requested = process.env.RENDER_SMOKE_RENDERER;
  const backends = requested && requested !== "both" ? [requested] : ["webgl", "webgpu"];
  for (const backend of backends) {
    const page = await browser.newPage({ viewport: { width: 480, height: 360 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin);
    if (!requested && backend === "webgpu" && !await page.evaluate(async () => !!await navigator.gpu?.requestAdapter())) {
      console.log("WebGPU adapter unavailable for the shadow-cache check.");
      await page.close();
      continue;
    }
    await page.waitForFunction(() => window.shadowCacheTest);
    const captures = [];
    for (const cache of [false, true]) {
      await page.evaluate(({ backend, cache }) => window.shadowCacheTest.open(backend, cache), { backend, cache });
      const state = [];
      for (const [id, x, edit] of [["first", .85, false], ["still", .85, false], ["move", 1.15, false], ["edit", 1.15, true]]) {
        const stats = await page.evaluate(({ x, edit }) => window.shadowCacheTest.draw(x, edit), { x, edit });
        assert.ok(stats.actorDraws > 0, JSON.stringify({ backend, cache, id, ...stats }));
        if (cache && (id === "still" || id === "move")) assert.equal(stats.cityDraws, 0, "warm live shadows reuse static depth");
        else assert.ok(stats.cityDraws > 0, "cold or invalidated depth draws the static casters");
        const png = PNG.sync.read(await page.locator("canvas").screenshot());
        state.push(png.data);
      }
      await page.evaluate(() => window.shadowCacheTest.close());
      captures.push(state);
    }
    for (const index of [1, 2, 3]) {
      const expected = captures[0][index], actual = captures[1][index];
      const mean = actual.reduce((sum, channel, i) => sum + Math.abs(channel - expected[i]), 0) / actual.length;
      assert.ok(mean < .35, `${backend} cached shadow image differs at pose ${index}: ${mean}`);
    }
    assert.equal(captures[1][1].equals(captures[1][2]), false, "the moved actor changes the image");
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`${backend} kept live actor shadows, skipped warm static casters, and rebuilt after a static edit.`);
  }
} finally {
  try { await browser?.close(); } finally { await server.close(); }
}
