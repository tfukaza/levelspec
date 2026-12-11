import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { launchBrowser } from "../../tools/browser.mjs";
import { studioExecutable } from "../../tools/native-executable.mjs";

const { stdout } = await promisify(execFile)(process.execPath, ["tests/browser/render-smoke.mjs", "--bake-only"],
  { timeout: 45_000, windowsHide: true });
const { out } = JSON.parse(stdout);
const viewer = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
const studio = spawn(studioExecutable(), ["serve", "--ui", viewer, "--artifacts", out],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
const exited = once(studio, "close");
exited.catch(() => {});
let browser;

try {
  const origin = await new Promise((ready, fail) => {
    const timer = setTimeout(() => fail(Error("Studio did not start.")), 10_000);
    createInterface({ input: studio.stderr }).on("line", line => {
      const address = /^Native Studio listening at (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);
      if (address) { clearTimeout(timer); ready(address[1]); }
    });
    exited.then(([code]) => { clearTimeout(timer); fail(Error(`Studio exited ${code}.`)); }, fail);
  });
  browser = await launchBrowser();
  const scenarios = [{ id: "editable", backend: "webgl", url: "/index.html?backend=native&starter=room" }];
  const backends = process.env.RENDER_SMOKE_RENDERER === "both" ? ["webgl", "webgpu"] : [process.env.RENDER_SMOKE_RENDERER ?? "webgl"];
  for (const backend of backends)
    scenarios.push({ id: `published-${backend}`, backend, url: `/native.html?gltf=/artifacts/scene.glb&renderer=${backend}&camera=2.65,-1.85,1.85&target=0.86,1.01,0.43&warmup=off&gpuprobe=` });
  const webgl = scenarios.find(view => view.id === "published-webgl");
  if (webgl) scenarios.push({ ...webgl, id: "published-without-timer", disableTimer: true });
  for (const { id, backend, url, disableTimer } of scenarios) {
    const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
    if (disableTimer) await page.addInitScript(() => {
      const getExtension = WebGL2RenderingContext.prototype.getExtension;
      WebGL2RenderingContext.prototype.getExtension = function(name) {
        return name === "EXT_disjoint_timer_query_webgl2" ? null : getExtension.call(this, name);
      };
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(origin + url, { waitUntil: "commit" });
    const ready = page.locator('#status:is([data-state="ready"], [data-state="error"])');
    await ready.waitFor({ state: "attached", timeout: 120_000 }).catch(error => {
      throw Error(`${id}: ${errors.join(" · ") || error.message}`, { cause: error });
    });
    assert.equal(await ready.getAttribute("data-state"), "ready", await ready.textContent());
    await page.getByRole("button", { name: "Profiler", exact: true }).click();
    const capture = page.locator(".viewport-profiler-actions button").first();
    const status = page.locator(".viewport-profiler output");
    await capture.evaluate(button => { button.click(); button.click(); });
    await page.waitForFunction(() => document.querySelector(".viewport-profiler output").textContent === "Capture stopped.");
    await capture.click();
    await page.locator('.viewport-profiler output:is([data-profile-state="ready"], [data-profile-state="error"])').waitFor();
    assert.equal(await status.getAttribute("data-profile-state"), "ready", await status.textContent());
    assert.match(await page.getByRole("complementary", { name: "Viewport profiler" }).innerText(), /Largest measured (CPU|GPU) cost/);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save JSON" }).click()]);
    const report = JSON.parse(await readFile(await download.path(), "utf8"));
    assert.equal(report.backend, backend);
    assert.equal(report.captureContext.studioGraphics.label,
      await page.getByRole("combobox", { name: "Graphics", exact: true }).locator("option:checked").textContent());
    assert.ok(report.captureContext.studioGraphics.settings.renderScale > 0);
    assert.ok(report.fps > 0 && Number.isFinite(report.cpuMs.p95) && report.draws.p50 > 0, JSON.stringify(report));
    assert.equal(report.drawPeak.limitExclusive, 2000);
    assert.ok(Number.isInteger(report.drawPeak.frame) && report.drawPeak.frame >= 0 && report.drawPeak.frame < report.frames);
    assert.ok(report.drawPeak.progress >= 0 && report.drawPeak.progress <= 1);
    assert.equal(report.draws.max >= 2000, report.drawPeak.framesAtOrAboveLimit > 0);
    assert.ok(report.drawPeak.framesAtOrAboveLimit <= report.frames);
    assert.ok(report.phases.find(phase => phase.id === "scene").cpuMs.mean > 0, JSON.stringify(report.phases));
    assert.ok(report.phases.find(phase => phase.id === "scene").draws.mean > 0);
    assert.ok(report.phases.every(phase => phase.draws.mean >= 0));
    assert.ok(report.drawDiagnostics.surfaceBindings.materials > 0);
    const wall = report.frameWallMs;
    assert.ok(Math.abs(wall.completed - 1000 / report.fps) < 1e-6);
    assert.ok(Math.abs(wall.submit + wall.queueWait + wall.finalDrain + wall.other - wall.completed) < 1e-6);
    for (const replay of [report.cpuLists, report.cpuStages]) {
      assert.equal(replay.pairs.length, 4);
      assert.deepEqual(replay.pairs.map(pair => pair.instrumentedFirst), [false, true, false, true]);
      assert.ok(replay.stages.some(row => row.id === "unclassified"));
      assert.ok(replay.stages.some(row => row.id !== "unclassified" && row.calls > 0));
      assert.ok(replay.stages.every(row => row.exclusiveMs >= 0 && row.calls >= 0));
      assert.ok(Math.abs(replay.stages.reduce((sum, row) => sum + row.exclusiveMs, 0) - replay.instrumentedMs) < 1e-6);
      assert.ok(Math.abs(replay.instrumentedMs - replay.plainMs - replay.overheadMs) < 1e-6);
    }
    if (backend === "webgpu") assert.ok(report.cpuLists.stages.some(row => row.id === "opaqueList" && row.calls > 0));
    const gpuAvailable = await page.evaluate(backend => backend === "webgl"
      ? !!document.querySelector("#viewport canvas").getContext("webgl2").getExtension("EXT_disjoint_timer_query_webgl2")
      : window.__worldSpecView.renderer.hasFeature("timestamp-query"), backend);
    if (gpuAvailable) {
      assert.ok(report.gpuSamples > 0 && report.gpuPassSamples > 0, JSON.stringify(report));
      assert.ok(report.phases.find(phase => phase.id === "scene").gpuMs.mean > 0);
      if (id.startsWith("published"))
        assert.ok(report.phases.find(phase => phase.id === "post").gpuMs.mean > 0, JSON.stringify(report.phases));
    } else {
      assert.equal(report.gpuMs, null);
      assert.equal(report.limit, "unknown");
    }
    assert.deepEqual(errors, []);
    await writeFile(join(out, `profile-${id}.json`), JSON.stringify(report, null, 2));
    await page.close();
  }
  console.log(`Verified Studio viewport profiling and JSON export in ${out}.`);
} finally {
  try { await browser?.close(); }
  finally { studio.kill(); await exited.catch(() => {}); }
}
