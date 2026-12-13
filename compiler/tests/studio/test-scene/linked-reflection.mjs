import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { waitForFrames } from "../../../tools/browser.mjs";

function pixelChanges(before, after) {
  let changed = 0;
  for (let at = 0; at < before.length; at += 4) {
    if (Math.abs(before[at] - after[at]) > 2 || Math.abs(before[at + 1] - after[at + 1]) > 2
      || Math.abs(before[at + 2] - after[at + 2]) > 2) changed++;
  }
  return changed;
}

function reflectionField() {
  const width = 64, height = 32;
  const panorama = (colors) => {
    const bytes = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const color = colors[(Math.floor(y / 4) + Math.floor(x / 8)) % colors.length];
      bytes.set(color, 3 * (y * width + x));
    }
    return bytes.toString("base64");
  };
  return { version: 1, width, height, preparedLayersVersion: 1, probes: [{ id: "rustwater-slab", fade: .3,
    center: [1.5, .9, -1], min: [-2, -2, -6], max: [6, 4, 2],
    rgb: panorama([[24, 185, 41], [225, 72, 35], [96, 33, 42]]), preparedLayers: {
      filtered: panorama([[17, 112, 34], [118, 55, 54], [55, 76, 29]]),
      strong: panorama([[61, 18, 103], [51, 38, 96], [31, 63, 126]]),
    },
  }] };
}

/** Keep the actual slab and its MaterialSpec through Studio, glTF export and the packaged viewer. */
export async function checkLinkedReflection({ page, origin, query, project, ready, revision, openImageProject, reviseGlb }) {
  const entry = "linked-reflection.material.ts";
  const selected = structuredClone(project);
  selected.entry = entry;
  selected.modules[entry] = `import { add, defineMaterial, mix, mul, param, reflectionProbe, uv, vec3 } from "@superspec/material/v1";
const gain = param.scalar({ label: "Probe gain", default: 1.35, range: [0, 2] });
const filter = param.scalar({ label: "Probe filter", default: 1.5, range: [0, 2] });
const vertical = param.scalar({ label: "Probe squeeze", default: 1, range: [0.5, 2] });
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.32, 0.38, 0.29), roughness: 0.28, metalness: 0.8 },
  live: [reflectionProbe({ brightness: mul(gain, add(0.4, uv.x)), filterStrength: mul(filter, mix(0.85, 1, uv.x)),
    verticalScale: mul(vertical, mix(0.8, 1, uv.y)) })],
});`;
  selected.materials = selected.materials.map(material => material.id === "concrete-slab" ? { ...material, entry, parameters: {} } : material);
  selected.lighting = { version: 1, lights: [], ambient: { intensity: .12 },
    environment: { source: "studio", intensity: .35 }, toneMapping: "none" };
  selected.style = { ...selected.style, indirect: { ...selected.style?.indirect, reflections: "painted" } };
  const pose = { camera: "6 1.27 1.2", target: "1.12 1.27 0", fov: "38" };
  const editorView = new URLSearchParams({ ...Object.fromEntries(query), ...pose });
  await page.goto(`${origin}/geometry.html?${editorView}`);
  await ready();
  const initial = await revision();
  await openImageProject(selected);
  await ready(initial);
  const host = page.locator("#viewport"), canvas = host.locator("canvas[data-renderer=webgpu]");
  assert.equal(await host.getAttribute("data-backend"), "webgpu");
  const slab = page.locator('#material-list li[data-material="concrete-slab"] .scene-choose');
  if (await slab.getAttribute("aria-pressed") !== "true") {
    const selection = await revision();
    await slab.click();
    await ready(selection);
  }
  assert.equal(await page.locator("#module").inputValue(), entry);
  const draw = async () => PNG.sync.read(await canvas.screenshot()).data;
  const previewOff = await draw();
  await page.locator("#preview-reflection-probe").evaluate(element => element.click());
  await waitForFrames(page);
  const previewOn = await draw();
  const editable = pixelChanges(previewOff, previewOn);
  assert.ok(editable > 100, `the Studio's admitted field changed ${editable} pixels`);

  await page.locator("#export-ktx2").uncheck();
  const saved = page.waitForEvent("download", { timeout: 120000 });
  await page.locator("#export-glb").click();
  const published = await readFile(await (await saved).path());
  const pipelines = await page.evaluate(() => window.__webGpuPipelines);
  const beforeGain = await revision();
  const gain = page.getByRole("spinbutton", { name: "Probe gain", exact: true });
  await gain.fill("0");
  await gain.press("Tab");
  await ready(beforeGain);
  const editableGain = pixelChanges(previewOn, await draw());
  assert.ok(editableGain > 100, `the editable WGSL probe gain changed ${editableGain} pixels`);
  assert.equal(await page.evaluate(() => window.__webGpuPipelines), pipelines, "probe arguments update the existing GPU pipeline");

  const specOf = document => document.materials.map(material => material.extras?.materialSpec)
    .find(spec => spec?.wgslLive?.shader.live?.some(operation => operation.id === "reflectionProbe"));
  const isolated = reviseGlb(published, document => {
    const spec = specOf(document);
    assert.ok(spec, "the glTF contains a native linked probe descriptor");
    assert.deepEqual(Object.keys(spec.wgslLive.shader.live[0].arguments).sort(), ["brightness", "filterStrength", "verticalScale"]);
    assert.deepEqual(spec.live.map(operation => operation.id), ["reflectionProbe"]);
    let drawn = 0;
    for (const node of document.nodes) {
      if (node.mesh === undefined) continue;
      if (document.meshes[node.mesh].primitives.some(primitive => document.materials[primitive.material]?.extras?.materialSpec === spec)) drawn++;
      else delete node.mesh;
    }
    assert.equal(drawn, 1, "only the genuine Rustwater slab is drawn");
  });
  const variant = ({ world = false, field = reflectionField(), linkedOnly = true, values = {}, portable = false, arguments: args = {} } = {}) =>
    reviseGlb(isolated, document => {
      const spec = specOf(document);
      Object.assign(spec.wgslLive.values, values);
      if (portable) {
        const authored = spec.live[0].arguments;
        for (const name of ["brightness", "filterStrength", "verticalScale"])
          assert.ok(Number.isInteger(authored[name].texture), `${name} survives as a genuine exported texture channel`);
        Object.assign(authored, args);
        delete spec.wgslLive;
      } else if (linkedOnly) delete spec.live;
      const scene = document.scenes[document.scene ?? 0];
      scene.extras = { ...scene.extras, worldSpec: world };
      if (field) scene.extras.superspec = { ...scene.extras.superspec, lighting: { version: 1, reflections: field } };
    });
  const capture = async (name, body, renderer = "webgpu") => {
    const filename = `linked-reflection-${name}.glb`;
    await page.route(`**/${filename}`, route => route.fulfill({ body, contentType: "model/gltf-binary" }));
    const view = new URLSearchParams({ gltf: `/${filename}`, renderer, gpuprobe: "",
      ...pose, ao: "off", aa: "off", edgeboost: "off" });
    await page.goto(`${origin}/native.html?${view}`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
    const status = page.locator("#status");
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    assert.equal(await page.evaluate(() => window.__worldSpecView.backend), renderer);
    await page.evaluate(() => window.__worldSpecView.settle?.());
    await waitForFrames(page);
    return PNG.sync.read(await host.locator("canvas").screenshot()).data;
  };

  const ordinary = await capture("ordinary", variant());
  const report = { editable, editableGain };
  for (const [name, value] of Object.entries({ gain: 0, filter: 0, vertical: 1.85 })) {
    report[name] = pixelChanges(ordinary, await capture(`ordinary-${name}`, variant({ values: { [name]: value } })));
    assert.ok(report[name] > 100, `the published linked ${name} changed ${report[name]} pixels`);
  }
  assert.ok(ordinary.equals(await capture("ordinary-plus-portable", variant({ linkedOnly: false }))), "the fallback descriptor adds no duplicate local reflection");
  const noField = await capture("no-field", variant({ field: null }));
  assert.ok(noField.equals(await capture("no-field-zero-gain", variant({ field: null, values: { gain: 0 } }))), "without a field, the linked operation retains ordinary indirect specular");
  report.field = pixelChanges(noField, ordinary);
  assert.ok(report.field > 100, `the published local field changed ${report.field} ordinary pixels`);
  const world = await capture("world", variant({ world: true }));
  report.world = pixelChanges(world, await capture("world-zero-gain", variant({ world: true, values: { gain: 0 } })));
  assert.ok(report.world > 100, `the same material selects a local reflection in WorldSpec (${report.world} pixels)`);
  assert.ok(world.equals(await capture("world-plus-portable", variant({ world: true, linkedOnly: false }))), "the linked WorldSpec material also binds one reflection");
  report.portable = {};
  for (const backend of ["webgl", "webgpu"]) {
    const draw = (name, options) => capture(`${backend}-portable-${name}`, variant({ ...options, portable: true }), backend);
    const packed = await draw("packed", {});
    const brightness = pixelChanges(packed, await draw("zero-gain", { arguments: { brightness: { value: 0 } } }));
    const filter = pixelChanges(packed, await draw("unfiltered", { arguments: { filterStrength: { value: 0 } } }));
    // WebGL draws published materials as plain PBR; the probe reflection is a WebGPU operation.
    const plain = backend === "webgl";
    assert.ok(plain ? brightness === 0 && filter === 0 : brightness > 100 && filter > 100, `${backend} binds the packed brightness and filter (${brightness}, ${filter})`);
    const invalid = { texture: 0x10000, channel: 1, scale: 1, offset: 0 };
    assert.ok((await draw("invalid", { arguments: { verticalScale: invalid } })).equals(await draw("absent", { field: null })),
      `${backend} keeps the fallback when an authored probe argument is unavailable`);
    const world = await draw("world", { world: true });
    const vertical = pixelChanges(world, await draw("world-tall", { world: true, arguments: { verticalScale: { value: 1.85 } } }));
    assert.ok(plain ? vertical === 0 : vertical > 100, `${backend} binds the packed vertical scale in WorldSpec (${vertical})`);
    report.portable[backend] = { brightness, filter, vertical };
  }
  return report;
}
