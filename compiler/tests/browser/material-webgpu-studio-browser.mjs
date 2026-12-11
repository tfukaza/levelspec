import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PNG } from "pngjs";
import { preview } from "vite";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { buildProject, linkedImage, withLinkedPaintImage, withLinkedReceiverCoordinates } from "../studio/test-scene/build.mjs";
import { checkKuwaharaBoundary } from "../studio/test-scene/screen-filter.mjs";
import { checkLinkedVirtualSky } from "../studio/test-scene/linked-virtual-sky.mjs";
import { checkLinkedSpecular } from "../studio/test-scene/linked-specular.mjs";
import { checkLinkedReflection } from "../studio/test-scene/linked-reflection.mjs";
import { checkLinkedEnvironmentLook } from "../studio/test-scene/linked-environment-look.mjs";
import { checkLinkedSatin } from "../studio/test-scene/linked-satin.mjs";
import { checkEdgeGlintEnergy, checkEdgeGlintFootprint, readPublishedWebGlFrame } from "../studio/test-scene/edge-glint-shape.mjs";
import { checkOrderedLayerEdit } from "../studio/test-scene/ordered-layer-edit.mjs";

const { project } = buildProject(64, undefined, { batches: false, authoredUvs: true });
const entry = "studio-live.material.ts";
const paint = "painted-ground.material.ts";
const source = `import { defineMaterial, mul, param, uv, vec3 } from "@superspec/material/v1";
const gain = param.scalar({ label: "Red gain", default: 0.22, range: [0, 1] });
export default defineMaterial({ base: { baseColor: vec3(gain, 0.15, 0.2),
  height: mul(uv.x, 0.01), roughness: 0.6 } });`;
project.entry = entry;
project.style = { version: 1, finish: { ambientOcclusion: false } };
project.modules = { [entry]: source, [paint]: await readFile(new URL(`../studio/test-scene/materials/${paint}`, import.meta.url), "utf8") };
project.materials = project.materials.map(material => ({ ...material, entry: material.id === "concrete-slab" ? paint : entry, parameters: {} }));
for (const asset of Object.keys(project.assets)) if (asset !== "test-scene.glb") delete project.assets[asset];
withLinkedPaintImage(project);

function reviseGlb(glb, edit) {
  const jsonEnd = 20 + glb.readUInt32LE(12);
  const document = JSON.parse(glb.toString("utf8", 20, jsonEnd));
  edit(document);
  const encoded = Buffer.from(JSON.stringify(document));
  const json = Buffer.alloc(Math.ceil(encoded.length / 4) * 4, 32);
  encoded.copy(json);
  const header = Buffer.from(glb.subarray(0, 20));
  header.writeUInt32LE(header.length + json.length + glb.length - jsonEnd, 8);
  header.writeUInt32LE(json.length, 12);
  return Buffer.concat([header, json, glb.subarray(jsonEnd)]);
}

const server = process.env.STUDIO_URL ? undefined : await preview({ configFile: false, build: { outDir: resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor") },
  preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
  await page.addInitScript(() => {
    window.__webGpuPipelines = 0;
    window.__programImageUploads = 0;
    if (!globalThis.GPUDevice) return;
    const copy = GPUQueue.prototype.copyExternalImageToTexture;
    GPUQueue.prototype.copyExternalImageToTexture = function(source, ...rest) {
      if (source.source instanceof ImageBitmap && source.source.width === 7 && source.source.height === 3) window.__programImageUploads++;
      return copy.call(this, source, ...rest);
    };
    for (const method of ["createRenderPipeline", "createRenderPipelineAsync"]) {
      const create = GPUDevice.prototype[method];
      GPUDevice.prototype[method] = function (...args) {
        window.__webGpuPipelines++;
        return create.apply(this, args);
      };
    }
  });
  const status = page.locator("#status"), host = page.locator("#viewport");
  const canvas = host.locator("canvas[data-renderer=webgpu]");
  const ready = async (follows = 0) => {
    await page.waitForFunction(revision => {
      const state = document.getElementById("status").dataset.state;
      return state === "error" || state === "ready" && +document.getElementById("viewport").dataset.inputRevision > revision;
    }, follows, { timeout: 120000 });
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    await waitForFrames(page);
  };
  const revision = async () => +(await host.getAttribute("data-input-revision"));
  const origin = process.env.STUDIO_URL ?? `http://127.0.0.1:${server.httpServer.address().port}`;
  const query = new URLSearchParams({ renderer: "webgpu", gpuprobe: "" });
  if (process.env.STUDIO_BACKEND) query.set("backend", process.env.STUDIO_BACKEND);
  await page.goto(`${origin}/geometry.html?${query}`);
  await ready();
  const baseline = await revision();
  await page.locator("#open-project").setInputFiles({ name: "test-scene.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(project)) });
  await ready(baseline);
  assert.equal(await host.getAttribute("data-backend"), "webgpu");
  assert.equal(await host.getAttribute("data-backend-error"), null);
  assert.match(await status.textContent(), /WebGPU shader preview/);
  assert.ok(await canvas.isVisible());
  const assertShadowMapReleased = () => page.evaluate(() => {
    const view = window.__scene, target = view.editableRenderer.sunShadow.depthTarget;
    return !!target && view.lights.sun.shadow.map === target;
  }).then(leaked => assert.equal(leaked, false, "The shared sun may carry the WebGPU map only while it draws."));
  await assertShadowMapReleased();
  const originalStyle = await page.evaluate(() => window.__scene.authoredLighting.style);
  const outlineFrame = async (outline, exclude) => {
    const submissions = await page.evaluate(({ outline, exclude }) => {
      const view = window.__scene;
      const original = view.authoredLighting;
      const style = { ...original.style, post: ["bloom"], edges: { ...original.style.edges, outline } };
      for (const mesh of view.editableLook.materials.keys()) {
        const sources = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of sources) {
          if (exclude) material.userData.worldSpecOutline = false;
          else delete material.userData.worldSpecOutline;
        }
      }
      view.setLighting(original.record, style, original.city);
      const renderer = view.editableRenderer.renderer;
      const originalRender = renderer.render;
      const sourceDraw = renderer.getRenderObjectFunction();
      const types = [];
      renderer.render = function (scene, camera) {
        if (scene === view.scene && camera === view.camera) {
          types.push(this.getRenderObjectFunction() === sourceDraw ? "color" : "exclusion-depth");
        }
        return originalRender.call(this, scene, camera);
      };
      try { view.measureFrame(); }
      finally { renderer.render = originalRender; }
      return types;
    }, { outline, exclude });
    await waitForFrames(page, 2);
    return { pixels: PNG.sync.read(await canvas.screenshot()).data, submissions };
  };
  const withoutOutline = await outlineFrame(false, false);
  const withOutline = await outlineFrame(true, false);
  const excludedOutline = await outlineFrame(true, true);
  let outlinePixels = 0;
  for (let i = 0; i < withOutline.pixels.length; i += 4) {
    if (withOutline.pixels[i] !== withoutOutline.pixels[i]) outlinePixels++;
  }
  assert.ok(outlinePixels > 100, `The perspective outline changed only ${outlinePixels} Rustwater pixels.`);
  assert.deepEqual(excludedOutline.pixels, withoutOutline.pixels, "Exclusions on the replaced source materials should remove the ink.");
  assert.deepEqual(withoutOutline.submissions, ["color"], "A bloom baseline should submit one color scene.");
  assert.deepEqual(withOutline.submissions, withoutOutline.submissions, "Outline should share the first color and depth scene.");
  assert.deepEqual(excludedOutline.submissions.toSorted(), ["color", "exclusion-depth"], "Exclusions should add only the selected depth draw.");
  const recovered = await page.evaluate(() => {
    const view = window.__scene, renderer = view.editableRenderer.renderer;
    const draw = renderer.getRenderObjectFunction(), originalRender = renderer.render;
    const state = () => [renderer.getRenderTarget(), renderer.getMRT(), renderer.getRenderObjectFunction(),
      renderer.xr.enabled, renderer.toneMapping, renderer.outputColorSpace, renderer.autoClear, renderer.autoClearColor,
      renderer.autoClearDepth, renderer.autoClearStencil, renderer.opaque, renderer.transparent, renderer.contextNode,
      renderer.lighting, renderer.shadowMap.enabled, view.camera.layers.mask, view.scene.name,
      view.scene.background, view.scene.backgroundNode, view.scene.overrideMaterial,
      ...Array.from(view.editableLook.materials.keys(), mesh => mesh.material)];
    const before = state(), error = new Error("interrupted outline depth");
    let thrown = false;
    renderer.render = function (scene, camera) {
      if (scene === view.scene && camera === view.camera && this.getRenderObjectFunction() !== draw) throw error;
      return originalRender.call(this, scene, camera);
    };
    try { view.measureFrame(); }
    catch (problem) { if (problem !== error) throw problem; thrown = true; }
    finally { renderer.render = originalRender; }
    const actual = state();
    const restored = before.every((value, i) => actual[i] === value);
    view.measureFrame();
    return { thrown, restored };
  });
  assert.deepEqual(recovered, { thrown: true, restored: true }, "An exclusion draw failure should restore the borrowed frame state.");
  await waitForFrames(page, 2);
  assert.ok(PNG.sync.read(await canvas.screenshot()).data.equals(excludedOutline.pixels), "Retry should reproduce the previously selected frame.");
  await page.evaluate(style => {
    const view = window.__scene;
    for (const mesh of view.editableLook.materials.keys()) {
      const sources = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const material of sources) delete material.userData.worldSpecOutline;
    }
    view.setLighting(view.authoredLighting.record, style, view.authoredLighting.city);
  }, originalStyle);
  const specular = await page.evaluate(async () => {
    const view = window.__scene;
    const original = view.authoredLighting;
    const renderer = view.editableRenderer.renderer, sun = view.lights.sun;
    const intensity = sun.intensity, position = sun.position.clone();
    for (const mesh of view.editableLook.materials.keys()) {
      for (const material of [mesh.material].flat()) delete material.userData.worldSpecOutline;
    }
    const read = async (active, lit) => {
      const style = { ...original.style, edges: { ...original.style.edges, outline: true, specularOutlines: active } };
      view.setLighting(original.record, style, original.city);
      // Put the sun above the bench to isolate a deliberate PBR highlight
      // from the scene's usual grazing light.
      const direction = view.camera.position.clone();
      direction.set(-direction.x, -direction.y, 20).setLength(40);
      sun.position.copy(sun.target.position).add(direction);
      sun.intensity = lit ? 128 : 0;
      let target, sceneDraws = 0;
      const draw = renderer.render;
      renderer.render = function(scene, camera) {
        if (scene === view.scene && camera === view.camera) {
          sceneDraws++;
          target = this.getRenderTarget();
        }
        return draw.call(this, scene, camera);
      };
      try { view.measureFrame(); }
      finally { renderer.render = draw; }
      const layers = target?.textures.map(texture => texture.name) ?? [];
      const index = layers.indexOf("outlineSpecular");
      if (index < 0) return { layers, sceneDraws };
      const { width, height, samples } = target;
      const mask = await renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, index);
      const stride = Math.ceil(width / 128) * 128;
      let nonzero = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) nonzero += Number(mask[y * stride + x] > 0);
      return { layers, sceneDraws, samples, nonzero };
    };
    try { return { off: await read(false, true), on: await read(true, true), dark: await read(true, false) }; }
    finally {
      sun.intensity = intensity;
      sun.position.copy(position);
      view.setLighting(original.record, original.style, original.city);
      view.measureFrame();
    }
  });
  assert.equal(specular.off.layers.includes("outlineSpecular"), false, "Ordinary outlines do not allocate the specular layer.");
  assert.equal(specular.on.sceneDraws, 1, "The specular mask should be written in the scene's one color pass.");
  assert.equal(specular.on.samples, 4);
  assert.ok(specular.on.nonzero > (specular.dark.nonzero ?? 0) + 100, `Sunlit Rustwater specular coverage ${JSON.stringify(specular)}`);
  await waitForFrames(page);
  const accepted = await revision();
  const corrupt = { ...project, assets: { ...project.assets, [linkedImage]: Buffer.from("Missing PNG image bytes").toString("base64") } };
  const openImageProject = value => page.locator("#open-project").setInputFiles({ name: "rustwater-image.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(value)) });
  await openImageProject(corrupt);
  await page.waitForFunction(() => document.getElementById("status").dataset.state === "error", {}, { timeout: 120000 });
  assert.ok((await status.textContent()).includes(`Could not decode material image ${linkedImage}`), await status.textContent());
  assert.equal(await revision(), accepted);
  assert.ok(await canvas.isVisible());
  await assertShadowMapReleased();
  await openImageProject(project);
  await ready(accepted);
  await assertShadowMapReleased();
  let publishedGlb;
  if (process.env.MATERIAL_WGSL_GLB_OUTPUT) publishedGlb = await readFile(process.env.MATERIAL_WGSL_GLB_OUTPUT);
  else {
    await page.locator("#export-ktx2").uncheck();
    const download = page.waitForEvent("download", { timeout: 120000 });
    await page.locator("#export-glb").click();
    publishedGlb = await readFile(await (await download).path());
    await ready(baseline);
  }
  const before = await page.evaluate(() => ({
    pipelines: window.__webGpuPipelines, packet: document.getElementById("viewport").dataset.revision,
    draws: window.__scene.measureFrame(),
  }));
  assert.ok(before.pipelines > 0);
  assert.ok(before.draws.calls > 0 && before.draws.triangles > 0);
  const original = await canvas.screenshot();
  const gain = page.getByRole("spinbutton", { name: "Red gain", exact: true });
  const editing = await revision();
  await gain.fill("0.9");
  await gain.press("Tab");
  await ready(editing);
  assert.match(await status.textContent(), /Material parameters updated/);
  const after = await page.evaluate(() => ({
    pipelines: window.__webGpuPipelines, packet: document.getElementById("viewport").dataset.revision,
    draws: window.__scene.measureFrame(),
  }));
  assert.deepEqual(after, before, "The uniform edit should consume neither new GPU pipelines nor a scene packet.");
  const edited = await canvas.screenshot();
  assert.notDeepEqual(edited, original, "The hardware viewport should show the edited uniform.");
  const occlusion = page.locator("#lighting-ao");
  await occlusion.evaluate(input => {
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitForFrames(page);
  assert.equal(await host.getAttribute("data-backend"), "webgpu");
  assert.equal(await host.getAttribute("data-revision"), before.packet);
  const shaded = await canvas.screenshot();
  assert.notDeepEqual(shaded, edited, "The authored occlusion pass should change the same hardware viewport.");
  // A valid MaterialSpec that currently needs a CPU field cannot be linked in this per-pixel preview.
  const unsupported = source.replace("defineMaterial, mul", "defineMaterial, external, mul")
    .replace("roughness: 0.6", "roughness: external('dust', 0.6)");
  await page.locator("#code").fill(unsupported);
  await page.waitForFunction(() => document.getElementById("status").dataset.state === "error");
  assert.match(await status.textContent(), /studio-live\.material\.ts:\d+:\d+.*WGSL preview/);
  assert.equal(await host.getAttribute("data-backend"), "webgpu");
  assert.equal(await host.getAttribute("data-revision"), before.packet);
  assert.deepEqual(await canvas.screenshot(), shaded, "A source-linked binding error should preserve the last accepted frame.");
  const paintCounts = async (image) => page.evaluate(async encoded => {
    const png = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([png], { type: "image/png" }));
    const capture = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = capture.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = context.getImageData(0, 0, capture.width, capture.height).data;
    const srgb = color => color.map(value => Math.round(255 * (1.055 * value ** (1 / 2.4) - 0.055)));
    const lit = srgb([0.62, 0.55, 0.4]), shade = srgb([0.18, 0.2, 0.32]);
    const near = (at, color) => color.every((value, channel) => Math.abs(pixels[at + channel] - value) <= 2);
    const counts = { lit: 0, shade: 0 };
    for (let at = 0; at < pixels.length; at += 4) {
      if (near(at, lit)) counts.lit++;
      if (near(at, shade)) counts.shade++;
    }
    return counts;
  }, (image ?? await canvas.screenshot()).toString("base64"));
  const [plainPigment, occludedPigment] = await Promise.all([paintCounts(edited), paintCounts(shaded)]);
  for (const channel of ["lit", "shade"]) {
    assert.ok(Math.abs(plainPigment[channel] - occludedPigment[channel]) < 300,
      `Authored paint excludes ambient occlusion: ${JSON.stringify({ plainPigment, occludedPigment })}`);
  }
  await occlusion.evaluate(input => {
    input.checked = false;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await waitForFrames(page);
  const settleCastFrame = async (casting) => {
    await waitForFrames(page);
    const actual = await page.evaluate(async () => {
      const view = window.__scene, host = view.editableRenderer, renderer = host.renderer;
      const sun = view.lights.sun;
      // Draw the accepted state, then count two unchanged frames.
      view.measureFrame();
      const submissions = [];
      const draw = renderer.render;
      for (let i = 0; i < 2; i++) {
        // Three's scene pass is evaluated at most once per renderer frame.
        await new Promise(resolve => requestAnimationFrame(resolve));
        let color = 0, depth = 0;
        renderer.render = function (scene, camera) {
          if (scene === view.scene && camera === view.camera) color++;
          if (camera === sun.shadow.camera) depth++;
          return draw.call(this, scene, camera);
        };
        try { view.measureFrame(); }
        finally { renderer.render = draw; }
        submissions.push({ color, depth });
      }
      await renderer.backend.device.queue.onSubmittedWorkDone();
      return { cast: sun.castShadow, enabled: renderer.shadowMap.enabled, submissions };
    });
    assert.deepEqual(actual, { cast: casting, enabled: casting, submissions: [{ color: 1, depth: 0 }, { color: 1, depth: 0 }] });
    return canvas.screenshot();
  };
  const shadowFilter = value => page.locator("#lighting-cast-shadow-filter").evaluate((select, value) => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
  const castsShadows = value => page.locator("#lighting-shadows").evaluate((input, value) => {
    input.checked = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
  const castPixels = await settleCastFrame(true), cast = await paintCounts(castPixels);
  await castsShadows(false);
  const uncast = await paintCounts(await settleCastFrame(false));
  await castsShadows(true);
  assert.deepEqual(await paintCounts(await settleCastFrame(true)), cast, "Re-enabling the same cast filter must recover its map.");
  const warmedCast = await page.evaluate(async () => {
    const view = window.__scene, presenter = view.editableRenderer, renderer = presenter.renderer;
    const [receiver, source] = [...view.editableLook.materials].find(([, material]) => material.userData.materialSpecPaint);
    const frames = new Map();
    for (const receives of [false, true]) {
      const mesh = receiver.clone(false), material = source.clone();
      mesh.receiveShadow = receives;
      // Give each stage a distinct fragment module even when the original is warm.
      material.paintedOutputNode = material.paintedOutputNode.mul(receives ? 0.99 : 0.98);
      frames.set(mesh, material);
    }
    const frame = view.editableFrame(), shadow = view.lights.sun.shadow;
    const filter = shadow.filterNode, hasFilter = Object.hasOwn(shadow, "filterNode"), map = shadow.map;
    const device = renderer.backend.device, createShader = device.createShaderModule;
    const modules = [];
    device.createShaderModule = function (description) {
      const code = description.code;
      if (code.includes("ms_material_resolve_band")) {
        modules.push({ compares: code.includes("textureSampleCompare"), painted: code.includes("cityPaintPlanar") });
      }
      return createShader.call(device, description);
    };
    const compile = renderer.compileAsync;
    renderer.compileAsync = async function (...args) {
      // Observe the first shadow receiver after the caller releases its state
      // and a nonreceiving material consumes a renderer build turn.
      await Promise.resolve();
      return compile.apply(this, args);
    };
    try {
      await presenter.prepare(frames, { ...frame, style: { ...frame.style, shadow: { ...frame.style.shadow, cast: "painted" } } }, () => true);
      return { modules, filterRestored: shadow.filterNode === filter && Object.hasOwn(shadow, "filterNode") === hasFilter,
        mapRestored: shadow.map === map };
    } finally {
      renderer.compileAsync = compile;
      device.createShaderModule = createShader;
      for (const material of frames.values()) material.dispose();
    }
  });
  assert.deepEqual(warmedCast.modules, [{ compares: false, painted: false }, { compares: true, painted: true }],
    `Delayed painted warmup: ${JSON.stringify(warmedCast)}`);
  assert.ok(warmedCast.filterRestored && warmedCast.mapRestored, "Preparing a painted draft must leave the shared light unchanged.");

  await shadowFilter("painted");
  const filteredPixels = await settleCastFrame(true), filtered = await paintCounts(filteredPixels);
  assert.notDeepEqual(filteredPixels, castPixels, "The authored cast-shadow filter should change the visible edges.");
  await castsShadows(false);
  assert.deepEqual(await paintCounts(await settleCastFrame(false)), uncast, "Disabling each filter must recover the same painted slab.");
  await page.locator("#lighting-elevation").evaluate(input => {
    input.value = "15";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await waitForFrames(page);
  const low = await paintCounts();
  assert.ok(cast.lit > 1000 && cast.shade > 300 && uncast.lit > cast.lit && uncast.shade < cast.shade, `Live cast shadow paint: ${JSON.stringify({ cast, uncast })}`);
  assert.ok(filtered.lit > 1000 && filtered.shade > uncast.shade && filtered.lit < uncast.lit, `Filtered cast shadow paint: ${JSON.stringify({ filtered, uncast })}`);
  assert.ok(low.shade > 4000 && low.lit < uncast.lit, `Low sun paint: ${JSON.stringify(low)}`);
  assert.equal(await host.getAttribute("data-revision"), before.packet);
  assert.deepEqual(errors, []);
  if (process.env.SCREENSHOT) await canvas.screenshot({ path: process.env.SCREENSHOT });
  console.log(`Test Scene editable WebGPU reused ${after.pipelines} pipelines for a uniform edit and drew the live cast shadow ${JSON.stringify({ cast, filtered, uncast, low, warmedCast })}.`);
  {
    const glb = publishedGlb;
    const fallback = reviseGlb(glb, legacy => {
      for (const material of legacy.materials) if (material.extras?.materialSpec) delete material.extras.materialSpec.wgsl;
    });
    await page.route("**/authored-rustwater.glb", route => route.fulfill({ body: glb, contentType: "model/gltf-binary" }));
    await page.route("**/portable-rustwater.glb", route => route.fulfill({ body: fallback, contentType: "model/gltf-binary" }));
    const published = async (filename, shadows) => {
      const query = new URLSearchParams({ gltf: "/" + filename, gpuprobe: "", renderer: "webgpu", shadows });
      await page.goto(`${origin}/native.html?${query}`);
      await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
      assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
      assert.equal(await status.getAttribute("data-renderer"), "webgpu", await status.textContent());
      assert.equal(await status.getAttribute("data-appearance"), "standard");
      const linked = await page.evaluate(() => {
        const { scene, backend, renderer } = window.__worldSpecView;
        const painted = [];
        scene.traverse(object => {
          if (object.isMesh && object.material?.userData.materialSpecPaint) painted.push(object.name);
        });
        return { backend, gpu: renderer.backend.isWebGPUBackend === true, painted, pipelines: window.__webGpuPipelines,
          programImageUploads: window.__programImageUploads };
      });
      assert.ok(linked.gpu && linked.pipelines > 0 && linked.backend === "webgpu");
      return { linked, pigment: await paintCounts(await host.locator("canvas").screenshot()) };
    };
    const linked = await published("authored-rustwater.glb", "on");
    const noShadows = await published("authored-rustwater.glb", "off");
    const portable = await published("portable-rustwater.glb", "on");
    assert.equal(linked.linked.painted.length, 1, "The published painted slab alone uses a linked program.");
    assert.deepEqual(noShadows.linked.painted, linked.linked.painted);
    assert.deepEqual(portable.linked.painted, []);
    assert.equal(linked.linked.programImageUploads, 2, "The original image is uploaded in distinct authored color and data roles.");
    assert.equal(portable.linked.programImageUploads, 0);
    assert.ok(linked.pigment.lit > 1000 && linked.pigment.shade > 300, JSON.stringify(linked));
    assert.ok(noShadows.pigment.shade < linked.pigment.shade && noShadows.pigment.lit > linked.pigment.lit, JSON.stringify(noShadows));
    assert.ok(portable.pigment.shade < linked.pigment.shade, JSON.stringify(portable));
    assert.deepEqual(errors, []);
    console.log("Published Test Scene drew its linked paint and live shadow on WebGPU, and an older GLB drew its baked fallback.");
  }
  {
    let coordinates;
    if (process.env.MATERIAL_WGSL_RECEIVER_GLB_OUTPUT) coordinates = await readFile(process.env.MATERIAL_WGSL_RECEIVER_GLB_OUTPUT);
    else {
      await page.goto(`${origin}/geometry.html?${query}`);
      await ready();
      const previous = await revision();
      await page.locator("#open-project").setInputFiles({ name: "rustwater-receivers.json", mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(withLinkedReceiverCoordinates(structuredClone(project)))) });
      await ready(previous);
      await page.locator("#export-ktx2").uncheck();
      const download = page.waitForEvent("download", { timeout: 120000 });
      await page.locator("#export-glb").click();
      coordinates = await readFile(await (await download).path());
    }
    await page.route("**/receivers-rustwater.glb", route => route.fulfill({ body: coordinates, contentType: "model/gltf-binary" }));
    await page.goto(`${origin}/native.html?gltf=/receivers-rustwater.glb&gpuprobe&renderer=webgpu`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    assert.equal(await status.getAttribute("data-renderer"), "webgpu");
    const samples = await page.evaluate(() => {
      const { scene, camera, renderer } = window.__worldSpecView;
      const samples = [];
      const clip = value => Math.min(1, Math.max(0, value));
      const srgb = value => Math.round(255 * (1.055 * clip(value) ** (1 / 2.4) - 0.055));
      scene.updateMatrixWorld(true);
      scene.traverse(mesh => {
        const record = mesh.isMesh && mesh.material?.userData?.materialSpec?.wgsl;
        if (!record || !["uv", "anchored"].includes(record.mapping)) return;
        const frame = mesh.geometry.userData.materialSpecReceiver;
        const { position, normal, uv, _ms_uv: authored } = mesh.geometry.attributes;
        const indices = mesh.geometry.index;
        for (let i = 0; i < indices.count; i += 3) {
          const triangle = [0, 1, 2].map(corner => indices.getX(i + corner));
          for (const weights of [[1/3, 1/3, 1/3], [0.65, 0.2, 0.15], [0.2, 0.65, 0.15], [0.2, 0.15, 0.65]]) {
            const mean = (attribute, method) => triangle.reduce((sum, index, j) => sum + attribute[method](index) * weights[j], 0);
            const interpolate = attribute => camera.position.clone().set(mean(attribute, "getX"), mean(attribute, "getY"), mean(attribute, "getZ"));
            const world = interpolate(position).applyMatrix4(mesh.matrixWorld);
            const ndc = world.clone().project(camera);
            if (Math.abs(ndc.x) >= .98 || Math.abs(ndc.y) >= .98) continue;
            let color, incorrect;
            if (record.mapping === "uv") {
              const shade = (attribute, domain) => [mean(attribute, "getX") * domain * 0.31, mean(attribute, "getY") * 0.28 + 0.2, 0.92];
              color = shade(authored, 2.5);
              incorrect = [shade(uv, 2.5), shade(authored, 1)];
            } else {
              const n = interpolate(normal).transformDirection(mesh.matrixWorld);
              const authoredWorld = [world.x, -world.z, world.y], authoredNormal = [n.x, -n.z, n.y];
              // The fixture's anchor axes are [z, y, -x]. The shader chooses the facing projection.
              const [x, y, z] = authoredNormal.map(Math.abs);
              const alongZ = x >= Math.max(y, z) || y >= z;
              const anchored = alongZ ? authoredWorld[2] - frame.anchor.origin[2] : authoredWorld[1];
              color = [anchored * 0.14 + 0.27, 0.07, 0.83];
              incorrect = [[authoredWorld[2] * 0.14 + 0.27, 0.07, 0.83]];
            }
            const rgb = color.map(srgb), wrong = incorrect.map(value => value.map(srgb));
            if (wrong.some(value => value.every((channel, j) => Math.abs(channel - rgb[j]) <= 8))) continue;
            samples.push({ mapping: record.mapping, x: Math.round(renderer.domElement.width * (ndc.x + 1) / 2),
              y: Math.round(renderer.domElement.height * (1 - ndc.y) / 2), rgb });
          }
        }
      });
      return samples;
    });
    const picture = PNG.sync.read(await host.locator("canvas").screenshot());
    const matched = { uv: 0, anchored: 0 };
    const uvComparisons = [];
    for (const { mapping, x, y, rgb } of samples) {
      const start = (y * picture.width + x) * 4;
      const pixel = picture.data.subarray(start, start + 3);
      if (rgb.every((channel, j) => Math.abs(channel - pixel[j]) <= 4)) matched[mapping]++;
      if (mapping === "uv" && uvComparisons.length < 8) uvComparisons.push({ x, y, rgb, pixel: [...pixel] });
    }
    assert.ok(matched.uv >= 3 && matched.anchored >= 3, JSON.stringify({ matched, samples: samples.length, uvComparisons }));
    const relief = await page.evaluate(async () => {
      const { scene, camera, controls, render, settle } = window.__worldSpecView;
      const receivers = [];
      scene.traverse(object => {
        const material = object.isMesh && object.material;
        if (material?.userData?.materialSpec?.wgsl?.shader.relief && material.normalNode && material.lights) receivers.push(object);
        else if (object.isMesh) object.visible = false;
        if (object.isDirectionalLight) {
          object.position.set(0.7, 8, 1.2);
          object.intensity = 3;
          object.castShadow = false;
        }
      });
      if (receivers.length) {
        const receiver = receivers[0];
        receiver.geometry.computeBoundingBox();
        const center = receiver.geometry.boundingBox.getCenter(camera.position.clone()).applyMatrix4(receiver.matrixWorld);
        camera.position.copy(center).add(camera.position.clone().set(2.2, 1.9, 2.7));
        controls.target.copy(center);
        controls.update();
        render();
        await settle();
      }
      return receivers.map(mesh => mesh.name);
    });
    assert.equal(relief.length, 1);
    const textured = PNG.sync.read(await host.locator("canvas").screenshot());
    const pipelinesBefore = await page.evaluate(() => window.__webGpuPipelines);
    await page.evaluate(async name => {
      const view = window.__worldSpecView, material = view.scene.getObjectByName(name).material;
      material.normalNode = null;
      material.normalMap = null;
      material.needsUpdate = true;
      view.render();
      await view.settle();
    }, relief[0]);
    const flattened = PNG.sync.read(await host.locator("canvas").screenshot());
    let changedRelief = 0;
    for (let at = 0; at < textured.data.length; at += 4) {
      if (Math.abs(flattened.data[at] - textured.data[at]) > 8) changedRelief++;
    }
    const pipelinesAfter = await page.evaluate(() => window.__webGpuPipelines);
    assert.ok(changedRelief > 300 && pipelinesAfter > pipelinesBefore, JSON.stringify({ changedRelief, pipelinesBefore, pipelinesAfter }));
    assert.deepEqual(errors, []);
    const bad = reviseGlb(coordinates, document => {
      for (const mesh of document.meshes) for (const primitive of mesh.primitives) delete primitive.attributes._MS_UV;
    });
    await page.route("**/missing-uv-rustwater.glb", route => route.fulfill({ body: bad, contentType: "model/gltf-binary" }));
    await page.goto(`${origin}/native.html?gltf=/missing-uv-rustwater.glb&gpuprobe&renderer=webgpu`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
    assert.equal(await status.getAttribute("data-state"), "error");
    assert.match(await status.textContent(), /WGSL receiver .* is missing its authored UVs/);
    console.log(`Published WebGPU matched the authored UV domain and anchors. The lit bench's height and normals changed ${changedRelief} pixels.`);
  }

  const diffuseEntry = "linked-diffuse.material.ts";
  const diffuseProject = structuredClone(project);
  diffuseProject.entry = diffuseEntry;
  diffuseProject.modules[diffuseEntry] = `import { defineMaterial, edgeGlint, lightFloor, modulateDiffuse, param, specularBands, uv, vec3 } from "@superspec/material/v1";
const factor = param.scalar({ label: "Diffuse factor", default: 0.2, range: [0, 1] });
const radiance = param.scalar({ label: "Floor radiance", default: 0.2, range: [0, 1] });
const glint = param.scalar({ label: "Edge glint", default: 6, range: [0, 8] });
const softness = param.scalar({ label: "Glint softness", default: 0, range: [0, 1] });
const halo = param.scalar({ label: "Glint halo", default: 0, range: [0, 1] });
const breakup = param.scalar({ label: "Glint breakup", default: 0, range: [0, 1] });
const bands = param.scalar({ label: "Specular band strength", default: 0.75, range: [0, 1] });
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.54), roughness: 0.65, metalness: 0 },
  live: [modulateDiffuse({ factor, mask: uv.x }),
    lightFloor({ red: radiance, green: radiance, blue: radiance, from: 0.96, to: 0.2, mask: uv.y }),
    edgeGlint({ specular: glint, mask: uv.x, pull: 1, diffuse: 0, softness, halo, breakup }), specularBands({ amount: bands })],
});`;
  diffuseProject.materials = diffuseProject.materials.map(material => material.id === "concrete-slab"
    ? { ...material, entry: diffuseEntry, parameters: {} } : material);
  await page.goto(`${origin}/geometry.html?${query}`);
  await ready();
  const beforeDiffuse = await revision();
  await openImageProject(diffuseProject);
  await ready(beforeDiffuse);
  assert.equal(await host.getAttribute("data-backend"), "webgpu");
  const selectDiffuse = page.locator('#material-list li[data-material="concrete-slab"] .scene-choose');
  if (await selectDiffuse.getAttribute("aria-pressed") !== "true") {
    const beforeSelection = await revision();
    await selectDiffuse.click();
    await ready(beforeSelection);
  }
  assert.equal(await page.locator("#module").inputValue(), diffuseEntry);
  const dark = PNG.sync.read(await canvas.screenshot());
  await page.locator("#export-ktx2").uncheck();
  const diffuseDownload = page.waitForEvent("download", { timeout: 120000 });
  await page.locator("#export-glb").click();
  const diffuseGlb = await readFile(await (await diffuseDownload).path());
  await ready(beforeDiffuse);
  const pipelinesAtDiffuse = await page.evaluate(() => window.__webGpuPipelines);
  const bandControl = page.getByRole("spinbutton", { name: "Specular band strength", exact: true });
  const beforeBands = await revision();
  await bandControl.fill("0");
  await bandControl.press("Tab");
  await ready(beforeBands);
  const bandsChanged = (a, b) => {
    let change = 0;
    for (let i = 0; i < a.data.length; i += 4) for (let channel = 0; channel < 3; channel++) {
      change += Math.abs(a.data[i + channel] - b.data[i + channel]);
    }
    return change;
  };
  const editableBands = bandsChanged(dark, PNG.sync.read(await canvas.screenshot()));
  assert.ok(editableBands > 100, `the editable specular bands changed only ${editableBands} RGB levels`);
  const restoreBands = await revision();
  await bandControl.fill("0.75");
  await bandControl.press("Tab");
  await ready(restoreBands);
  const shapeChanges = {};
  for (const label of ["Glint softness", "Glint halo", "Glint breakup"]) {
    const input = page.getByRole("spinbutton", { name: label, exact: true });
    for (const value of ["1", "0"]) {
      const beforeShape = await revision();
      await input.fill(value);
      await input.press("Tab");
      await ready(beforeShape);
      const pixels = PNG.sync.read(await canvas.screenshot());
      if (value === "1") {
        shapeChanges[label] = bandsChanged(dark, pixels);
        assert.ok(shapeChanges[label] > 100, `${label} changed only ${shapeChanges[label]} RGB levels`);
      } else assert.ok(dark.data.equals(pixels.data), `Restoring ${label} recovered the exact unshaped frame`);
    }
  }
  const beforeFactor = await revision();
  const factor = page.getByRole("spinbutton", { name: "Diffuse factor", exact: true });
  await factor.fill("1");
  await factor.press("Tab");
  await ready(beforeFactor);
  const bright = PNG.sync.read(await canvas.screenshot());
  const brighter = (from, to) => {
    let count = 0;
    for (let at = 0; at < from.data.length; at += 4) if (to.data[at] - from.data[at] > 5) count++;
    return count;
  };
  const editablePixels = brighter(dark, bright);
  assert.ok(editablePixels > 500, `the authored diffuse factor lit only ${editablePixels} pixels`);
  const beforeFloor = await revision();
  const floor = page.getByRole("spinbutton", { name: "Floor radiance", exact: true });
  await floor.fill("0");
  await floor.press("Tab");
  await ready(beforeFloor);
  const noFloor = PNG.sync.read(await canvas.screenshot());
  const editableFloor = brighter(noFloor, bright);
  assert.ok(editableFloor > 500, `the authored floor lit only ${editableFloor} editable pixels`);
  const beforeEdge = await revision();
  const edge = page.getByRole("spinbutton", { name: "Edge glint", exact: true });
  await edge.fill("0");
  await edge.press("Tab");
  await ready(beforeEdge);
  const noEdge = PNG.sync.read(await canvas.screenshot());
  const editableEdge = brighter(noEdge, noFloor);
  assert.ok(editableEdge > 500, `the authored glint lit only ${editableEdge} editable pixels`);
  assert.equal(await page.evaluate(() => window.__webGpuPipelines), pipelinesAtDiffuse, "live controls keep the linked pipeline");

  const linkedSpec = document => document.materials.map(material => material.extras?.materialSpec)
    .find(spec => spec?.wgslLive?.shader.live?.some(op => op.id === "modulateDiffuse"));
  const neutral = reviseGlb(diffuseGlb, document => {
    const operation = linkedSpec(document);
    assert.ok(operation, "the GLB carries a linked diffuse operation");
    assert.equal(operation.wgsl, undefined, "earlier readers retain the portable material");
    const ids = ["modulateDiffuse", "lightFloor", "edgeGlint", "specularBands"];
    assert.deepEqual(operation.wgslLive.shader.live.map(op => op.id), ids);
    assert.deepEqual(operation.live.map(op => op.id), ids, "portable descriptors remain available");
    operation.wgslLive.values.factor = 1;
  });
  const withoutFloor = reviseGlb(diffuseGlb, document => { linkedSpec(document).wgslLive.values.radiance = 0; });
  const withoutEdge = reviseGlb(diffuseGlb, document => { linkedSpec(document).wgslLive.values.glint = 0; });
  const withoutBands = reviseGlb(diffuseGlb, document => { linkedSpec(document).wgslLive.values.bands = 0; });
  const noPortableDescriptor = reviseGlb(diffuseGlb, document => { delete linkedSpec(document).live; });
  const asWorld = bytes => reviseGlb(bytes, document => {
    const scene = document.scenes[document.scene ?? 0];
    scene.extras = { ...scene.extras, worldSpec: true, worldSpecRender: { version: 1, style: { version: 1 } } };
    const spec = linkedSpec(document);
    // Use a material normal frame so WorldSpec dressing clones the linked receiver.
    document.materials.find(material => material.extras?.materialSpec === spec).extras.materialSpecNormalFrame = { aspect: 1 };
  });
  const capturePublished = async (filename, body, renderer = "webgpu") => {
    await page.route(`**/${filename}`, route => route.fulfill({ body, contentType: "model/gltf-binary" }));
    await page.goto(`${origin}/native.html?gltf=/${filename}&gpuprobe&renderer=${renderer}`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    assert.equal(await page.evaluate(() => window.__worldSpecView.backend), renderer);
    await page.evaluate(() => window.__worldSpecView.settle());
    await waitForFrames(page);
    if (renderer === "webgl") return readPublishedWebGlFrame(page);
    return PNG.sync.read(await host.locator("canvas").screenshot());
  };
  const linkedDiffuse = await capturePublished("linked-diffuse-rustwater.glb", diffuseGlb);
  const cloneKeepsLiveKey = await page.evaluate(() => {
    let found;
    window.__worldSpecView.scene.traverse(object => {
      if (object.isMesh && object.material?.liveProgramId) found ??= object.material;
    });
    if (!found) return false;
    const clone = found.clone();
    const same = clone.liveProgramId === found.liveProgramId && clone.customProgramCacheKey().endsWith(`|${found.liveProgramId}`)
      && clone.specularBands.length > 0 && clone.specularBands.length === found.specularBands.length
      && clone.specularBands.every((strength, index) => strength === found.specularBands[index]);
    clone.dispose();
    return same;
  });
  assert.ok(cloneKeepsLiveKey, "material clones preserve the linked pipeline identity and mutable band binding");
  const energyError = await checkEdgeGlintEnergy(page);
  const linkedShape = reviseGlb(diffuseGlb, document => Object.assign(linkedSpec(document).wgslLive.values,
    { softness: .85, halo: .7, breakup: 1 }));
  const activeLinkedShape = await capturePublished("linked-shaped-glint-rustwater.glb", linkedShape);
  assert.ok(bandsChanged(linkedDiffuse, activeLinkedShape) > 500, "Published linked shape controls affect Rustwater.");

  const portableShape = (shape, missingShape = false) => reviseGlb(diffuseGlb, document => {
    const spec = linkedSpec(document);
    delete spec.wgslLive;
    const args = spec.live.find(operation => operation.id === "edgeGlint").arguments;
    assert.ok("texture" in args.mask, "Portable Rustwater uses its exported packed mask.");
    for (const name of ["softness", "halo", "breakup"]) delete args[name];
    if (shape === "zero") Object.assign(args, { softness: { value: 0 }, halo: { value: 0 }, breakup: { value: 0 } });
    else if (shape) Object.assign(args, {
      softness: missingShape ? { ...args.mask, texture: 99999 } : args.mask,
      halo: { value: .7 }, breakup: { value: 1 },
    });
  });
  const sharpPortable = portableShape(false);
  const shapedPortable = portableShape(true);
  const sharpImage = await capturePublished("sharp-portable-glint-rustwater.glb", sharpPortable);
  const zeroImage = await capturePublished("zero-portable-glint-rustwater.glb", portableShape("zero"));
  assert.ok(sharpImage.data.equals(zeroImage.data), "Explicit zeros preserve the historical packed glint.");
  const shapedImage = await capturePublished("shaped-portable-glint-rustwater.glb", shapedPortable);
  assert.ok(bandsChanged(sharpImage, shapedImage) > 500, "Portable shaping draws with the original packed mask.");
  const glslSharp = await capturePublished("webgl-sharp-glint-rustwater.glb", sharpPortable, "webgl");
  const glslShaped = await capturePublished("webgl-shaped-glint-rustwater.glb", portableShape(true, true), "webgl");
  assert.ok(glslSharp.data.equals(glslShaped.data), "WebGL keeps its original glint without the shaping texture.");
  console.log(`Rustwater edge shaping RGB changes ${JSON.stringify(shapeChanges)} and maximum normalized lobe error ${energyError}.`);
  const neutralDiffuse = await capturePublished("neutral-diffuse-rustwater.glb", neutral);
  const neutralFloor = await capturePublished("neutral-floor-rustwater.glb", withoutFloor);
  const neutralEdge = await capturePublished("neutral-edge-rustwater.glb", withoutEdge);
  const neutralBands = await capturePublished("neutral-bands-rustwater.glb", withoutBands);
  const linkedOnly = await capturePublished("linked-only-diffuse-rustwater.glb", noPortableDescriptor);
  const worldBands = await capturePublished("world-bands-rustwater.glb", asWorld(diffuseGlb));
  const worldNeutralBands = await capturePublished("world-neutral-bands-rustwater.glb", asWorld(withoutBands));
  const worldLinkedOnly = await capturePublished("world-linked-only-bands-rustwater.glb", asWorld(noPortableDescriptor));
  const publishedPixels = brighter(linkedDiffuse, neutralDiffuse);
  const publishedFloor = brighter(neutralFloor, linkedDiffuse);
  const publishedEdge = brighter(neutralEdge, linkedDiffuse);
  assert.ok(publishedPixels > 500, `the linked GLB attenuated only ${publishedPixels} pixels`);
  assert.ok(publishedFloor > 500, `the linked GLB added a floor to only ${publishedFloor} pixels`);
  assert.ok(publishedEdge > 500, `the linked GLB added glint to only ${publishedEdge} pixels`);
  assert.ok(linkedDiffuse.data.equals(linkedOnly.data), "linked material applies each operation once");
  const publishedBands = bandsChanged(linkedDiffuse, neutralBands);
  const publishedWorldBands = bandsChanged(worldBands, worldNeutralBands);
  assert.ok(publishedBands > 100 && publishedWorldBands > 100,
    `linked band strength should change ordinary and WorldSpec receivers (${publishedBands}, ${publishedWorldBands})`);
  assert.ok(worldBands.data.equals(worldLinkedOnly.data), "WorldSpec applies each linked operation once after dressing");
  assert.deepEqual(errors, []);
  console.log(`The authored diffuse operation changed ${editablePixels} editable and ${publishedPixels} published pixels on WebGPU.`);
  console.log(`The authored light floor changed ${editableFloor} editable and ${publishedFloor} published pixels on WebGPU.`);
  console.log(`The authored edge glint changed ${editableEdge} editable and ${publishedEdge} published pixels on WebGPU.`);
  console.log(`The authored specular bands changed ${editableBands} editable, ${publishedBands} ordinary and ${publishedWorldBands} WorldSpec RGB levels on WebGPU.`);

  const wrongStage = reviseGlb(diffuseGlb, document => {
    linkedSpec(document).wgslLive.shader.live[0].stage = "reflection-response";
  });
  await page.route("**/unsupported-live-stage.glb", route => route.fulfill({ body: wrongStage, contentType: "model/gltf-binary" }));
  await page.goto(`${origin}/native.html?gltf=/unsupported-live-stage.glb&gpuprobe&renderer=webgpu`);
  await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
  assert.equal(await status.getAttribute("data-state"), "error");
  assert.match(await status.textContent(), /MaterialSpec .*Unsupported WGSL live operation modulateDiffuse/);

  const screenEntry = "screen-ceramic.material.ts";
  const screenProject = structuredClone(project);
  screenProject.entry = screenEntry;
  const pigment = `import { defineMaterial, fract, kuwahara, mix, mul, step, uv, vec3 } from "@superspec/material/v1";
const pigment = mix(0.06, 0.78, step(0.5, fract(mul(uv.x, 79))));`;
  const surface = `delivery: "linked", base: { baseColor: vec3(pigment), roughness: 0.8 }`;
  screenProject.modules[screenEntry] = `${pigment}\nexport default defineMaterial({ ${surface}, live: [kuwahara({})] });`;
  screenProject.materials = screenProject.materials.map(material => material.id === "concrete-slab"
    ? { ...material, entry: screenEntry, parameters: {} } : material);
  await page.goto(`${origin}/geometry.html?${query}`);
  await ready();
  const beforeScreen = await revision();
  await openImageProject(screenProject);
  await ready(beforeScreen);
  const filteredEdit = PNG.sync.read(await canvas.screenshot());
  await page.locator("#export-ktx2").uncheck();
  const exportScreen = page.locator("#export-glb");
  assert.ok(await exportScreen.isEnabled(), JSON.stringify({ status: await status.textContent(), errors }));
  const [screenDownload] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), exportScreen.click()]);
  const screenGlb = await readFile(await screenDownload.path());
  const neutralScreenProject = structuredClone(screenProject);
  neutralScreenProject.modules[screenEntry] = `${pigment}\nexport default defineMaterial({ ${surface} });`;
  const beforePlain = await revision();
  await openImageProject(neutralScreenProject);
  await ready(beforePlain);
  const plainEdit = PNG.sync.read(await canvas.screenshot());
  const countChanged = (a, b) => {
    let count = 0;
    for (let at = 0; at < a.data.length; at += 4) if (Math.abs(a.data[at] - b.data[at]) > 8) count++;
    return count;
  };
  const editableScreen = countChanged(filteredEdit, plainEdit);
  assert.ok(editableScreen > 500, `the screen filter changed only ${editableScreen} editable pixels`);

  const screenSpec = document => document.materials.map(material => material.extras?.materialSpec)
    .find(spec => spec?.wgslLive?.shader.live?.some(op => op.id === "kuwahara"));
  const omitLinkedFilter = spec => {
    spec.wgsl = spec.wgslLive;
    delete spec.wgsl.shader.live;
    delete spec.wgslLive;
  };
  const portableScreen = reviseGlb(screenGlb, document => {
    const spec = screenSpec(document);
    assert.deepEqual(spec.wgslLive.shader.live[0].arguments, {});
    assert.equal(spec.live[0].stage, "post-lighting");
    omitLinkedFilter(spec);
  });
  const linkedScreen = reviseGlb(screenGlb, document => { delete screenSpec(document).live; });
  const plainScreen = reviseGlb(screenGlb, document => {
    const spec = screenSpec(document);
    delete spec.live;
    omitLinkedFilter(spec);
  });
  const raw = await capturePublished("no-screen-rustwater.glb", plainScreen);
  const linkedFilter = await capturePublished("linked-screen-rustwater.glb", linkedScreen);
  const portableFilter = await capturePublished("portable-screen-rustwater.glb", portableScreen);
  const publishedScreen = countChanged(raw, linkedFilter);
  assert.ok(publishedScreen > 500, `the screen filter changed only ${publishedScreen} published pixels`);
  assert.ok(linkedFilter.data.equals(portableFilter.data), "linked and portable material declarations select the same receiver");
  const markWorld = bytes => reviseGlb(bytes, document => {
    const scene = document.scenes[document.scene ?? 0];
    scene.extras = { ...scene.extras, worldSpec: true };
  });
  const worldFilter = await capturePublished("world-screen-rustwater.glb", markWorld(portableScreen), "webgl");
  const worldPlain = await capturePublished("world-no-screen-rustwater.glb", markWorld(plainScreen), "webgl");
  const webglScreen = countChanged(worldPlain, worldFilter);
  assert.ok(webglScreen > 500, `the screen filter changed only ${webglScreen} published WorldSpec WebGL pixels`);
  await checkKuwaharaBoundary(page);
  const linkedSpecular = await checkLinkedSpecular({ page, origin, query, project, ready, revision, openImageProject, reviseGlb });
  assert.deepEqual(errors, []);
  console.log(`Authored material-local Kuwahara changed ${editableScreen} editable and ${publishedScreen} published pixels on WebGPU.`);
  console.log(`Authored material-local Kuwahara changed ${webglScreen} published WorldSpec WebGL pixels.`);
  console.log(`Linked specular responses ${JSON.stringify(linkedSpecular)}.`);
  const linkedEnvironment = await checkLinkedEnvironmentLook({ page, origin, query, project, ready, revision, openImageProject, reviseGlb });
  assert.deepEqual(errors, []);
  console.log(`Linked environment responses ${JSON.stringify(linkedEnvironment)}.`);
  const linkedSatin = await checkLinkedSatin({ page, origin, query, project, ready, revision, openImageProject, reviseGlb });
  assert.deepEqual(errors, []);
  console.log(`Linked satin responses ${JSON.stringify(linkedSatin)}.`);
  const skyReport = await checkLinkedVirtualSky({ page, status, host, canvas, origin, query, ready, revision, openImageProject, reviseGlb });
  assert.deepEqual(errors, []);
  console.log(`Linked virtual sky ${JSON.stringify(skyReport)}`);
  const reflectionReport = await checkLinkedReflection({ page, origin, query, project, ready, revision, openImageProject, reviseGlb });
  assert.deepEqual(errors, []);
  console.log(`Linked local reflection ${JSON.stringify(reflectionReport)}`);
  const footprint = await checkEdgeGlintFootprint({ page, origin, query, project, ready, revision, openImageProject, reviseGlb });
  assert.deepEqual(errors, []);
  console.log(`Smooth Rustwater glint footprint changed ${JSON.stringify(footprint)} pixels.`);
  const layerEdit = await checkOrderedLayerEdit({ page, origin, query, project, ready, revision });
  assert.deepEqual(errors, []);
  console.log(`Rustwater pipe layer uniform edit ${JSON.stringify(layerEdit)}.`);
} finally {
  await browser?.close();
  if (server) await new Promise((done, reject) => server.httpServer.close(error => error ? reject(error) : done()));
}
