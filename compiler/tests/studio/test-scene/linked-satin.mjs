import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { waitForFrames } from "../../../tools/browser.mjs";

/** Compare editable PBR channels with the same program linked in the actual GLB export. */
export async function checkLinkedSatin({ page, origin, query, project, ready, revision, openImageProject, reviseGlb }) {
  const entry = "linked-satin.material.ts";
  const selected = structuredClone(project);
  selected.entry = entry;
  selected.modules[entry] = `import { defineMaterial, mix, param, satin, uv, vec3 } from "@superspec/material/v1";
const amount = param.scalar({ label: "Satin strength", default: 0.65, range: [0, 1] });
const metal = param.scalar({ label: "Metalness", default: 0.85, range: [0, 1] });
export default defineMaterial({ delivery: "linked",
  base: { baseColor: vec3(0.6, 0.48, 0.42), roughness: mix(0.39, 0.62, uv.y), metalness: metal },
  live: [satin({ amount })],
});`;
  selected.materials = selected.materials.map(material => material.id === "concrete-slab"
    ? { ...material, entry, parameters: {} } : material);
  selected.lighting = { version: 1, lights: [], ambient: { intensity: 0 }, toneMapping: "none",
    environment: { source: "studio", intensity: 1 },
    sky: { kind: "gradient", zenith: [.45, .95, .76], horizon: [.8, .13, .04], ground: [.07, .063, .42], intensity: Math.PI } };
  const pose = { camera: "6 1.27 .63", target: "1.12 1.27 0", fov: "33" };
  const viewport = page.locator("#viewport"), canvas = viewport.locator("canvas[data-renderer=webgpu]");
  const pixels = async target => PNG.sync.read(await target.screenshot()).data;
  await page.goto(`${origin}/geometry.html?${new URLSearchParams({ ...Object.fromEntries(query), ...pose })}`);
  await ready();
  const first = await revision();
  await openImageProject(selected);
  await ready(first);
  assert.equal(await viewport.getAttribute("data-backend"), "webgpu");
  const choose = page.locator('#material-list li[data-material="concrete-slab"] .scene-choose');
  if (await choose.getAttribute("aria-pressed") !== "true") {
    const old = await revision();
    await choose.click();
    await ready(old);
  }
  assert.equal(await page.locator("#module").inputValue(), entry);
  const initial = await pixels(canvas);
  await page.locator("#export-ktx2").uncheck();
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.locator("#export-glb").click()]);
  const glb = await readFile(await download.path());
  const pipelines = await page.evaluate(() => window.__webGpuPipelines);
  const old = await revision();
  const amount = page.getByRole("spinbutton", { name: "Satin strength", exact: true });
  await amount.fill("0");
  await amount.press("Tab");
  await ready(old);
  const changed = (before, after) => {
    let count = 0;
    for (let i = 0; i < before.length; i += 4) if (Math.abs(before[i] - after[i]) > 3) count++;
    return count;
  };
  const editable = changed(initial, await pixels(canvas));
  assert.ok(editable > 100, `editable satin changed only ${editable} pixels`);
  assert.equal(await page.evaluate(() => window.__webGpuPipelines), pipelines);
  const fixture = (satin, metal, portable) => reviseGlb(glb, document => {
    const spec = document.materials.map(material => material.extras?.materialSpec)
      .find(material => material?.wgslLive?.shader.live?.some(operation => operation.id === "satin"));
    assert.ok(spec, "the same authored project published linked satin");
    assert.equal(spec.wgslLive.shader.live[0].stage, "surface-response");
    assert.equal(spec.live[0].stage, "surface-response");
    if (!portable) delete spec.live;
    spec.wgslLive.values.amount = satin;
    spec.wgslLive.values.metal = metal;
    for (const node of document.nodes) {
      if (node.mesh === undefined) continue;
      if (!document.meshes[node.mesh].primitives.some(part => document.materials[part.material]?.extras?.materialSpec === spec)) delete node.mesh;
    }
  });
  async function capture(name, body) {
    const file = `linked-satin-${name}.glb`;
    await page.route(`**/${file}`, route => route.fulfill({ body, contentType: "model/gltf-binary" }));
    const view = new URLSearchParams({ gltf: `/${file}`, renderer: "webgpu", gpuprobe: "", ...pose,
      ao: "off", aa: "off", edgeboost: "off" });
    await page.goto(`${origin}/native.html?${view}`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state));
    const status = page.locator("#status");
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    assert.equal(await page.evaluate(() => window.__worldSpecView.backend), "webgpu");
    await page.evaluate(() => window.__worldSpecView.settle());
    await waitForFrames(page);
    return pixels(viewport.locator("canvas"));
  }
  const metallic = await capture("metal", fixture(.65, .85, true));
  const published = changed(metallic, await capture("off", fixture(0, .85, true)));
  assert.ok(published > 100, `linked satin changed only ${published} published metal pixels`);
  assert.ok(metallic.equals(await capture("linked-only", fixture(.65, .85, false))), "the portable operation does not reapply linked satin");
  assert.ok((await capture("dielectric", fixture(.65, .05, true))).equals(await capture("dielectric-off", fixture(0, .05, true))),
    "the linked material's actual metalness gates the satin term");
  return { editable, published };
}
