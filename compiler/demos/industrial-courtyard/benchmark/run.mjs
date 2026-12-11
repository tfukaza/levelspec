import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { cpus, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "vite";
import { launchBrowser } from "../../../tools/browser.mjs";
import { installRenderPackage } from "../../../tools/install-render-package.mjs";
import projects from "../projects.json" with { type: "json" };
import { findDeliveries, serve } from "./delivery.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const help = `Usage: npm run bench:courtyard -- [options]

  --project photographic|painterly|both  Courtyard project (photographic)
  --build-dir DIR                    Saved project and its lighting builds
  --tiers ID,ID                      very-low,low,medium,high (all four)
  --renderer webgpu|webgl|both        Explicit backends (webgpu)
  --resolution WIDTHxHEIGHT          Base viewport before graphics scale (1920x1080)
  --seconds N                        Seconds per warmup and measured lap (16)
  --route loop|overhead              Walkthrough loop, or an orbit far above the site (loop)
  --mode uncapped|paced              Completed throughput or display cadence (uncapped)
  --gpu-samples N                     GPU timestamp replay samples, 0 disables (48)
  --casters static|dynamic           Baked/cached map or live actor shadow path (static)
  --runs N                           Fresh browser contexts per tier and backend (1)
  --render-profile FILE              Shared renderer profile JSON, with per-tier quality
  --post-profile FILE                Override the project's post-processing profile JSON
  --package FILE                     Install and benchmark this Super Render npm tarball
  --snapshots                        Save four fixed flythrough poses as PNG
  --out DIR                          Report and benchmark host (unique generated directory by default)
  --serve                            Open the printed URL to choose either scene

The host uses the latest matching published generation. BROWSER_PATH, BROWSER_ARGS
and SOFTWARE_RENDERING apply to automated runs.`;

function options() {
  const { values } = parseArgs({ options: {
    help: { type: "boolean" }, serve: { type: "boolean" }, project: { type: "string", default: "photographic" },
    "build-dir": { type: "string" }, tiers: { type: "string" }, package: { type: "string" },
    renderer: { type: "string", default: "webgpu" }, resolution: { type: "string", default: "1920x1080" },
    seconds: { type: "string", default: "16" }, runs: { type: "string", default: "1" },
    mode: { type: "string", default: "uncapped" }, "gpu-samples": { type: "string", default: "48" },
    casters: { type: "string", default: "static" }, route: { type: "string", default: "loop" },
    "render-profile": { type: "string" }, "post-profile": { type: "string" }, out: { type: "string" },
    snapshots: { type: "boolean" },
  } });
  if (values.help) return;
  if (values.project !== "both" && !projects.some(({ id }) => id === values.project)) throw Error("Choose photographic, painterly or both.");
  if (values.project === "both" && values["build-dir"]) throw Error("Choose a single project when using --build-dir.");
  if (!["webgl", "webgpu", "both"].includes(values.renderer)) throw Error("Choose webgl, webgpu or both.");
  if (values.snapshots && values.serve)
    throw Error("Snapshot files are available for the standard automated benchmark.");
  if (!["uncapped", "paced"].includes(values.mode)) throw Error("Choose uncapped or paced mode.");
  if (!["dynamic", "static"].includes(values.casters)) throw Error("Choose dynamic or static shadow casters.");
  if (!["loop", "overhead"].includes(values.route)) throw Error("Choose the loop or overhead route.");
  const size = /^(\d+)x(\d+)$/i.exec(values.resolution)?.slice(1).map(Number);
  if (!size || size.some(value => !Number.isSafeInteger(value) || value < 64 || value > 7680)) throw Error("Resolution dimensions must be in 64–7680.");
  const seconds = Number(values.seconds), runs = Number(values.runs);
  const gpuSamples = Number(values["gpu-samples"]);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 120) throw Error("Lap duration must be in 1–120 seconds.");
  if (!Number.isSafeInteger(runs) || runs < 1) throw Error("Run count must be a positive integer.");
  if (!Number.isInteger(gpuSamples) || gpuSamples < 0 || gpuSamples > 240) throw Error("GPU sample count must be in 0–240.");
  return { values, backends: values.renderer === "both" ? ["webgpu", "webgl"] : [values.renderer], size, seconds, runs, gpuSamples };
}

const readJson = async path => JSON.parse(await readFile(path, "utf8"));

async function measure(browser, url, size, project, tier, backend, seconds, snapshots) {
  const context = await browser.newContext({ viewport: { width: size[0], height: size[1] + 185 }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    if (snapshots) await page.addInitScript(() => { window.courtyardSnapshots = true; });
    await page.goto(url);
    await page.waitForFunction(() => typeof window.runCourtyardBenchmark === "function", undefined, { timeout: 15000 });
    const timeoutMs = (seconds * 2 + 180) * 1000;
    // The page is closed in finally on timeout, including any outstanding GPU work.
    let timer;
    try {
      return await Promise.race([
        page.evaluate(({ project, tier, backend }) => window.runCourtyardBenchmark(project, tier, backend), { project, tier, backend }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(Error(`${project}/${tier}/${backend} timed out.`)), timeoutMs); }),
      ]);
    } finally { clearTimeout(timer); }
  } finally { await context.close(); }
}

async function main() {
  const command = options();
  if (!command) { console.log(help); return; }
  const { values, backends, size, seconds, runs, gpuSamples } = command;
  const root = join(repo, "generated", "courtyard-benchmark");
  await mkdir(root, { recursive: true });
  const out = values.out ? resolve(values.out) : await mkdtemp(join(root, "run-"));
  const { project, version: rendererVersion, api } = await installRenderPackage(out, { tarball: values.package });
  const presets = api.GRAPHICS_PRESETS.map(({ id }) => id);
  const tiers = values.tiers?.split(",") ?? presets;
  if (new Set(tiers).size !== tiers.length || tiers.some(id => !presets.includes(id))) throw Error("Choose distinct tier IDs from " + presets.join(", "));
  const renderProfile = values["render-profile"] ? await readJson(resolve(values["render-profile"])) : { version: 1 };
  api.resolveRenderProfile(renderProfile);
  const post = values["post-profile"] ? api.parsePostProcessingProfile(await readJson(resolve(values["post-profile"]))) : undefined;
  const suite = values.serve || values.project === "both"
    ? [...projects].sort((a, b) => Number(b.id === values.project) - Number(a.id === values.project))
    : projects.filter(project => project.id === values.project);
  const scenes = [], generations = new Map();
  for (const { id, label } of suite) {
    const custom = id === values.project && values["build-dir"];
    const directory = resolve(custom || join(repo, "generated", "lighting-builds", "industrial-courtyard", id));
    try {
      const { generation, latest, deliveries, postProcessing } = await findDeliveries(directory, tiers, id);
      scenes.push({ id, label, generation: latest.generation, inputs: latest.inputs, tiers: deliveries, postProcessing: post ?? postProcessing });
      generations.set(id, generation);
    } catch (error) {
      if (!values.serve || custom) throw error;
      console.warn(`Skipping ${label}. ${error.message}`);
    }
  }
  if (!scenes.length) throw Error("Build at least one Courtyard project with npm run lighting:build.");
  const site = await mkdtemp(join(out, "site-"));
  try {
    await Promise.all(["index.html", "main.ts", "flight.ts", "timing.ts", "style.css"].map(file =>
      copyFile(new URL(file, import.meta.url), join(project, file))));
    await build({ root: project, configFile: false, base: "./", publicDir: false,
      resolve: { alias: {
        "#render-frame-timing": join(repo, "adapters/three/src/frameTiming.ts"),
        "../../../editor/ui.css": join(repo, "editor/ui.css"),
      } },
      logLevel: "error", build: { outDir: site, emptyOutDir: false } });
  } finally {
    if (dirname(project) === out && project.startsWith(join(out, "consumer-"))) await rm(project, { recursive: true, force: true });
  }
  const config = { scenes, backend: backends[0], width: size[0], height: size[1], seconds, renderProfile,
    rendererVersion, mode: values.mode, route: values.route, gpuSamples, dynamicCasters: values.casters === "dynamic" };
  await writeFile(join(site, "benchmark.json"), JSON.stringify(config));
  const server = await serve(site, generations);
  const url = `http://127.0.0.1:${server.address().port}/`;
  if (values.serve) { console.log(`Courtyard benchmark: ${url}\nPress Ctrl+C to stop.`); return; }
  let browser;
  try {
    browser = await launchBrowser({ webgpu: backends.includes("webgpu") });
    const report = { version: 1, rendererVersion, startedAt: new Date().toISOString(), platform: platform(), cpu: cpus()[0]?.model.trim(),
      browserVersion: browser.version(),
      browserArgs: process.env.BROWSER_ARGS ?? "", runs: [] };
    for (let run = 1; run <= runs; run++) for (const { id } of scenes) for (const backend of backends) for (const tier of tiers) {
      console.log(`Running ${id} / ${tier} / ${backend} (${run}/${runs})…`);
      const { views, ...metrics } = await measure(browser, url, size, id, tier, backend, seconds, values.snapshots);
      report.runs.push({ run, ...metrics });
      if (views?.length) {
        const screenshots = [];
        for (const { progress, image } of views) {
          const filename = `${id}-${tier}-${backend}-${run}-${progress}.png`;
          await writeFile(join(out, filename), Buffer.from(image.split(",")[1], "base64"));
          screenshots.push({ progress, filename });
        }
        report.runs.at(-1).screenshots = screenshots;
      }
      await writeFile(join(out, "results.json"), JSON.stringify(report, null, 2) + "\n");
      const gpu = metrics.gpu.ms ? `${metrics.gpu.ms.p95.toFixed(2)} ms GPU p95 (${metrics.gpu.valid}/${metrics.gpu.requested})`
        : `GPU timing ${metrics.gpu.method}`;
      console.log(`  ${metrics.bufferWidth}×${metrics.bufferHeight} · ${metrics.fps.toFixed(1)} FPS ${metrics.mode} · ${metrics.cpuMs.p95.toFixed(2)} ms CPU p95 · ${gpu} · ${metrics.adapter}`);
    }
    console.log(`Results: ${join(out, "results.json")}`);
  } finally {
    try { await browser?.close(); }
    finally { server.close(); }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
