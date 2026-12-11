import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { edgeGlintCosineLobeWgsl, edgeGlintFilteredLobeWgsl } from "../../../adapters/three/src/lighting/materialLook.generated.ts";
import { resolveRenderProfile } from "../../../adapters/three/src/renderProfile.ts";
import { waitForFrames } from "../../../tools/browser.mjs";

/** Integrate the actual renderer lobe over projected solid angle, divided by 2π. */
export async function checkEdgeGlintEnergy(page) {
  const samples = await page.evaluate(async lobe => {
    const device = window.__worldSpecView.renderer.backend.device;
    const code = lobe + `
@group(0) @binding(0) var<storage, read_write> measured: array<vec4f>;
fn measureLobe(cosine: f32, exponent: f32, halo: f32, group: u32) -> f32 {
  if (group == 0u) { return msEdgeGlintCosineLobe(cosine, exponent, halo); }
  let variance = array<f32, 3>(0.0, 0.0075, 0.04)[group - 1u];
  return msEdgeGlintFilteredLobe(cosine, exponent, halo, variance);
}
@compute @workgroup_size(1) fn measure(@builtin(global_invocation_id) id: vec3u) {
  let group = id.x / 9u;
  let exponent = array<f32, 3>(7.0, 19.0, 36.0)[(id.x / 3u) % 3u];
  let halo = array<f32, 3>(0.0, 0.35, 1.0)[id.x % 3u];
  var integral = 0.0;
  for (var i = 0u; i < 4096u; i++) {
    let cosine = (f32(i) + 0.5) / 4096.0;
    integral += cosine * measureLobe(cosine, exponent, halo, group);
  }
  measured[id.x] = vec4f(exponent, integral / 4096.0,
    measureLobe(1.0, exponent, halo, group), measureLobe(0.45, exponent, halo, group));
}`;
    const size = 36 * 4 * Float32Array.BYTES_PER_ELEMENT;
    const values = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const read = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const pipeline = await device.createComputePipelineAsync({ layout: "auto",
        compute: { module: device.createShaderModule({ code }), entryPoint: "measure" } });
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: values } }] });
      const commands = device.createCommandEncoder();
      const pass = commands.beginComputePass();
      pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.dispatchWorkgroups(36); pass.end();
      commands.copyBufferToBuffer(values, 0, read, 0, size);
      device.queue.submit([commands.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      return Array.from(new Float32Array(read.getMappedRange()));
    } finally { read.destroy(); values.destroy(); }
  }, edgeGlintCosineLobeWgsl + edgeGlintFilteredLobeWgsl);
  let maxRelativeError = 0;
  for (let i = 0; i < samples.length; i += 4) {
    const [exponent, energy, peak, wing] = samples.slice(i, i + 4);
    maxRelativeError = Math.max(maxRelativeError, Math.abs(energy * (exponent + 2) - 1));
    if (i % 12 !== 0) {
      const core = i - i % 12;
      assert.ok(peak < samples[core + 2] && wing > samples[core + 3], "The normalized tail trades peak for width.");
    }
    const group = Math.floor(i / 36);
    if (group > 0) {
      const reference = i - 36;
      if (group === 1) {
        assert.ok(Math.abs(peak - samples[reference + 2]) <= 1e-6 && Math.abs(wing - samples[reference + 3]) <= 1e-6,
          "A flat normal keeps the original lobe.");
      } else {
        assert.ok(peak < samples[reference + 2] && wing > samples[reference + 3],
          "More normal variance trades peak for angular coverage in both lobes.");
      }
    }
  }
  assert.ok(maxRelativeError < .001, "The emitted lobes preserve projected energy through the halo and variance sweeps.");
  return maxRelativeError;
}

export async function readPublishedWebGlFrame(page) {
  // Read the drawing buffer immediately after its draw, in the same browser task.
  const png = await page.evaluate(() => {
    const { render, renderer } = window.__worldSpecView;
    render();
    return renderer.domElement.toDataURL("image/png").split(",")[1];
  });
  return PNG.sync.read(Buffer.from(png, "base64"));
}

/** The same narrow glint and curved receiver through Studio, linked and packed publication. */
export async function checkEdgeGlintFootprint({ page, origin, query, project, ready, revision, openImageProject, reviseGlb }) {
  const entry = "linked-edge-footprint.material.ts";
  const selected = structuredClone(project);
  selected.entry = entry;
  selected.modules[entry] = `import { add, defineMaterial, edgeGlint, mul, vec3, world } from "@superspec/material/v1";
export default defineMaterial({ delivery: "linked",
  base: { baseColor: vec3(0.37, 0.19, 0.09), roughness: 0.12, metalness: 0.7 },
  live: [edgeGlint({ specular: 4.0, mask: add(0.3, mul(world.z, 0.3)), threshold: 0.7, feather: 0.002, pull: 0.55, diffuse: 0.0 })],
});`;
  selected.materials = selected.materials.map(material => material.id === "rusted-pipe"
    ? { ...material, entry, parameters: {} } : material);
  selected.lighting = { version: 1, lights: [{ role: "sun", kind: "directional", direction: [0.75, -0.65, 0.12],
    color: [1, 0.94, 0.83], intensity: 2, castsShadow: false }], ambient: { intensity: 0.12 },
    environment: { source: "none", intensity: 0 }, toneMapping: "none" };
  const pose = { camera: "5.8 -4.7 2.0", target: "2.12 -0.14 1.39", fov: "40" };
  const controls = { ao: "off", edgeboost: "off", bloom: "off", outline: "off" };
  const edit = new URLSearchParams({ ...Object.fromEntries(query), ...pose, ...controls, aa: "msaa" });
  await page.goto(`${origin}/geometry.html?${edit}`);
  await ready();
  const before = await revision();
  await openImageProject(selected);
  await ready(before);
  const host = page.locator("#viewport");
  const pixels = async () => PNG.sync.read(await host.locator("canvas[data-renderer=webgpu]").screenshot()).data;
  const readScene = async mode => {
    edit.set("aa", mode);
    const profile = resolveRenderProfile(undefined, edit);
    assert.equal(profile.parameters.gpu.antialiasing, mode);
    const keyed = await page.evaluate(profile => {
      const view = window.__scene;
      view.setGraphicsProfile(profile);
      view.measureFrame();
      return [...view.editableLook.materials.values()].filter(material => material.edgeGlints?.length)
        .map(material => material.customProgramCacheKey().includes("|edge-glint-footprint"));
    }, profile);
    assert.deepEqual(keyed, [mode === "smooth"]);
    await waitForFrames(page);
    return pixels();
  };
  const changed = (from, to) => {
    let count = 0;
    for (let i = 0; i < from.length; i += 4) {
      if (Math.abs(from[i] - to[i]) + Math.abs(from[i + 1] - to[i + 1]) + Math.abs(from[i + 2] - to[i + 2]) > 3) count++;
    }
    return count;
  };
  const sharp = await readScene("msaa");
  const smooth = await readScene("smooth");
  const editable = changed(sharp, smooth);
  assert.ok(editable > 15, `Normal variation changes glints on the Rustwater pipe (${editable} pixels).`);
  assert.ok(sharp.equals(await readScene("msaa")), "The same receiver restores its exact prior frame.");
  const initialStyle = await page.evaluate(() => window.__scene.authoredLighting.style);
  const drawBlur = async amount => {
    await page.evaluate(({ amount, initialStyle }) => {
      const view = window.__scene;
      const { record, city } = view.authoredLighting;
      view.setLighting(record, { ...initialStyle, glintBlur: amount }, city);
      view.measureFrame();
    }, { amount, initialStyle });
    await waitForFrames(page);
    return pixels();
  };
  const editableBlur = changed(sharp, await drawBlur(.75));
  assert.ok(editableBlur > 15, `Editable HDR glint blur changed only ${editableBlur} pixels.`);
  assert.ok(sharp.equals(await drawBlur(0)), "Clearing authored blur recovers the same editable frame.");
  const exportButton = page.locator("#export-glb");
  await page.locator("#export-ktx2").uncheck();
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), exportButton.click()]);
  const glb = await readFile(await download.path());
  const variant = (portable, neutral = false) => reviseGlb(glb, document => {
    const spec = document.materials.map(material => material.extras?.materialSpec).find(spec =>
      spec?.wgslLive?.shader.live?.some(operation => operation.id === "edgeGlint"));
    const operation = spec?.live.find(operation => operation.id === "edgeGlint");
    assert.ok(operation?.arguments.mask.texture !== undefined, "The same pipe exports a packed mask.");
    if (portable) delete spec.wgslLive;
    if (neutral) delete spec.live;
  });
  async function capture(name, mode, body, renderer = "webgpu") {
    const file = `edge-footprint-${name}-${mode}.glb`;
    await page.route(`**/${file}`, route => route.fulfill({ body, contentType: "model/gltf-binary" }));
    const view = new URLSearchParams({ gltf: `/${file}`, renderer, gpuprobe: "", aa: mode, ...pose, ...controls });
    await page.goto(`${origin}/native.html?${view}`);
    const status = page.locator("#status");
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state));
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    assert.equal(await page.evaluate(() => window.__worldSpecView.backend), renderer);
    await page.evaluate(() => window.__worldSpecView.settle?.());
    await waitForFrames(page);
    if (renderer === "webgl") return (await readPublishedWebGlFrame(page)).data;
    return PNG.sync.read(await host.locator("canvas").screenshot()).data;
  }
  const published = {};
  const publishedBlur = {};
  const withBlur = body => reviseGlb(body, document => {
    const extras = document.extras ??= {};
    const spec = extras.superspec ??= {};
    spec.style = { ...(spec.style ?? { version: 1 }), glintBlur: .75 };
  });
  for (const [name, portable] of [["linked", false], ["packed", true]]) {
    const active = variant(portable);
    const reference = await capture(name, "msaa", active);
    published[name] = changed(reference, await capture(name, "smooth", active));
    assert.ok(published[name] > 15, `Published ${name} pipe samples its authored glint over a pixel footprint.`);
    publishedBlur[name] = changed(reference, await capture(`${name}-blur`, "msaa", withBlur(active)));
    assert.ok(publishedBlur[name] > 15, `Published ${name} pipe receives the authored glint blur.`);
  }
  const unmarked = variant(true, true);
  assert.ok((await capture("neutral", "msaa", unmarked)).equals(await capture("neutral", "smooth", unmarked)),
    "Quality alone cannot add a glint to an unmarked material.");
  const portable = variant(true);
  assert.ok((await capture("webgl-original", "msaa", portable, "webgl")).equals(
    await capture("webgl-blur", "msaa", withBlur(portable), "webgl")), "WebGL keeps the same portable glint with an authored blur record.");
  return { editable, ...published, blur: { editable: editableBlur, ...publishedBlur } };
}
