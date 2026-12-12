import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";
import { waitForFrames } from "../../../tools/browser.mjs";

const entry = "linked-environment-look.material.ts";
const filter = "filterEnvironment({ roughness: 0.13, spread })";
const band = "bandLuminance({ spacing: 0.28, softness: 0.06, mask: mul(weight, mix(0.5, 1, step(0.48, uv.y))), lift: vec3(0, 0, 0.16) })";
const source = `import { bandLuminance, defineMaterial, filterEnvironment, mix, mul, param, step, uv, vec3 } from "@superspec/material/v1";
const spread = param.scalar({ label: "Reflection spread", default: 0.42, range: [0, 1] });
const weight = param.scalar({ label: "Luminance band weight", default: 1, range: [0, 1] });
export default defineMaterial({ delivery: "linked",
  base: { baseColor: vec3(0.6, 0.46, 0.57), roughness: 0.25, metalness: 1 },
  live: [${filter}, ${band}],
});`;

function changedPixels(a, b) {
  assert.equal(a.length, b.length);
  let count = 0;
  for (let at = 0; at < a.length; at += 4) {
    if ([0, 1, 2].some(channel => Math.abs(a[at + channel] - b[at + channel]) > 3)) count++;
  }
  return count;
}

/** Compare a Rustwater receiver's authored, linked, and portable environment entry points. */
export async function checkLinkedEnvironmentLook({ page, origin, query, project, ready, revision, openImageProject, reviseGlb }) {
  const environment = structuredClone(project);
  environment.entry = entry;
  environment.modules[entry] = source;
  environment.materials = environment.materials.map(material => material.id === "concrete-slab"
    ? { ...material, entry, parameters: {} } : material);
  environment.lighting = { version: 1, lights: [], ambient: { intensity: 0 }, toneMapping: "none",
    environment: { source: "studio", intensity: 1 },
    sky: { kind: "gradient", zenith: [.45, .95, .76], horizon: [.8, .13, .04], ground: [.07, .063, .42], intensity: Math.PI } };
  const pose = { camera: "6 1.27 .63", target: "1.12 1.27 0", fov: "33" };
  const editView = new URLSearchParams({ ...Object.fromEntries(query), ...pose });
  await page.goto(`${origin}/geometry.html?${editView}`);
  await ready();
  const host = page.locator("#viewport"), canvas = host.locator("canvas[data-renderer=webgpu]");
  async function open(edited) {
    const before = await revision();
    await openImageProject(edited);
    await ready(before);
    assert.equal(await host.getAttribute("data-backend"), "webgpu");
    const button = page.locator('#material-list li[data-material="concrete-slab"] .scene-choose');
    if (await button.getAttribute("aria-pressed") !== "true") {
      const beforeSelect = await revision();
      await button.click();
      await ready(beforeSelect);
    }
    assert.equal(await page.locator("#module").inputValue(), entry);
  }
  const draw = async () => PNG.sync.read(await canvas.screenshot()).data;
  async function exportGlb() {
    await page.locator("#export-ktx2").uncheck();
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120000 }), page.locator("#export-glb").click()]);
    return readFile(await download.path());
  }
  await open(environment);
  const editActive = await draw();
  const exported = await exportGlb();
  const pipelines = await page.evaluate(() => window.__webGpuPipelines);
  const change = async name => {
    const old = await revision();
    const control = page.getByRole("spinbutton", { name, exact: true });
    await control.fill("0");
    await control.press("Tab");
    await ready(old);
    return draw();
  };
  const noBands = await change("Luminance band weight");
  const noSpread = await change("Reflection spread");
  const editable = [changedPixels(editActive, noBands), changedPixels(noBands, noSpread)];
  assert.ok(editable.every(pixels => pixels > 100), `both editable environment operations respond: ${editable}`);
  assert.equal(await page.evaluate(() => window.__webGpuPipelines), pipelines, "environment edits reuse the existing linked pipeline");

  const onlyBand = structuredClone(environment);
  onlyBand.modules[entry] = source.replace(`${filter}, `, "");
  await open(onlyBand);
  const bandExport = await exportGlb();
  const specOf = document => document.materials.map(material => material.extras?.materialSpec)
    .find(spec => spec?.wgslLive?.shader.live?.some(operation => operation.id === "bandLuminance"));
  const isolate = (document, action) => {
    const spec = specOf(document);
    assert.ok(spec, "the selected receiver carries the engine's linked environment record");
    let visible = 0;
    for (const node of document.nodes) {
      if (node.mesh === undefined) continue;
      if (document.meshes[node.mesh].primitives.some(primitive => document.materials[primitive.material]?.extras?.materialSpec === spec)) visible++;
      else delete node.mesh;
    }
    assert.equal(visible, 1, "the reference draws only the authored Rustwater slab");
    action(spec, document);
  };
  let portableFilter;
  const active = reviseGlb(exported, document => isolate(document, spec => {
    const stages = operations => operations.map(({ id, stage }) => [id, stage]);
    const expected = [["filterEnvironment", "environment-reflection"], ["bandLuminance", "reflection-response"]];
    assert.deepEqual(stages(spec.wgslLive.shader.live), expected);
    assert.deepEqual(stages(spec.live), expected);
    assert.deepEqual(Object.keys(spec.wgslLive.shader.live[0].arguments).sort(), ["roughness", "spread"]);
    portableFilter = spec.live[0];
    assert.ok(Object.values(portableFilter.arguments).every(argument => "value" in argument));
    assert.ok("texture" in spec.live[1].arguments.mask, "the portable mask ships in a packed image");
  }));
  const variant = changeSpec => reviseGlb(active, document => changeSpec(specOf(document), document));
  const linkedOnly = variant(spec => { delete spec.live; });
  const bandsOff = variant(spec => { spec.wgslLive.values.weight = 0; });
  const spreadOff = variant(spec => { spec.wgslLive.values.weight = 0; spec.wgslLive.values.spread = 0; });
  const portable = variant(spec => { delete spec.wgslLive; });
  const noEffect = variant(spec => { delete spec.wgslLive; delete spec.live; });
  const mixed = reviseGlb(bandExport, document => isolate(document, spec => { spec.live.unshift(portableFilter); }));
  const noEnvironment = (spec, document) => { document.extras.superspec.lighting.environment = { source: "none", intensity: 0 }; };
  const noEnvironmentNeutral = variant((spec, document) => {
    noEnvironment(spec, document);
    spec.wgslLive.values.weight = 0;
    spec.wgslLive.values.spread = 0;
  });

  async function capture(mode, body) {
    const filename = `linked-environment-${mode}.glb`;
    await page.route(`**/${filename}`, route => route.fulfill({ body, contentType: "model/gltf-binary" }));
    const view = new URLSearchParams({ gltf: `/${filename}`, renderer: "webgpu", gpuprobe: "", ...pose,
      shadows: "off", ao: "off", aa: "off", edgeboost: "off" });
    await page.goto(`${origin}/native.html?${view}`);
    await page.waitForFunction(() => ["ready", "error"].includes(document.getElementById("status").dataset.state), {}, { timeout: 120000 });
    const status = page.locator("#status");
    assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
    assert.equal(await page.evaluate(() => window.__worldSpecView.backend), "webgpu");
    await page.evaluate(() => window.__worldSpecView.settle());
    await waitForFrames(page);
    return PNG.sync.read(await host.locator("canvas").screenshot()).data;
  }
  const authored = await capture("both", active);
  assert.ok(authored.equals(await capture("linked", linkedOnly)), "portable descriptors do not reapply linked operations");
  assert.ok(authored.equals(await capture("mixed", mixed)), "a portable filter still feeds a linked band operation");
  const flat = await capture("band-off", bandsOff);
  const published = [changedPixels(authored, flat), changedPixels(flat, await capture("spread-off", spreadOff))];
  assert.ok(published.every(pixels => pixels > 100), `both published linked operations respond: ${published}`);
  const portablePixels = changedPixels(await capture("portable", portable), await capture("no-effect", noEffect));
  assert.ok(portablePixels > 100, `the ordinary baked fallback still binds both descriptors: ${portablePixels}`);
  assert.ok((await capture("env-off-active", variant(noEnvironment))).equals(await capture("env-off-neutral", noEnvironmentNeutral)),
    "linked environment operations leave scenes without their source unchanged");
  return { editable, published, portablePixels };
}
