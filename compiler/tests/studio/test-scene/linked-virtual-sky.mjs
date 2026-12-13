import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { waitForFrames } from "../../../tools/browser.mjs";
import { buildProject } from "./build.mjs";
import { writeGlb } from "./geometry.mjs";
import { buildMeshes, SCENE_NAME } from "./model.mjs";

const entry = "linked-virtual-sky.material.ts", metal = "linked-virtual-sky";
const board = "station-base.material.ts";
const radiance = "Sky radiance", panorama = "Sky panorama", radial = "Sky machining";

function skyProject() {
  const { project } = buildProject(64, undefined, { batches: false });
  const meshes = buildMeshes({ batches: false });
  const drain = meshes.find(mesh => mesh.name === "drain");
  drain.uvs = [];
  for (let at = 0; at < drain.positions.length; at += 3) {
    const [x, y] = drain.positions.slice(at, at + 2);
    drain.uvs.push(.5 + (x - 1.25) * 5, .5 + (y + 1.20) * 5);
  }
  project.assets = { "test-scene.glb": writeGlb(meshes, SCENE_NAME).toString("base64") };
  project.lighting = { version: 1, lights: [], ambient: { intensity: 0 }, environment: { source: "none", intensity: 0 }, toneMapping: "none" };
  project.entry = entry;
  project.modules = {
    [board]: `import { defineMaterial, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.12), roughness: 0.9, metalness: 0 } });`,
    [entry]: `import { defineMaterial, mix, param, uv, vec3, virtualSky } from "@superspec/material/v1";
const intensity = param.scalar({ label: "${radiance}", default: 0.85, range: [0, 1] });
const painted = param.scalar({ label: "${panorama}", default: 0.45, range: [0, 1] });
const radial = param.scalar({ label: "${radial}", default: 1.5, range: [0, 2] });
export default defineMaterial({ delivery: "linked",
  base: { baseColor: vec3(0.66), roughness: 0.18, metalness: 1 },
  live: [virtualSky({ intensity, painted, radial, verticals: 1, tint: vec3(0.35, mix(0.65, 1, uv.x), 0.55) })],
});`,
  };
  const drainId = `test-scene/node/${meshes.indexOf(drain)}/mesh/${meshes.indexOf(drain)}/primitive/0`;
  project.materials = project.materials.map(material => ({ ...material, entry: board, parameters: {}, meshes: material.meshes.filter(id => id !== drainId) }));
  project.materials.push({ id: metal, entry, parameters: {}, seed: 7, meshes: [drainId] });
  return project;
}

function pixelChanges(a, b) {
  assert.equal(a.length, b.length);
  let count = 0;
  for (let at = 0; at < a.length; at += 4) {
    if ([0, 1, 2].some(channel => Math.abs(a[at + channel] - b[at + channel]) > 5)) count++;
  }
  return count;
}

export async function checkLinkedVirtualSky({ page, status, host, canvas, origin, query, ready, revision, openImageProject, reviseGlb }) {
  const editorView = new URLSearchParams(query);
  editorView.set("camera", "1.70 -.307 .153");
  editorView.set("target", "1.25 -1.2 .013");
  editorView.set("fov", "20");
  await page.goto(`${origin}/geometry.html?${editorView}`);
  await ready();
  const previous = await revision();
  await openImageProject(skyProject());
  await ready(previous);
  assert.equal(await host.getAttribute("data-backend"), "webgpu");
  const choose = page.locator(`#material-list li[data-material="${metal}"] .scene-choose`);
  if (await choose.getAttribute("aria-pressed") !== "true") {
    const before = await revision();
    await choose.click();
    await ready(before);
  }
  assert.equal(await page.locator("#module").inputValue(), entry);
  const editorPixels = async () => PNG.sync.read(await canvas.screenshot()).data;
  const fullEdit = await editorPixels();
  await page.locator("#export-ktx2").uncheck();
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.locator("#export-glb").click()]);
  const glb = await readFile(await download.path());
  await ready(previous);
  const pipeline = await page.evaluate(() => window.__webGpuPipelines);
  const setZero = async name => {
    const old = await revision();
    const control = page.getByRole("spinbutton", { name, exact: true });
    await control.fill("0");
    await control.press("Tab");
    await ready(old);
    return editorPixels();
  };
  const noRadial = await setZero(radial), noPanorama = await setZero(panorama), dark = await setZero(radiance);
  const edits = [pixelChanges(fullEdit, noRadial), pixelChanges(noRadial, noPanorama), pixelChanges(noPanorama, dark)];
  assert.ok(edits.every(pixels => pixels > 100), `Editable radial, panorama and analytic changes ${edits}`);
  assert.equal(await page.evaluate(() => window.__webGpuPipelines), pipeline, "sky controls retain the linked pipeline");

  const specOf = document => document.materials.map(material => material.extras?.materialSpec)
    .find(spec => spec?.wgslLive?.shader.live?.some(op => op.id === "virtualSky"));
  const linkedOnly = reviseGlb(glb, document => {
    const spec = specOf(document);
    assert.equal(spec.live[0].version, 2);
    assert.deepEqual(Object.keys(spec.wgslLive.shader.live[0].arguments).sort(), ["intensity", "painted", "radial", "tint.x", "tint.y", "tint.z", "verticals"]);
    assert.ok(document.meshes.some(mesh => mesh.primitives.some(primitive => primitive.attributes._MS_UV !== undefined)));
    delete spec.live;
  });
  const off = reviseGlb(glb, document => { specOf(document).wgslLive.values.intensity = 0; });
  const portable = reviseGlb(glb, document => { delete specOf(document).wgslLive; });
  const portableOff = reviseGlb(glb, document => {
    const spec = specOf(document);
    delete spec.wgslLive;
    spec.live[0].arguments.radial = { value: 0 };
  });
  const markWorld = bytes => reviseGlb(bytes, document => {
    const scene = document.scenes[document.scene ?? 0];
    scene.extras = { ...scene.extras, worldSpec: true };
  });
  const missing = reviseGlb(glb, document => {
    for (const mesh of document.meshes) for (const primitive of mesh.primitives) delete primitive.attributes._MS_UV;
  });
  const capture = async (method, bytes, renderer = "webgpu", expected = "ready") => {
    const filename = `sky-${method}.glb`;
    await page.route(`**/${filename}`, route => route.fulfill({ body: bytes, contentType: "model/gltf-binary" }));
    const params = new URLSearchParams(editorView);
    for (const [key, value] of Object.entries({ ao: "off", edgeboost: "off", gltf: `/${filename}`, renderer })) params.set(key, value);
    await page.goto(`${origin}/native.html?${params}`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
    assert.equal(await status.getAttribute("data-state"), expected, await status.textContent());
    if (expected === "error") return status.textContent();
    assert.equal(await page.evaluate(() => window.__worldSpecView.backend), renderer);
    await page.evaluate(() => window.__worldSpecView.settle?.());
    await waitForFrames(page);
    return PNG.sync.read(await host.locator("canvas").screenshot()).data;
  };
  const linked = await capture("linked", glb);
  assert.ok(linked.equals(await capture("only-linked", linkedOnly)), "the duplicate portable record adds no lighting");
  const world = await capture("world", markWorld(glb));
  assert.ok(world.equals(await capture("only-linked-world", markWorld(linkedOnly))), "the linked record also selects the authored sky in WorldSpec");
  const published = pixelChanges(linked, await capture("off", off));
  assert.ok(published > 100, `Linked published virtual sky changed ${published} pixels`);
  const fallback = {};
  for (const backend of ["webgl", "webgpu"]) {
    fallback[backend] = pixelChanges(await capture(`${backend}-portable`, portable, backend), await capture(`${backend}-portable-no-radial`, portableOff, backend));
    // WebGL draws published materials as plain PBR; the radial sky is a WebGPU operation.
    if (backend === "webgl") assert.equal(fallback[backend], 0, `Portable webgl radial sky changed ${fallback[backend]} pixels`);
    else assert.ok(fallback[backend] > 100, `Portable ${backend} radial sky changed ${fallback[backend]} pixels`);
  }
  assert.match(await capture("missing-current-chart", missing, "webgpu", "error"), /MaterialSpec.*WGSL receiver .* is missing its authored UVs/);
  return { edits, published, fallback };
}
