import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: Object.fromEntries([
  "workspace", "studio", "project", "viewer", "candidate", "manifest", "generation", "tier", "revision", "matrix", "out", "scenario",
].map(name => [name, { type: "string" }])) });
const { workspace, studio, project, viewer, candidate, manifest, generation, revision, matrix, out,
  tier = "medium", scenario = "webgpu" } = values;
assert.ok([workspace, studio, project, viewer, manifest, generation, revision, matrix, out].every(Boolean));
assert.equal(scenario, "webgpu", "Use the published-city benchmark for WebGL.");
const require = createRequire(join(resolve(workspace), "package.json"));
const { chromium } = require("playwright");
const { PNG } = require("pngjs");
const read = async file => JSON.parse(await readFile(file, "utf8"));
const hash = async file => {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
};
const controls = await read(matrix);
assert.ok(controls.arms.length && controls.arms.every(({ id }) => /^[a-z0-9-]+$/.test(id)));
const playbackChecks = await import(pathToFileURL(resolve(workspace, "tools/perf/playback-cadence.mjs")).href);
if (controls.paced) assert.ok(controls.play && controls.laps === 0 && !controls.audit);
let installDrawAudit;
if (controls.audit) {
  assert.ok(scenario === "webgpu" && controls.laps === 0 && controls.holds && !controls.play);
  ({ installNativeWebGpuDrawAudit: installDrawAudit } = await import(pathToFileURL(
    resolve(workspace, "tools/perf/native-webgpu-draws.mjs")).href));
}
const entry = `tiers/${tier}/scene.glb`;
const pack = resolve(project, "builds", generation, "tiers", tier);
const rows = (await readFile(manifest, "utf8")).trimEnd().split(/\r?\n/);
assert.ok(rows.length > 1);
const packFiles = rows.map(row => {
  const match = /^([\da-f]{64})  (.+)$/.exec(row);
  assert.ok(match, row);
  const [, digest, file] = match;
  assert.ok(!file.includes("\\") && !file.includes(":") && !file.startsWith("/") && !file.split("/").includes(".."));
  return { file, digest, path: join(pack, file) };
});
let pending = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let row; (row = packFiles[pending++]);) assert.equal(await hash(row.path), row.digest, row.file);
}));
const visual = packFiles.find(({ file }) => file === "scene.glb");
assert.ok(visual);
const viewers = { stock: viewer, ...(candidate && { candidate }) };
const viewerHashes = {};
for (const [name, directory] of Object.entries(viewers)) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(file => file.isFile())
    .map(file => join(file.parentPath, file.name)).sort();
  const ui = createHash("sha256");
  for (const file of files) ui.update(relative(directory, file).replaceAll("\\", "/") + "\0" + await hash(file));
  viewerHashes[name] = ui.digest("hex");
}
const projectRecord = await read(join(project, "project.studio.json"));
const filmPath = join(project, projectRecord.assets[".superspec-project-settings.json"]);
const { cameraSequence } = await read(filmPath);
const tape = cameraSequence.shots.flatMap(shot => [0.08, 0.45, 0.85].map(factor => ({
  shot: shot.id, time: shot.keyframes.at(-1).time * factor,
})));
const shotStarts = new Map();
let sequenceTime = 0;
for (const shot of cameraSequence.shots) {
  shotStarts.set(shot.id, sequenceTime);
  sequenceTime += shot.keyframes.at(-1).time;
}
assert.equal(tape.length, 27);
const report = { revision, pack: await hash(manifest), files: packFiles.length, scene: visual.digest, entry,
  film: await hash(filmPath), generation, tier, renderer: scenario, browsersPaced: controls.paced === true,
  viewers: viewerHashes, tape, arms: [], valid: false };
await mkdir(out, { recursive: true });
const receipt = () => writeFile(join(out, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
await receipt();
const servers = [];

async function serve(directory) {
  const server = spawn(studio, ["serve", "--project", project, "--ui", directory], {
    windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
  });
  const closed = once(server, "close");
  servers.push({ server, closed });
  const origin = await new Promise((done, reject) => {
    const timeout = setTimeout(() => reject(Error("Studio did not bind loopback")), 20000);
    server.stderr.on("data", data => {
      const address = /Native Studio listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(data.toString())?.[1];
      if (address) { clearTimeout(timeout); done(address); }
    });
    closed.then(([code]) => { clearTimeout(timeout); reject(Error(`Studio exited ${code}`)); }, error => {
      clearTimeout(timeout); reject(error);
    });
  });
  const served = await (await fetch(`${origin}/lighting-builds/project/latest.json`)).json();
  assert.equal(served.tiers[tier], entry);
  return { origin, served };
}

function verifyRoute(route) {
  assert.ok(route.fixedSamples);
  assert.deepEqual(route.frames.map(({ shot, time }) => ({ shot, time })), tape);
  assert.equal(route.timing.frames, tape.length);
  return route;
}

function routeSummary({ frames, timing }) {
  const summary = { msPerFrame: 1000 / timing.fps, ...timing.frameWallMs, cpuMs: timing.cpuMs,
    draws: timing.draws, triangles: timing.triangles };
  const elapsed = timing.completionNoticeIntervalsMs;
  if (elapsed) {
    const select = (samples, rank) => samples.toSorted((a, b) => a - b)[Math.ceil(samples.length * rank) - 1];
    summary.shots = Object.fromEntries(Map.groupBy(frames.map((frame, i) => ({ ...frame, ms: elapsed[i] })), frame => frame.shot)
      .entries().map(([shot, shotFrames]) => {
        const samples = shotFrames.map(frame => frame.ms);
        return [shot, { samples: samples.length, p95NoticeMs: select(samples, 0.95), maxNoticeMs: Math.max(...samples),
          cutNoticeMs: shotFrames[0].ms }];
      }));
  }
  return summary;
}

async function readImage(path) {
  const image = PNG.sync.read(await readFile(path));
  assert.deepEqual([image.width, image.height], [1920, 1080]);
  let nonuniform = 0;
  const first = image.data.readUInt32LE(0);
  for (let i = 0; i < image.data.length; i += 4) nonuniform += image.data.readUInt32LE(i) !== first;
  assert.ok(nonuniform > 1024, `Blank capture ${path}`);
  return image.data;
}

function comparePixels(a, b) {
  let changed = 0, strong = 0, max = 0, rgbError = 0;
  for (let i = 0; i < a.length; i += 4) {
    const r = Math.abs(a[i] - b[i]), g = Math.abs(a[i + 1] - b[i + 1]), blue = Math.abs(a[i + 2] - b[i + 2]);
    const distance = Math.max(r, g, blue, Math.abs(a[i + 3] - b[i + 3]));
    changed += distance > 0;
    strong += distance >= 8;
    max = Math.max(max, distance);
    rgbError += r + g + blue;
  }
  return { changed, strong, max, meanRgb: rgbError / (a.length / 4 * 3) };
}

let browser;
try {
  const servedViewers = {};
  for (const [name, directory] of Object.entries(viewers)) servedViewers[name] = await serve(directory);
  const launch = () => chromium.launch({ channel: "chrome", args: ["--use-angle=d3d11", "--ignore-gpu-blocklist",
    "--enable-unsafe-webgpu", "--enable-automation", ...(!controls.paced ? ["--disable-frame-rate-limit", "--disable-gpu-vsync"] : [])] });
  for (const [index, arm] of controls.arms.entries()) {
    const viewName = arm.viewer ?? "stock";
    assert.ok(Object.hasOwn(servedViewers, viewName), `Unstaged viewer ${viewName}`);
    const { origin, served } = servedViewers[viewName];
    browser ??= await launch();
    const cdp = await browser.newBrowserCDPSession();
    try {
      const info = await cdp.send("SystemInfo.getInfo");
      assert.ok(info.gpu.devices.some(device => device.vendorId === 0x10de && /RTX 3080/i.test(device.deviceString)));
      report.device = info.gpu.devices;
      report.browser = browser.version();
    } finally { await cdp.detach(); }
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const item = { index, ...arm, viewer: viewName, laps: [], summaries: [], holds: [], problems: [], missing: [], failure: null };
    report.arms.push(item);
    await receipt();
    try {
      const page = await context.newPage();
      if (installDrawAudit) await page.addInitScript(installDrawAudit);
      page.on("pageerror", error => item.problems.push(String(error)));
      page.on("crash", () => item.problems.push("Browser renderer crashed"));
      page.on("console", message => {
        const line = message.text();
        if (/shader.*(?:error|validation)|uncapturederror|GPU device lost/i.test(line)) item.problems.push(line.slice(0, 1500));
      });
      page.on("response", response => {
        if (response.status() >= 400 && !response.url().endsWith("/favicon.ico"))
          item.missing.push(`${response.status()} ${new URL(response.url()).pathname}`);
      });
      await page.route(`${origin}/lighting-builds/project/latest.json`, route =>
        route.fulfill({ json: { ...served, tiers: { [tier]: entry } } }));
      const query = new URLSearchParams({ bakedProject: "project", renderer: scenario, graphics: "medium",
        profile: "studio:medium", platform: "baseline", gpuprobe: "", "choreography-probe": "", ...arm.query });
      const start = performance.now();
      await page.goto(`${origin}/native.html?${query}`, { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.addStyleTag({ content: "header,.caption{display:none!important}main.file-preview{height:100dvh!important}body.native-project-view{display:block}" });
      const status = page.locator('#status:is([data-state="ready"],[data-state="error"])');
      await status.waitFor({ state: "attached", timeout: 420000 });
      assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
      item.readyMs = performance.now() - start;
      item.active = await page.evaluate(() => {
        const view = window.__worldSpecView, { renderer } = view;
        const adapter = renderer.backend?.device?.adapterInfo;
        return { backend: view.backend, url: view.url, size: [renderer.domElement.width, renderer.domElement.height],
          adapter: adapter && { vendor: adapter.vendor, architecture: adapter.architecture, fallback: adapter.isFallbackAdapter },
          profile: window.__studioChoreography.inspectPose().captureContext.studioGraphics,
          features: window.__studioChoreography.inspectPose().captureContext };
      });
      assert.deepEqual([item.active.backend, ...item.active.size, item.active.profile.label], [scenario, 1920, 1080, "High"]);
      assert.ok(item.active.url.endsWith(`/${generation}/${entry}`), item.active.url);
      assert.match(item.active.adapter?.architecture ?? "", /^ampere/i);
      assert.notEqual(item.active.adapter?.fallback, true);
      await receipt();
      console.log(JSON.stringify({ arm: arm.id, readyMs: item.readyMs }));
      if (installDrawAudit) {
        await page.evaluate(async samples => {
          await window.__studioChoreography.replayRouteSamples(samples);
          window.__superspecDrawAudit.attach(window.__worldSpecView);
        }, tape);
      }
      for (let lap = 0; lap < (controls.laps ?? 2); lap++) {
        const route = await page.evaluate(async samples =>
          (await window.__studioChoreography.replayRouteSamples(samples)).report.routeThroughput, tape);
        item.laps.push(verifyRoute(route));
        item.summaries.push(routeSummary(route));
        await receipt();
        console.log(JSON.stringify({ arm: arm.id, lap, fps: route.timing.fps, msPerFrame: 1000 / route.timing.fps }));
      }
      if (controls.play) {
        item.play = [];
        const shots = cameraSequence.shots.map(shot => ({ id: shot.id, duration: shot.keyframes.at(-1).time }));
        for (let lap = 0; lap < (controls.playLaps ?? 1); lap++) {
          const elapsed = controls.paced ? await playbackChecks.captureNormallySynchronizedPlay(page) :
            await page.evaluate(playbackChecks.capturePlaybackCadence);
          const cadence = playbackChecks.summarizePlaybackCadence(shots, elapsed.playback);
          assert.ok(cadence.shots.every(shot => shot.complete), "Ordinary Play skipped authored endpoints");
          item.play.push({ ...elapsed, cadence });
          await receipt();
        }
      }
      if (controls.holds) {
        for (const pose of tape.filter((_, i) => [1, 4, 7, 10, 13, 16, 19].includes(i))) {
          const { png, ...hold } = await page.evaluate(async ({ shot, time, filmSeconds }) => {
            const film = window.__studioChoreography, view = window.__worldSpecView;
            const renderer = view.renderer;
            let result;
            await film.withShotPose(shot, time, async () => {
              await view.settle?.();
              const audit = window.__superspecDrawAudit;
              const snapshot = () => view.renderCohortSnapshot(filmSeconds);
              async function captureFrame() {
                audit?.start();
                snapshot();
                await renderer.backend.device.queue.onSubmittedWorkDone();
                return audit?.frame();
              }
              const steady = await captureFrame();
              let forced;
              if (audit) {
                view.invalidateShadows();
                forced = await captureFrame();
              }
              const context = film.inspectPose();
              // The presentation canvas can be cleared before Playwright captures it.
              const Target = renderer._getFrameBufferTarget()?.constructor;
              if (!Target) throw Error("Could not resolve the pinned Three render target constructor.");
              const { width, height } = renderer.domElement;
              const previous = renderer.getRenderTarget(), target = new Target(width, height, { depthBuffer: true });
              target.texture.colorSpace = renderer.outputColorSpace;
              let png;
              try {
                renderer.setRenderTarget(target);
                renderer.inspector.nodeFrame.update();
                renderer.info.frame = renderer.inspector.nodeFrame.frameId;
                snapshot();
                const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
                const canvas = document.createElement("canvas");
                canvas.width = width;
                canvas.height = height;
                canvas.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
                png = canvas.toDataURL("image/png").split(",")[1];
              } finally {
                renderer.setRenderTarget(previous);
                target.dispose();
              }
              result = { camera: context.camera, actors: context.actors?.length, steady, forced,
                render: { ...renderer.info.render }, memory: { ...renderer.info.memory }, png,
                shadowBatches: view.shadowBatchStats?.(), shadowCache: view.shadowCacheStats?.(),
                textures: view.textureStats?.(), geometry: view.geometryStats?.(),
                receiverBatches: view.receiverBatchStats?.(), transforms: view.staticTransformStats?.(),
                indexedEdgeMasks: view.indexedEdgeMaskStats?.(), cohort: view.opaqueCohortStats?.() };
            });
            return result;
          }, { ...pose, filmSeconds: shotStarts.get(pose.shot) + pose.time });
          const path = join(out, `${index}-${pose.shot}.png`);
          await writeFile(path, Buffer.from(png, "base64"));
          const image = await readImage(path);
          hold.pose = pose;
          if (index > 0 && report.arms[0].holds.some(row => row.pose.shot === pose.shot))
            hold.imageDelta = comparePixels(await readImage(join(out, `0-${pose.shot}.png`)), image);
          item.holds.push(hold);
          await receipt();
        }
      }
      if (installDrawAudit) {
        const { faults } = await page.evaluate(() => window.__superspecDrawAudit.stop());
        assert.deepEqual(faults, []);
      }
      assert.equal(item.problems.length, 0, item.problems.join("\n"));
      assert.equal(item.missing.length, 0, [...new Set(item.missing)].join("\n"));
    } catch (error) {
      item.failure = error.stack;
      console.error(`${arm.id}: ${error.message}`);
    } finally {
      await context.close();
      if (controls.freshBrowser) { await browser.close(); browser = undefined; }
      await receipt();
    }
  }
  report.valid = report.arms.every(arm => !arm.failure);
  if (!report.valid) process.exitCode = 1;
} catch (error) {
  report.failure = error.stack;
  throw error;
} finally {
  try { await browser?.close(); }
  finally {
    for (const { server } of servers) server.kill();
    await Promise.allSettled(servers.map(({ closed }) => closed));
    await receipt();
  }
}
