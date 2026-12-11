import init, { Authoring } from "../../generated/wasm/superspec_wasm.js";
import { WebGpuMaterialBake } from "../../browser/renderer/material-bake.webgpu.ts";
import { portableMap, readUpload, type DeliveredReceiver } from "./color-bake.webgpu.fixture.ts";

const outputs = ["baseColor", "properties"] as const;
type Role = typeof outputs[number];
const ROWS_PER_UPLOAD = 128;

export async function benchmarkComputeBatches(delivered: DeliveredReceiver) {
  await init();
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw Error("The compute benchmark requires a WebGPU adapter.");
  const device = await adapter.requestDevice();
  const source = JSON.stringify(delivered.project);
  const makeCompiler = () => {
    const compiler = new Authoring();
    compiler.set_asset("test-scene.glb", Uint8Array.from(atob(delivered.model), value => value.charCodeAt(0)));
    return compiler;
  };
  const reference = makeCompiler();
  try {
    const cpuStarted = performance.now();
    const glb = reference.export_project(source, 1, false);
    const cpuFullGlbMs = performance.now() - cpuStarted;
    openProject(reference, source);
    const first = readUpload(reference, reference.stage_open_project_compute_bake_rows(delivered.mesh, 3, "baseColor", 0, 1));
    const { width, atlasHeight: height } = first;
    if (!height || width * height < 128 * 1024 || width * height > 1024 * 1024 || height < 2 * ROWS_PER_UPLOAD)
      throw Error(`Expected a large bounded test atlas, got ${width} × ${height}.`);
    const cpuPixels = {
      baseColor: await portableMap(glb, delivered.mesh, "baseColorTexture", width, height),
      properties: await portableMap(glb, delivered.mesh, "metallicRoughnessTexture", width, height),
    };
    // Prime the driver and Wasm JIT. Each measured trial still opens a fresh
    // compiler and creates its own GPU pipelines.
    const warmup = makeCompiler();
    try {
      await runTrial(warmup, device, source, delivered.mesh, width, height, 4);
    } finally {
      warmup.free();
    }
    const trials = [];
    let sequentialPixels: Record<Role, Uint8ClampedArray<ArrayBuffer>> | undefined;
    for (const inFlight of [1, 4, 4, 1, 1, 4]) {
      const compiler = makeCompiler();
      try {
        const trial = await runTrial(compiler, device, source, delivered.mesh, width, height, inFlight);
        const differences = {
          baseColor: checkPixels("baseColor", trial.images.baseColor, cpuPixels, sequentialPixels),
          properties: checkPixels("properties", trial.images.properties, cpuPixels, sequentialPixels),
        };
        sequentialPixels ??= trial.images;
        trials.push({ ...trial.timings, differences });
      } finally {
        compiler.free();
      }
    }
    return { adapter: adapter.info.description || adapter.info.vendor, width, height, cpuFullGlbMs, trials };
  } finally {
    reference.free();
    device.destroy();
  }
}

function openProject(compiler: Authoring, source: string) {
  const reply = JSON.parse(compiler.open_project_fields(source, 2));
  if (!reply.success) throw Error(JSON.stringify(reply.diagnostics));
}

async function runTrial(compiler: Authoring, device: GPUDevice, source: string, mesh: string, width: number, height: number, inFlight: number) {
  const bake = new WebGpuMaterialBake(device);
  let revision = 3;
  const started = performance.now();
  openProject(compiler, source);
  let prepareMs = performance.now() - started;
  let gpuPassMs = 0, pngMs = 0;
  const images = {} as Record<Role, Uint8ClampedArray<ArrayBuffer>>;
  const pngBytes = {} as Record<Role, number>;
  for (const output of outputs) {
    const pixels = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row += ROWS_PER_UPLOAD * inFlight) {
      const jobs = [];
      const staged = performance.now();
      for (let start = row; start < Math.min(height, row + ROWS_PER_UPLOAD * inFlight); start += ROWS_PER_UPLOAD) {
        jobs.push(readUpload(compiler, compiler.stage_open_project_compute_bake_rows(
          mesh, revision++, output, start, Math.min(ROWS_PER_UPLOAD, height - start),
        )));
      }
      prepareMs += performance.now() - staged;
      const dispatched = performance.now();
      // Each group submits bounded row windows together on the same device and shares its pipelines.
      const results = await Promise.all(jobs.map(job => bake.run(job)));
      gpuPassMs += performance.now() - dispatched;
      for (const [index, result] of results.entries()) {
        const job = jobs[index];
        const offset = (job.rowStart ?? 0) * width * 4;
        if (result.properties) pixels.set(result.properties, offset);
        else packColor(pixels, offset, result.values, job.samples, job.samples.length / (job.width * job.height));
      }
    }
    const encoding = performance.now();
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.putImageData(new ImageData(pixels, width, height), 0, 0);
    pngBytes[output] = (await canvas.convertToBlob({ type: "image/png" })).size;
    pngMs += performance.now() - encoding;
    images[output] = pixels;
  }
  return { images, timings: { inFlight, pipelines: bake.compiled, prepareMs, gpuPassMs, pngMs, totalMs: performance.now() - started, pngBytes } };
}

function packColor(pixels: Uint8ClampedArray, offset: number, values: Float32Array, samples: Float32Array, stride: number) {
  for (let at = 0; at < values.length; at += 4) {
    if (!samples[at / 4 * stride]) continue;
    for (let channel = 0; channel < 3; channel++) {
      const value = values[at + channel];
      if (!Number.isFinite(value)) throw Error(`Nonfinite base color at channel ${offset + at + channel}.`);
      const srgb = value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
      pixels[offset + at + channel] = Math.round(255 * srgb);
    }
    pixels[offset + at + 3] = 255;
  }
}

function checkPixels(
  output: Role, pixels: Uint8ClampedArray, cpu: Record<Role, Uint8ClampedArray>,
  sequential: Record<Role, Uint8ClampedArray> | undefined,
) {
  let changedBytes = 0, maxDelta = 0;
  for (let at = 0; at < pixels.length; at++) {
    if (sequential && pixels[at] !== sequential[output][at])
      throw Error(`Concurrent submissions changed ${output} byte ${at}.`);
    const delta = Math.abs(pixels[at] - cpu[output][at]);
    changedBytes += Number(delta !== 0);
    maxDelta = Math.max(maxDelta, delta);
  }
  return { changedBytes, maxDelta };
}
