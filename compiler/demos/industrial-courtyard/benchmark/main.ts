import { PerspectiveCamera, REVISION, Scene } from "three";
import {
  GRAPHICS_PRESETS, neutralColorAdjustment, openScene, parsePostProcessingProfile, postAntialiasing, postAntialiasingModes,
  resolveRenderProfile, type RenderProfile, type GraphicsPreset, type PostProcessingProfile,
  type PublishedScene,
} from "@superspec/render";
import { capturePoses, chooseFlight, flightFov, flightId, fly, type Flight } from "./flight.ts";
import { completionQueue, measureGpu, queueDepth } from "./timing.ts";

interface Delivery {
  entry: string;
  bytes: number;
}

interface RunSettings {
  rendererVersion: string;
  width: number;
  height: number;
  seconds: number;
  mode: "uncapped" | "paced";
  gpuSamples: number;
  dynamicCasters: boolean;
  renderProfile: RenderProfile;
  postProcessing?: PostProcessingProfile;
}

interface BenchmarkScene {
  id: string;
  label: string;
  generation: string;
  inputs: unknown;
  tiers: Partial<Record<GraphicsPreset, Delivery>>;
  postProcessing?: PostProcessingProfile;
}

type Backend = PublishedScene["backend"];
interface Config extends RunSettings {
  scenes: BenchmarkScene[];
  backend: Backend;
  route?: Flight;
}

type Sample = { routeProgress: number; frameMs: number; cpuMs: number; drawCalls: number; triangles: number };

const input = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
const select = (id: string) => document.querySelector<HTMLSelectElement>("#" + id)!;
const form = document.querySelector<HTMLFormElement>("#settings")!;
const view = document.querySelector("#view")!;
const status = document.querySelector<HTMLOutputElement>("#status")!;
const runButton = document.querySelector<HTMLButtonElement>("#run")!;
const download = document.querySelector<HTMLButtonElement>("#download")!;
const sceneInput = select("scene");
const tierInput = select("tier");
const rendererInput = select("renderer");

function show(message: string) { status.textContent = message; }

function nextFrame(signal: AbortSignal): Promise<number> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cancel = () => {
      cancelAnimationFrame(id);
      reject(signal.reason);
    };
    const id = requestAnimationFrame(time => {
      signal.removeEventListener("abort", cancel);
      resolve(time);
    });
    signal.addEventListener("abort", cancel, { once: true });
  });
}

function drawFrame(world: PublishedScene, camera: PerspectiveCamera, routeProgress: number, draw: () => void) {
  const cpuStart = performance.now();
  fly(camera, routeProgress);
  world.renderer.info.reset();
  draw();
  return { routeProgress, cpuMs: performance.now() - cpuStart,
    drawCalls: world.readDraws(), triangles: world.renderer.info.render.triangles, frameMs: 0 };
}

async function pacedLap(world: PublishedScene, camera: PerspectiveCamera, duration: number, signal: AbortSignal,
  draw: () => void, samples?: Sample[]) {
  const start = await nextFrame(signal);
  let time = start;
  while (time - start < duration) {
    const sample = drawFrame(world, camera, (time - start) / duration, draw);
    const next = await nextFrame(signal);
    if (samples) {
      sample.frameMs = next - time;
      samples.push(sample);
    }
    time = next;
  }
  return time - start;
}

async function uncappedLap(world: PublishedScene, camera: PerspectiveCamera, duration: number, signal: AbortSignal,
  draw: () => void, samples?: Sample[]) {
  const queue = completionQueue(world, signal);
  const start = performance.now();
  let previous: Sample | undefined, previousStart = start;
  try {
    for (;;) {
      await queue.beforeFrame();
      const time = performance.now();
      if (time - start >= duration) break;
      if (previous) previous.frameMs = time - previousStart;
      const sample = drawFrame(world, camera, (time - start) / duration, draw);
      queue.submit();
      if (samples) {
        samples.push(sample);
        previous = sample;
        previousStart = time;
      }
    }
    await queue.drain();
    const end = performance.now();
    if (previous) previous.frameMs = end - previousStart;
    return end - start;
  } finally { queue.dispose(); }
}

function summarize(values: number[]) {
  values.sort((a, b) => a - b);
  const percentile = (p: number) => values[Math.ceil(p * values.length) - 1];
  return {
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    p50: percentile(.5), p95: percentile(.95), p99: percentile(.99), max: values[values.length - 1],
  };
}

async function run(scene: BenchmarkScene, tier: GraphicsPreset, backend: Backend, settings: RunSettings, retain?: (world: PublishedScene) => void) {
  const delivery = scene.tiers[tier];
  if (!delivery) throw Error("No exported delivery for " + tier);
  if (backend !== "webgl" && backend !== "webgpu") throw Error("Choose WebGL or WebGPU.");
  const { width, height, seconds, mode, gpuSamples, dynamicCasters, renderProfile, postProcessing, rendererVersion } = settings;
  if (![width, height].every(value => Number.isSafeInteger(value) && value >= 64 && value <= 7680)
    || !Number.isFinite(seconds) || seconds < 1 || seconds > 120) throw Error("Invalid resolution or lap duration.");
  if ((mode !== "uncapped" && mode !== "paced") || !Number.isInteger(gpuSamples) || gpuSamples < 0 || gpuSamples > 240)
    throw Error("Invalid benchmark mode or GPU sample count.");
  const graphics = resolveRenderProfile(renderProfile, new URLSearchParams({ graphics: tier }));
  if (graphics.variant !== resolveRenderProfile({ version: 1, quality: tier }).variant)
    throw Error("The render profile requests an asset variant that does not match the selected delivery.");
  if (document.hidden) throw Error("Keep the benchmark tab visible during a run.");

  const controller = new AbortController();
  const { signal } = controller;
  const fail = (reason: unknown) => controller.abort(reason);
  const visibility = () => { if (document.hidden) fail(Error("The benchmark tab was hidden during the run.")); };
  document.addEventListener("visibilitychange", visibility);
  let world: PublishedScene | undefined;
  try {
    view.replaceChildren();
    const camera = new PerspectiveCamera(flightFov, width / height, .05, 400);
    fly(camera, 0);
    show("Loading published scene…");
    const started = performance.now();
    const url = new URL(delivery.entry, document.baseURI);
    const response = await fetch(url, { signal });
    if (!response.ok) throw Error(`Could not load ${delivery.entry} (HTTP ${response.status}).`);
    const bytes = await response.arrayBuffer();
    const downloaded = performance.now();
    const renderScene = new Scene();
    let cameraDraws = 0;
    renderScene.onAfterRender = (_renderer, _scene, passCamera) => { if (passCamera === camera) cameraDraws++; };
    world = await openScene(url, { backend, bytes, scene: renderScene, camera, graphics, postProcessing, manualFrames: true,
      size: [width, height], signal, onFailure: fail, dynamicCasters });
    const render = world.render;
    const draw = () => {
      const previous = cameraDraws;
      render();
      signal.throwIfAborted();
      if (previous === cameraDraws) throw Error("The renderer skipped the benchmark's scene camera pass.");
    };
    const attached = performance.now();
    view.append(world.canvas);
    await world.prepare?.();
    signal.throwIfAborted();
    const prepared = performance.now();
    draw();
    await world.waitForFrame();
    const firstFrame = performance.now();
    const [bufferWidth, bufferHeight] = world.drawingBuffer();
    const lap = mode === "uncapped" ? uncappedLap : pacedLap;
    show("Warming up with one full lap…");
    await lap(world, camera, seconds * 1000, signal, draw);
    await world.settle();
    await world.waitForFrame();
    const warmed = performance.now();
    show("Measuring flythrough…");
    world.renderer.info.autoReset = false;
    const samples: Sample[] = [];
    const elapsedMs = await lap(world, camera, seconds * 1000, signal, draw, samples);
    await world.waitForFrame();
    signal.throwIfAborted();
    const [finalWidth, finalHeight] = world.drawingBuffer();
    if (bufferWidth !== finalWidth || bufferHeight !== finalHeight)
      throw Error("Drawing-buffer dimensions changed during the run.");
    const textureResidency = world.textureStats();
    const textures = world.renderer.info.memory.textures;
    if (gpuSamples) show("Sampling GPU timestamps…");
    const gpu = await measureGpu(world, gpuSamples, progress => fly(camera, progress), draw, signal);
    if (gpu.samples.length) await world.waitForFrame();
    signal.throwIfAborted();
    const views = [];
    if (window.courtyardSnapshots) for (const progress of capturePoses) {
      signal.throwIfAborted();
      fly(camera, progress);
      draw();
      views.push({ progress, image: world.canvas.toDataURL() });
      await world.waitForFrame();
    }
    const gpuValues = gpu.samples.flatMap(sample => sample.gpuMs === null ? [] : [sample.gpuMs]);
    const frameMs = summarize(samples.map(sample => sample.frameMs));
    const cpuMs = summarize(samples.map(sample => sample.cpuMs));
    const fps = samples.length * 1000 / elapsedMs;
    const { antialiasing } = graphics.parameters.gpu;
    const report = {
      version: 1, project: scene.id, generation: scene.generation, inputs: scene.inputs, tier,
      delivery, backend, adapter: world.adapter, browser: navigator.userAgent, logicalCpus: navigator.hardwareConcurrency, threeRevision: REVISION, rendererVersion,
      route: flightId(), mode, dynamicCasters, queueDepth: mode === "uncapped" ? queueDepth : null,
      seconds, width, height, bufferWidth, bufferHeight, graphics, postProcessing: postProcessing ?? null,
      antialiasing: postAntialiasing(postProcessing, antialiasing, graphics.diagnostics.effects.antialiasing) ?? antialiasing,
      startup: { entryDownloadMs: downloaded - started, attachmentMs: attached - downloaded,
        firstFramePreparationMs: prepared - attached, firstDrawCompletionMs: firstFrame - prepared,
        firstFrameMs: firstFrame - started, warmupMs: warmed - firstFrame },
      frameCount: samples.length, elapsedMs, fps, frameMs, cpuMs,
      completedFps: mode === "uncapped" ? fps : null,
      target: { fps: 100, frameBudgetMs: 10, width: 1920, height: 1080,
        fpsMet: mode === "uncapped" && bufferWidth === 1920 && bufferHeight === 1080 ? fps >= 100 : null },
      gpu: { ...gpu, requested: gpuSamples, valid: gpuValues.length, ms: gpuValues.length ? summarize(gpuValues) : null },
      drawCalls: summarize(samples.map(sample => sample.drawCalls)), triangles: summarize(samples.map(sample => sample.triangles)),
      framesOver33Ms: samples.filter(sample => sample.frameMs > 1000 / 30).length,
      framesOver50Ms: samples.filter(sample => sample.frameMs > 50).length,
      textures, textureResidency, samples,
      ...(views.length ? { views } : {}),
    };
    if (retain) {
      retain(world);
      world = undefined;
    }
    return report;
  } finally {
    document.removeEventListener("visibilitychange", visibility);
    await world?.dispose();
  }
}

const effectFields = [
  ["shadows", "Shadows", ["on", "off"]], ["fixtures", "Fixture lights", ["on", "off"]],
  ["gi", "Indirect lighting", ["smooth", "painted", "off"]], ["reflectionprobes", "Reflection probes", ["on", "off"]],
  ["ao", "Ambient occlusion", ["on", "off"]], ["contours", "Contours", ["on", "off"]],
  ["bloom", "Bloom", ["on", "off"]], ["outline", "Outlines", ["on", "off"]],
] as const;

const gradeKeys = ["brightness", "contrast", "saturation", "shadowLift"] as const;
function readSettings(config: Config, scene: BenchmarkScene): RunSettings {
  const renderProfile = config.renderProfile;
  const scale = input("scale").valueAsNumber;
  const overrides = Number.isFinite(scale)
    ? { ...renderProfile.overrides, gpu: { ...renderProfile.overrides?.gpu, renderScale: scale } }
    : renderProfile.overrides;
  const switches = new URLSearchParams();
  for (const [key] of effectFields) {
    const value = select(key).value;
    if (value) switches.set(key, value);
  }
  // Resolve the benchmark controls with the published viewer's diagnostic options.
  const selected = resolveRenderProfile({ ...renderProfile, overrides }, switches).profile;
  const mode = select("post").value;
  const postProcessing = mode === "saved" ? scene.postProcessing : parsePostProcessingProfile({
    version: 1, antialiasing: mode === "off" ? "none" : select("aa").value,
    ...(mode === "custom" && { colorAdjustment: Object.fromEntries(gradeKeys.map(key => [key, input(key).valueAsNumber])) }),
  });
  return { width: input("width").valueAsNumber, height: input("height").valueAsNumber,
    seconds: input("seconds").valueAsNumber, mode: select("mode").value as RunSettings["mode"],
    gpuSamples: input("gpuSamples").valueAsNumber, dynamicCasters: select("casters").value === "dynamic",
    renderProfile: selected, postProcessing, rendererVersion: config.rendererVersion };
}

type Report = Awaited<ReturnType<typeof run>>;
declare global {
  interface Window {
    runCourtyardBenchmark: (project: string, tier: GraphicsPreset, backend: Backend) => Promise<Report>;
    courtyardSnapshots?: boolean;
  }
}

async function main() {
  const response = await fetch("./benchmark.json");
  if (!response.ok) throw Error("Could not load benchmark.json.");
  const config: Config = await response.json();
  const label = (id: GraphicsPreset) => GRAPHICS_PRESETS.find(preset => preset.id === id)!.label;
  const scenes = new Map(config.scenes.map(scene => [scene.id, scene]));
  const selectedScene = () => scenes.get(sceneInput.value)!;
  for (const scene of scenes.values()) sceneInput.add(new Option(scene.label, scene.id));
  chooseFlight(config.route ?? "loop");
  rendererInput.value = config.backend;
  for (const key of ["width", "height", "seconds", "gpuSamples"] as const) input(key).value = String(config[key]);
  select("mode").value = config.mode;
  select("casters").value = config.dynamicCasters ? "dynamic" : "static";
  input("scale").placeholder = String(config.renderProfile.overrides?.gpu?.renderScale ?? "Preset");
  for (const [id, name, choices] of effectFields) {
    const item = document.createElement("span");
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = name;
    const field = document.createElement("select");
    field.id = id;
    field.add(new Option("Default", ""));
    for (const choice of choices) field.add(new Option(choice, choice));
    item.append(label, " ", field);
    document.querySelector("#effects")!.append(item);
  }
  for (const mode of postAntialiasingModes) select("aa").add(new Option(mode === "graphics" ? "Graphics default" : mode, mode));
  const showScene = () => {
    const scene = selectedScene();
    const tier = tierInput.value as GraphicsPreset;
    tierInput.replaceChildren(...GRAPHICS_PRESETS.filter(preset => scene.tiers[preset.id]).map(preset => new Option(preset.label, preset.id)));
    if (scene.tiers[tier]) tierInput.value = tier;
    document.querySelector("#build")!.textContent = `Super Render ${config.rendererVersion} · ${scene.generation}`;
    if (select("post").value === "saved") {
      select("aa").value = scene.postProcessing?.antialiasing ?? "graphics";
      for (const key of gradeKeys) input(key).value = String(scene.postProcessing?.colorAdjustment?.[key] ?? neutralColorAdjustment[key]);
    }
  };
  sceneInput.addEventListener("change", showScene);
  showScene();
  const updatePostFields = () => {
    for (const field of [select("aa"), ...gradeKeys.map(input)]) field.disabled = select("post").value !== "custom";
  };
  select("post").addEventListener("change", updatePostFields);
  updatePostFields();
  show("Ready");
  runButton.disabled = false;

  let report: Report | undefined;
  let displayed: PublishedScene | undefined;
  window.addEventListener("pagehide", () => { void displayed?.dispose(); }, { once: true });
  async function execute(scene: BenchmarkScene, tier: GraphicsPreset, backend: Backend, settings: RunSettings, interactive = false) {
    if (runButton.disabled) throw Error("A benchmark run is already in progress.");
    form.inert = runButton.disabled = download.disabled = true;
    try {
      const previous = displayed;
      displayed = undefined;
      await previous?.dispose();
      report = await run(scene, tier, backend, settings, interactive ? world => { displayed = world; } : undefined);
      const gpu = report.gpu.ms ? `${report.gpu.ms.p95.toFixed(2)} ms GPU p95` : `GPU timing ${report.gpu.method}`;
      show(`${scene.label} · ${label(tier)} · ${backend.toUpperCase()} · ${report.bufferWidth}×${report.bufferHeight} · ${report.fps.toFixed(1)} FPS ${report.mode} · ${report.cpuMs.p95.toFixed(2)} ms CPU p95 · ${gpu}`);
      download.disabled = false;
      return report;
    } catch (error) {
      show(String(error));
      throw error;
    } finally { form.inert = runButton.disabled = false; }
  }
  window.runCourtyardBenchmark = (project, tier, backend) => {
    const scene = scenes.get(project);
    if (!scene) throw Error("Unknown benchmark scene " + project);
    sceneInput.value = project;
    showScene();
    tierInput.value = tier;
    rendererInput.value = backend;
    return execute(scene, tier, backend, { ...config, postProcessing: scene.postProcessing });
  };
  form.addEventListener("submit", event => {
    event.preventDefault();
    try {
      const scene = selectedScene();
      void execute(scene, tierInput.value as GraphicsPreset, rendererInput.value as Backend, readSettings(config, scene), true).catch(() => {});
    } catch (error) { show(String(error)); }
  });
  download.addEventListener("click", () => {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2) + "\n"], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `courtyard-${report.project}-${report.tier}-${report.backend}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

void main().catch(error => show(String(error)));
