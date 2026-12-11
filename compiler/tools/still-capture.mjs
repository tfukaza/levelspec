import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { PNG } from "pngjs";
import { isShaderFailure, launchBrowser, waitForFrames } from "./browser.mjs";
import { artifactLocation } from "./delivery/artifact-location.mjs";
import { renameForPublication } from "./delivery/immutable-file.mjs";
import { writePostProcessingQuery } from "../adapters/three/src/postProcessing.ts";

export function listening(server, exited) {
  return new Promise((done, fail) => {
    const lines = createInterface({ input: server.stderr });
    const timer = setTimeout(() => fail(Error("Timed out starting the native viewer.")), 15000);
    lines.on("line", line => {
      const location = /^Native Studio listening at (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);
      if (location) { clearTimeout(timer); done(location[1]); }
      else process.stderr.write(line + "\n");
    });
    exited.then(([code]) => {
      clearTimeout(timer);
      fail(Error(`Native viewer exited with status ${code}.`));
    }, error => { clearTimeout(timer); fail(error); });
  });
}

export async function captureStill({ executable, entry, output, view, width, height, scale = 1,
  ui, timeout = 180000, renderer, draft = false, ao = "auto", aa, preset = "high", delivery,
  profile, reflectionFloor, postProcessing, signal, beforePublish }) {
  signal?.throwIfAborted();
  const artifact = artifactLocation(entry);
  const server = spawn(executable, ["serve", "--artifacts", artifact.root,
    ...(ui ? ["--ui", resolve(ui)] : [])], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  const exited = once(server, "close");
  exited.catch(() => {});
  let browser;
  const cancel = () => { server.kill(); void browser?.close().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const origin = await listening(server, exited);
    signal?.throwIfAborted();
    browser = await launchBrowser({ webgpu: renderer === "webgpu" });
    signal?.throwIfAborted();
    const page = await browser.newPage({ reducedMotion: "reduce",
      viewport: { width: width * scale, height: height * scale }, deviceScaleFactor: 1 });
    const shaderFailure = Promise.withResolvers();
    let firstShaderFailure;
    page.on("console", message => {
      const detail = message.text();
      if (!firstShaderFailure && isShaderFailure(detail)) {
        firstShaderFailure = Error(`${renderer} rejected a shader program for ${view.id}.\n${detail}`);
        shaderFailure.resolve(firstShaderFailure);
      }
    });
    page.setDefaultTimeout(timeout);
    page.setDefaultNavigationTimeout(timeout);
    const query = new URLSearchParams({
      [draft ? "scene" : "gltf"]: `/artifacts/${artifact.entry}`,
      renderer, ...(ao === "auto" && profile ? {} : { ao }), ...(aa === undefined ? {} : { aa }), gpuprobe: "",
      ...(profile ? { profile: JSON.stringify(profile) } : { graphics: preset, platform: "baseline" }),
      ...(profile ? {} : { warmup: "off", firstframeshaders: "off" }), ...(delivery || profile ? {} : { lod: "off" }),
      camera: view.position.join(","), target: view.target.join(","), projection: view.projection ?? "perspective",
    });
    if (view.fov !== undefined) query.set("fov", view.fov);
    if (view.viewHeight !== undefined) query.set("view-height", view.viewHeight);
    if (view.roll !== undefined) query.set("roll", view.roll);
    if (reflectionFloor && renderer === "webgl") query.set("planar-reflection", reflectionFloor);
    writePostProcessingQuery(query, postProcessing);
    await page.goto(origin + "/native.html?" + query, { waitUntil: "domcontentloaded" });
    await page.addStyleTag({ content: `header, .caption { display: none !important; }
      main.file-preview { height: 100dvh !important; }
      body.native-project-view { display: block; }` });
    const status = page.locator('#status:is([data-state="ready"], [data-state="error"])');
    const failure = await Promise.race([status.waitFor({ state: "attached", timeout }), shaderFailure.promise]);
    if (failure) throw failure;
    if (await status.getAttribute("data-state") !== "ready") {
      const detail = draft && await page.locator("#diagnostics").textContent();
      throw Error([await status.textContent(), detail].filter(Boolean).join(" "));
    }
    const drawn = await page.evaluate(async draftMode => {
      if (draftMode) {
        const host = document.querySelector("#viewport");
        const gl = host.querySelector("canvas").getContext("webgl2");
        return { backend: host.dataset.backend, canvasSamples: gl?.getParameter(gl.SAMPLES) || 1 };
      }
      const view = window.__worldSpecView;
      view.render();
      await view.settle?.();
      const textures = view.textureStats?.();
      if (textures?.failed) {
        const failures = textures.failures?.map(({ material, slots, reason }) =>
          `${material || "(unnamed material)"} [${slots.join(", ")}]: ${reason}`).join("\n");
        throw Error(`The requested view is missing ${textures.failed} near texture sets.\n${failures ?? ""}`);
      }
      const gl = view.backend === "webgl" && view.renderer.getContext();
      return { backend: view.backend, preset: view.graphics.preset, graphics: view.graphics,
        canvasSamples: gl ? gl.getParameter(gl.SAMPLES) || 1 : view.renderer.samples || 1 };
    }, draft);
    if (drawn.backend !== renderer) throw Error(`Requested ${renderer}, but the viewer rendered using ${drawn.backend}.`);
    if (!draft && drawn.preset !== preset) throw Error(`Requested ${preset}, but the viewer used graphics preset ${drawn.preset}.`);
    await waitForFrames(page);
    const canvas = page.locator("#viewport canvas");
    const drawingBuffer = await canvas.evaluate(element => [element.width, element.height]);
    const renderScale = profile ? drawn.graphics.renderScale : 1;
    const expected = [width, height].map(size => Math.floor(size * scale * renderScale));
    if (drawingBuffer.some((size, i) => size !== expected[i])) {
      throw Error(`Viewer rendered ${drawingBuffer.join("×")} pixels, expected ${expected.join("×")}.`);
    }
    const screenshot = await canvas.screenshot();
    if (firstShaderFailure) throw firstShaderFailure;
    const result = scale === 1 ? screenshot : PNG.sync.write(downsample(PNG.sync.read(screenshot), width, height, scale));
    await mkdir(dirname(resolve(output)), { recursive: true });
    const staged = `${output}.${randomUUID()}.tmp`;
    try {
      await writeFile(staged, result, { flag: "wx" });
      await beforePublish?.();
      signal?.throwIfAborted();
      await renameForPublication(staged, output);
    } finally { await rm(staged, { force: true }); }
    return { output, view: view.id, renderer, preset, ...(delivery ? { delivery } : {}), width, height, drawingBuffer,
      ...(profile && { profile, settings: drawn.graphics }), ambientOcclusion: ao, antialiasing: aa ?? postProcessing?.antialiasing ?? "preset",
      ...(postProcessing ? { postProcessing } : {}), ...(reflectionFloor && renderer === "webgl" ? { planarReflectionFloor: reflectionFloor } : {}),
      canvasSamples: drawn.canvasSamples, samplesPerPixel: scale * scale };
  } finally {
    signal?.removeEventListener("abort", cancel);
    try { await browser?.close(); }
    finally { server.kill(); await exited.catch(() => {}); }
  }
}

function downsample(source, width, height, scale) {
  const image = new PNG({ width, height });
  const linear = Array.from({ length: 256 }, (_, code) => {
    const value = code / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  const encode = value => Math.round(255 * (value <= .0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - .055));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const target = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        let sum = 0;
        for (let sy = 0; sy < scale; sy++) {
          for (let sx = 0; sx < scale; sx++) {
            const sample = ((y * scale + sy) * source.width + x * scale + sx) * 4;
            sum += linear[source.data[sample + channel]];
          }
        }
        image.data[target + channel] = encode(sum / (scale * scale));
      }
      image.data[target + 3] = 255;
    }
  }
  return image;
}
