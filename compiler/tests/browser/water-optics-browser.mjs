import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";
import { nativeExecutable, studioExecutable } from "../../tools/native-executable.mjs";
import { isShaderFailure, launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { listening } from "../../tools/still-capture.mjs";

const { values: { renderer } } = parseArgs({ options: { renderer: { type: "string", default: "both" } } });
assert.ok(["webgl", "webgpu", "both"].includes(renderer));
const root = resolve("generated/water-optics-review");
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, "river-"));
const glb = execFileSync(nativeExecutable("levelspec-compiler", process.env.RUST_CLI),
  ["glb", "tests/studio/test-scene/water.aml", "--textures", "png"], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
const end = 20 + glb.readUInt32LE(12), scene = JSON.parse(glb.toString("utf8", 20, end));
scene.buffers[0].uri = "river.bin";
await writeFile(join(out, "river.bin"), glb.subarray(end + 8));

const water = scene.materials.find(material => material.extras?.materialSpec?.live?.some(op => op.id === "waterOptics"));
assert.ok(water, "The native export must include the optical material");
const optics = water.extras.materialSpec.live.find(op => op.id === "waterOptics").arguments;
optics.clarity.value = .35;
optics.reflectionStrength.value = 2;
const rig = scene.extras.superspec.lighting;
rig.environment = { source: "none", intensity: 1, rotation: 0 };
rig.toneMapping = "none";
rig.exposure = 1;
rig.ambient = { sky: [.5,.5,.5], ground: [.5,.5,.5], intensity: .6 };
rig.lights = [];
// A uniform emitting bed makes its contrast independent of depth, sky color, and directional shadows.
const stone = scene.materials.find(material => material !== water);
stone.pbrMetallicRoughness.baseColorFactor = [0,0,0,1];
stone.emissiveFactor = [.45,.45,.45];
const panorama = Buffer.from(Array.from({length: 32}, () => [250, 4, 8]).flat()).toString("base64");
scene.scenes[0].extras = { ...scene.scenes[0].extras, superspec: { lighting: { version: 1, reflections: {
  version: 1, width: 8, height: 4, probes: [
    { id: "fountain", min: [-1,-2,-3], max: [2.9,2,1], center: [1,0,-1], fade: .55, rgb: panorama },
  ],
} } } };
const sky = rgb => ({ kind: "gradient", zenith: rgb, horizon: rgb, ground: rgb, intensity: Math.PI });
const save = name => writeFile(join(out, name + ".gltf"), JSON.stringify(scene));
rig.sky = sky([.03,.09,.8]);
await save("day");
rig.sky = sky([.7,.08,.02]);
await save("dusk");
rig.sky = sky([.03,.09,.8]);
const capture = scene.scenes[0].extras.superspec.lighting.reflections.probes[0];
capture.max[0] = 8;
await save("covered-river");
stone.emissiveFactor = [0,0,0];
await save("covered-dark-bed");
stone.emissiveFactor = [.45,.45,.45];
optics.reflectionStrength.value = 0;
await save("zero-gain-probe");
delete scene.scenes[0].extras.superspec.lighting.reflections;
await save("zero-gain-sky");
optics.reflectionStrength.value = 2;
await save("empty");
stone.emissiveFactor = [0,0,0];
await save("dark-bed");
// Only the left half of the raised shelf writes opaque depth. Through the other half, the bed is still deep.
stone.emissiveFactor = [.45,.45,.45];
const mask = new PNG({ width: 2, height: 1 });
mask.data.set([255,255,255,255, 255,255,255,0]);
const image = scene.images.push({ uri: "data:image/png;base64," + PNG.sync.write(mask).toString("base64") }) - 1;
const sampler = scene.samplers.push({ magFilter: 9728, minFilter: 9728 }) - 1;
const texture = scene.textures.push({ source: image, sampler }) - 1;
const masked = structuredClone(stone);
masked.alphaMode = "MASK";
masked.alphaCutoff = .5;
masked.pbrMetallicRoughness.baseColorTexture = { index: texture };
const shelf = scene.nodes.find(node => node.name === "deep-step");
shelf.translation = [0,0,1.30];
scene.meshes[shelf.mesh].primitives[0].material = scene.materials.push(masked) - 1;
await save("cutout");
const studio = spawn(studioExecutable(), ["serve", "--artifacts", out, "--ui", resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer")],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
const exited = once(studio, "close");
let browser;
try {
  const origin = await listening(studio, exited);
  browser = await launchBrowser({ webgpu: renderer !== "webgl" });
  for (const backend of renderer === "both" ? ["webgl", "webgpu"] : [renderer]) {
    const page = await browser.newPage({ viewport: { width: 860, height: 640 } });
    page.setDefaultNavigationTimeout(60_000);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (isShaderFailure(message.text())) errors.push(message.text()); });
    async function loadScene(name, disabled = false) {
      const query = new URLSearchParams({ gltf: "/artifacts/" + name + ".gltf", renderer: backend, graphics: "medium",
        gpuprobe: "", "water-time": "0", ao: "off", aa: "off", shadows: "off",
        projection: "orthographic", "view-height": "6", camera: "3.5,.999,8", target: "3.5,1,0" });
      if (disabled) query.set("reflectionprobes", "off");
      await page.goto(origin + "/native.html?" + query, { waitUntil: "domcontentloaded" });
      const status = page.locator('#status:is([data-state="ready"], [data-state="error"])');
      await status.waitFor();
      assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
      assert.equal(await status.getAttribute("data-renderer"), backend);
      await page.evaluate(() => window.__worldSpecView.render());
      await waitForFrames(page);
    }
    async function measureWater() {
      return page.evaluate(async () => {
        const { scene, renderer, render, backend } = window.__worldSpecView;
        const water = ["fountain", "river"].map(name => scene.getObjectByName(name));
        const original = renderer.render;
        let passes = 0;
        let captureMs = 0;
        renderer.render = function (...args) {
          const target = this.getRenderTarget();
          if (target?.texture.name !== "Water opaque depth" && target?.depthTexture?.name !== "Water opaque depth")
            return original.apply(this, args);
          passes++;
          const before = performance.now();
          try { return original.apply(this, args); }
          finally { captureMs += performance.now() - before; }
        };
        const sync = () => backend === "webgpu" ? renderer.backend.device.queue.onSubmittedWorkDone() : renderer.getContext().finish();
        const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
        const results = [];
        try {
          for (const count of [0, 1, 2]) {
            water.forEach((node, index) => { node.visible = index < count; });
            render();
            await sync();
            const durations = [], depth = [];
            for (let i = 0; i < 11; i++) {
              passes = captureMs = 0;
              const start = performance.now();
              render();
              await sync();
              durations.push(performance.now() - start);
              depth.push(captureMs);
              if (passes !== Number(count > 0)) throw Error("Visible surfaces: " + count + ", depth passes: " + passes);
            }
            results.push({ count, depthPasses: passes, depthSubmissionMedianMs: median(depth), completedFrameMedianMs: median(durations) });
          }
        } finally {
          renderer.render = original;
          water.forEach(node => { node.visible = true; });
          render();
        }
        return results;
      });
    }
    const points = {
      inside: [.55, .45], fade: [2.64, .45], outside: [4.15, .5], deep: [6.5, .5],
      hole: [1.5, 1], shelf: [6.34, .5], opening: [6.66, .5],
    };
    async function sample(label) {
      await page.evaluate(async () => {
        const view = window.__worldSpecView;
        if (view.backend === "webgpu") await view.renderer.backend.device.queue.onSubmittedWorkDone();
      });
      await waitForFrames(page);
      const coords = await page.evaluate(points => Object.fromEntries(Object.entries(points).map(([key,[x,y]]) => {
        const { camera } = window.__worldSpecView;
        const { x: u, y: v } = camera.position.clone().set(x,0,-y).project(camera);
        return [key, [(1+u)/2, (1-v)/2]];
      })), points);
      const image = PNG.sync.read(await page.locator("#viewport canvas").screenshot({ path: join(out, backend+"-"+label+".png") }));
      return Object.fromEntries(Object.entries(coords).map(([name, [u,v]]) => {
        const rgb = [0, 0, 0];
        const x = Math.round(u * image.width), y = Math.round(v * image.height);
        assert.ok(x > 3 && x < image.width - 4 && y > 3 && y < image.height - 4);
        for (let row = y - 2; row <= y + 2; row++) {
          for (let column = x - 2; column <= x + 2; column++) {
            const offset = (row * image.width + column) * 4;
            rgb.forEach((_, c) => rgb[c] += image.data[offset + c] / 25);
          }
        }
        return [name, rgb.map(Math.round)];
      }));
    }
    await loadScene("day");
    const day = await sample("day");
    await loadScene("dusk");
    const dusk = await sample("dusk");
    await loadScene("day", true);
    const disabled = await sample("disabled");
    await loadScene("empty");
    const empty = await sample("empty");
    await waitForFrames(page);
    await page.evaluate(() => {
      const { scene, render } = window.__worldSpecView;
      const target = scene.getObjectByName("deep-step");
      if (!target) throw Error("Missing movable bed step");
      target.position.z += 1.32;
      target.updateMatrix();
      target.updateMatrixWorld(true);
      render();
    });
    const moved = await sample("raised-step");
    await page.evaluate(() => {
      const { scene, render } = window.__worldSpecView;
      scene.getObjectByName("riverbed").visible = false;
      scene.getObjectByName("deep-step").visible = false;
      render();
    });
    const noBed = await sample("open-water");
    await loadScene("dark-bed");
    const dark = await sample("dark-bed");
    await loadScene("cutout");
    const cutout = await sample("cutout");
    await loadScene("covered-river");
    const covered = await sample("covered-river");
    await loadScene("covered-dark-bed");
    const coveredDark = await sample("covered-dark-bed");
    await loadScene("zero-gain-probe");
    const zeroProbe = await sample("zero-gain-probe");
    await loadScene("zero-gain-sky");
    const zeroSky = await sample("zero-gain-sky");
    const measurements = { day, dusk, disabled, empty, moved, noBed, dark, cutout, covered, coveredDark, zeroProbe, zeroSky };
    await writeFile(join(out, backend+"-pixels.json"), JSON.stringify(measurements,null,2));
    console.log(backend + " water optics measurements and screenshots: " + out);
    assert.deepEqual(errors, []);
    const delta = (a, b) => Math.max(...a.map((channel, i) => Math.abs(channel - b[i])));
    // WebGL draws plain PBR: water optics and material reflection probes are live operations, so only WebGPU is measured.
    if (backend === "webgl") {
      await page.close();
      continue;
    }
    assert.ok(empty.outside[0] - empty.deep[0] > 22, "The shallower bed must transmit more of the neutral stone.");
    assert.ok(moved.deep[0] - empty.deep[0] > 22, "Raising the step must restore the shallow transmission on the next frame.");
    // Difference the bright and black bed at each location to remove reflection and pigment.
    // The surviving fraction at 1.35 m relative to 0.03 m must follow the metre-based transmission.
    const linear = byte => byte <= 10 ? byte / (255 * 12.92) : ((byte / 255 + .055) / 1.055) ** 2.4;
    for (const [lightBed, darkBed] of [[empty, dark], [covered, coveredDark]]) {
      const contrast = key => linear(lightBed[key][0]) - linear(darkBed[key][0]);
      const ratio = contrast("deep") / contrast("outside");
      assert.ok(Math.abs(ratio - .35 ** 1.32) < .035, "Linear-light bed transmission ratio was " + ratio);
    }
    assert.ok(delta(covered.deep, empty.deep) >= 4, "The extended probe must reach the deep step.");
    assert.ok(delta(zeroProbe.deep, zeroSky.deep) <= 1 && delta(zeroSky.deep, empty.deep) >= 4,
      "Zero reflection strength must suppress either reflection source.");
    assert.ok(cutout.shelf[0] - cutout.opening[0] > 35, "Water depth must follow the alpha-tested shelf through its opening.");
    assert.ok(noBed.deep[0] + 10 < empty.deep[0], "With no bed the water must reach its deep tint.");
    assert.ok(delta(empty.deep, day.deep) <= 2, "A distant probe changed the river.");
    assert.ok(delta(day.inside, empty.inside) >= 4, "The covered fountain must reflect the red probe.");
    assert.ok(delta(day.inside, dusk.inside) <= 2, "A fully covered fountain leaked the sky reflection.");
    assert.ok(delta(day.outside, dusk.outside) >= 4, "Changing the fallback sky must affect the uncovered river.");
    assert.ok(delta(day.fade, empty.fade) < delta(day.inside, empty.inside) &&
      delta(day.fade, empty.fade) > 0, "The probe must fade at the bank.");
    for (const key of Object.keys(points)) assert.ok(delta(disabled[key], empty[key]) <= 2, "Disabled probes must match an empty field at "+key);
    assert.ok(delta(empty.hole, empty.outside) > 3 && delta(empty.hole, dusk.hole) <= 2, "The island in the water hole must stay dry.");
    await loadScene("day");
    const withProbe = await measureWater();
    await loadScene("empty");
    const skyOnly = await measureWater();
    await writeFile(join(out, backend + "-timings.json"), JSON.stringify({ withProbe, skyOnly }, null, 2));
    await page.close();
  }
} finally {
  try { await browser?.close(); } finally { studio.kill(); await exited; }
}
