import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { waitForFrames } from "../../../tools/browser.mjs";

/** Exercise live parameters in Item Studio and export the same Rustwater receiver through glTF. */
export async function checkLinkedSpecular({ page, origin, query, project, ready, revision, openImageProject, reviseGlb }) {
  const entry = "linked-specular.material.ts";
  const selected = structuredClone(project);
  selected.entry = entry;
  selected.modules[entry] = `import { defineMaterial, grazingFalloff, param, scaleSpecular, uv, vec3 } from "@superspec/material/v1";
const factor = param.scalar({ label: "Specular factor", default: 0.35, range: [-1, 3] });
const grazing = param.scalar({ label: "Grazing weight", default: 1, range: [0, 1] });
export default defineMaterial({
  delivery: "linked",
  base: { baseColor: vec3(0.22, 0.38, 0.28), roughness: 0.55, metalness: 1 },
  live: [scaleSpecular({ factor, mask: uv.y }), grazingFalloff({ from: 0.34, to: 0.06, mask: grazing })],
});`;
  selected.materials = selected.materials.map(material => material.id === "concrete-slab" ? { ...material, entry, parameters: {} } : material);
  const altitude = .25;
  selected.lighting = { version: 1, lights: [{ role: "sun", kind: "directional", direction: [-Math.sqrt(1 - altitude * altitude), 0, altitude],
    color: [1, 1, 1], intensity: 3, castsShadow: true }], ambient: { intensity: 0 },
    environment: { source: "none", intensity: 0 }, toneMapping: "none" };
  const pose = { camera: "6 1.27 .63", target: "1.12 1.27 0", fov: "33" };
  const editView = new URLSearchParams({ ...Object.fromEntries(query), ...pose });
  await page.goto(`${origin}/geometry.html?${editView}`);
  await ready();
  const before = await revision();
  await openImageProject(selected);
  await ready(before);
  const host = page.locator("#viewport"), canvas = host.locator("canvas[data-renderer=webgpu]");
  assert.equal(await host.getAttribute("data-backend"), "webgpu");
  const button = page.locator('#material-list li[data-material="concrete-slab"] .scene-choose');
  if (await button.getAttribute("aria-pressed") !== "true") {
    const beforeSelect = await revision();
    await button.click();
    await ready(beforeSelect);
  }
  assert.equal(await page.locator("#module").inputValue(), entry);
  const draw = async () => PNG.sync.read(await canvas.screenshot()).data;
  const brightened = (old, current) => {
    let pixels = 0;
    for (let at = 1; at < old.length; at += 4) if (current[at] - old[at] > 2) pixels++;
    return pixels;
  };
  const edited = await draw();
  await page.locator("#export-ktx2").uncheck();
  const saved = page.waitForEvent("download", { timeout: 120000 });
  await page.locator("#export-glb").click();
  const published = await readFile(await (await saved).path());
  await ready(before);
  const pipelines = await page.evaluate(() => window.__webGpuPipelines);
  const beforeScale = await revision();
  const factor = page.getByRole("spinbutton", { name: "Specular factor", exact: true });
  await factor.fill("1");
  await factor.press("Tab");
  await ready(beforeScale);
  const editableScale = brightened(edited, await draw());
  assert.ok(editableScale > 100, `the live F0 parameter brightens the linked Studio slab (${editableScale} pixels)`);
  assert.equal(await page.evaluate(() => window.__webGpuPipelines), pipelines, "the F0 edit keeps the linked GPU pipeline");

  const linkedSpec = document => document.materials.map(material => material.extras?.materialSpec)
    .find(spec => spec?.wgslLive?.shader.live?.some(operation => operation.id === "grazingFalloff"));
  const isolate = (document, action) => {
    const spec = linkedSpec(document);
    assert.ok(spec, "export retains both linked specular operations");
    let visible = 0;
    for (const node of document.nodes) {
      if (node.mesh === undefined) continue;
      if (document.meshes[node.mesh].primitives.some(primitive => document.materials[primitive.material]?.extras?.materialSpec === spec)) visible++;
      else delete node.mesh;
    }
    assert.equal(visible, 1, "the experiment draws only the exported Rustwater slab");
    action(spec);
  };
  const active = reviseGlb(published, document => isolate(document, spec => {
    assert.deepEqual(spec.wgslLive.shader.live.map(operation => operation.id), ["scaleSpecular", "grazingFalloff"]);
    assert.deepEqual(spec.live.map(operation => operation.id), ["scaleSpecular", "grazingFalloff"]);
  }));
  const withSpec = action => reviseGlb(active, document => action(linkedSpec(document)));
  const scaleOff = withSpec(spec => { spec.wgslLive.values.factor = 1; });
  const grazingOff = withSpec(spec => { spec.wgslLive.values.grazing = 0; });
  const linkedOnly = withSpec(spec => { delete spec.live; });
  const capture = async (mode, body, shadows = "on") => {
    const filename = `linked-specular-${mode}.glb`;
    await page.route(`**/${filename}`, route => route.fulfill({ body, contentType: "model/gltf-binary" }));
    const view = new URLSearchParams({ gltf: `/${filename}`, renderer: "webgpu", gpuprobe: "", shadows,
      ...pose, ao: "off", aa: "off", edgeboost: "off" });
    await page.goto(`${origin}/native.html?${view}`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
    const status = page.locator("#status");
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    assert.equal(await page.evaluate(() => window.__worldSpecView.backend), "webgpu");
    await page.evaluate(() => window.__worldSpecView.settle());
    await waitForFrames(page);
    return PNG.sync.read(await host.locator("canvas").screenshot()).data;
  };
  const authored = await capture("active", active);
  const clonePreserved = await page.evaluate(() => {
    let source;
    window.__worldSpecView.scene.traverse(object => { if (object.material?.specularOperations) source = object.material; });
    if (!source) return false;
    const clone = source.clone();
    const keeps = clone.specularOperations?.grazing && clone.specularOperations.scale.length === 1 && clone.liveProgramId === source.liveProgramId;
    clone.dispose();
    return !!keeps;
  });
  assert.ok(clonePreserved, "linked material clones preserve the BRDF operations");
  const publishedScale = brightened(authored, await capture("scale-off", scaleOff));
  const publishedGrazing = brightened(await capture("grazing-off", grazingOff), authored);
  assert.ok(publishedScale > 100, `the published linked F0 cut changes the specular lobe (${publishedScale} pixels)`);
  assert.ok(publishedGrazing > 100, `the published linked F90 ramp changes the specular lobe (${publishedGrazing} pixels)`);
  assert.ok(authored.equals(await capture("only", linkedOnly)), "portable descriptors do not reapply bound F0 or F90");
  assert.ok((await capture("uncovered-active", active, "off")).equals(await capture("uncovered-neutral", grazingOff, "off")),
    "the linked F90 ramp is inactive without receiving shadow coverage");
  return { editableScale, publishedScale, publishedGrazing };
}
