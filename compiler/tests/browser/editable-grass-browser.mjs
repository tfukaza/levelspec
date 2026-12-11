import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { PNG } from "pngjs";
import { preview } from "vite";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { studioExecutable } from "../../tools/native-executable.mjs";
import { buildProject, loadLawn } from "../studio/test-scene/build.mjs";

const native = process.argv.includes("--native");
const webglOnly = process.argv.includes("--webgl-only");
const bounded = process.argv.includes("--boundary");
const brush = process.argv.includes("--brush");
const lit = process.argv.includes("--lit");
const authoredCamera = process.argv.includes("--authored-camera");
const cameraBlur = authoredCamera || process.argv.includes("--camera-blur");
const rootMaterial = cameraBlur || lit || brush || bounded || process.argv.includes("--root-material");
const shadows = process.argv.includes("--shadow") || rootMaterial;
const root = resolve(process.env.STUDIO_UI_ROOT ?? (native ? "generated/native-viewer" : "generated/rust-editor"));
const output = resolve(process.env.OUT ?? "generated/verification/editable-grass");
await mkdir(output, { recursive: true });
const studio = native && !process.env.STUDIO_URL
  ? spawn(studioExecutable(), ["serve", "--ui", root, "--port", "0"], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true })
  : undefined;
const origin = process.env.STUDIO_URL ?? (studio ? await Promise.race([
  (async () => {
    for await (const line of createInterface({ input: studio.stderr })) {
      const match = line.match(/listening at (http:\/\/[^/\s]+)/);
      if (match) return match[1];
    }
  })(),
  once(studio, "exit").then(([code]) => { throw Error("Native Studio exited " + code); }),
]) : undefined);
const server = origin ? undefined : await preview({ configFile: false, build: { outDir: root }, preview: { host: "127.0.0.1", port: 0 } });
const host = origin ?? "http://127.0.0.1:" + server.httpServer.address().port;
const compiler = native ? "native" : "wasm";

const lawn = loadLawn(brush ? process.env.LAWN ?? "generated/verification/treespec-accent/test-scene-lawn.json" : undefined);
if (brush) assert.ok(lawn.batches.some(batch => batch.foliage.patch === "lawn-accent" &&
  batch.foliage.tip.palette?.length === 4), "generate the authored accent lawn with LAWN_ACCENT=1");
if (lit) for (const batch of lawn.batches) batch.foliage.profile = "lit";
// Use the same authored ground, blades and placements in both pigment routes.
if (!rootMaterial) for (const batch of lawn.batches) {
  delete batch.foliage.material;
  if (shadows) batch.foliage.tip.amount = .85;
}
// The bounded variant uses the same settings as the native LAWN_BOUNDARY generator.
if (bounded) for (const batch of lawn.batches) {
  batch.foliage.rejection = { boundary: .22, fill: 0, grazing: 15, grazingKeep: .5 };
}
const { project } = buildProject(64, undefined, { batches: false, grass: lawn });
project.materials = rootMaterial ? project.materials.filter(({ id }) => id === "painted-lawn" || id === "painted-grass") : [];
if (authoredCamera) {
  assert.ok(brush, "the authored camera needs two independently selectable lawn patches");
  project.style = { version: 1, camera: { grassBlur: { radiusPixels: .8, patch: "lawn-accent", minLevel: 0 } } };
}
const projectFile = (name, data) => ({ name: name + ".studio.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });

function masks(first, second, tolerance = 0) {
  assert.equal(first.width, second.width);
  assert.equal(first.height, second.height);
  let a = 0, b = 0, overlap = 0, changed = 0, error = 0;
  for (let i = 0; i < first.data.length; i += 4) {
    const color = image => image.data[i + 1] > Math.max(image.data[i], image.data[i + 2]) + 11;
    const aa = color(first), bb = color(second);
    a += aa; b += bb; overlap += aa && bb;
    if (aa && bb) error += [0, 1, 2].reduce((sum, channel) => sum + Math.abs(first.data[i + channel] - second.data[i + channel]), 0);
    changed += Math.abs(first.data[i] - second.data[i]) > tolerance || Math.abs(first.data[i + 1] - second.data[i + 1]) > tolerance ||
      Math.abs(first.data[i + 2] - second.data[i + 2]) > tolerance;
  }
  return { a, b, overlap: overlap / Math.max(1, a + b - overlap), interior: error / Math.max(1, overlap * 3), changed };
}

let browser;
try {
  browser = await launchBrowser();
  const results = new Map();
  for (const backend of webglOnly ? ["webgl"] : ["webgl", "webgpu"]) {
    const page = await browser.newPage({ viewport: { width: 1150, height: 760 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
      if (process.env.DEBUG_FOLIAGE && ["error", "warning"].includes(message.type())) console.log(backend, message.type(), message.text());
    });
    await page.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
    if (authoredCamera) await page.addInitScript(backend => {
      window.cameraShaderBuilds = 0;
      const prototype = backend === "webgpu" ? window.GPUDevice?.prototype : WebGL2RenderingContext.prototype;
      if (!prototype) return;
      const method = backend === "webgpu" ? "createShaderModule" : "compileShader";
      const build = prototype[method];
      prototype[method] = function (...args) {
        window.cameraShaderBuilds++;
        return build.apply(this, args);
      };
    }, backend);
    if (shadows && backend === "webgpu") await page.addInitScript(brush => {
      window.grassShadowShaders = { vertices: 0, duplicateSurfaceFilters: 0, brushBuffers: [], deformedLitNormals: 0, litShadowFilters: 0 };
      if (!window.GPUDevice) return;
      const create = GPUDevice.prototype.createShaderModule;
      const brushModules = new WeakSet();
      GPUDevice.prototype.createShaderModule = function (descriptor) {
        const source = descriptor.code;
        if (source.includes("msFoliageRootShadow") && source.includes("@vertex")) window.grassShadowShaders.vertices++;
        if (source.includes("msGrassTipFade") && source.includes("textureSampleCompare(")) window.grassShadowShaders.duplicateSurfaceFilters++;
        if (source.includes("@vertex") && source.includes("msGrassInstanceNormal")) window.grassShadowShaders.deformedLitNormals++;
        if (source.includes("@fragment") && source.includes("msGrassAlbedo") && source.includes("textureSampleCompare(")) window.grassShadowShaders.litShadowFilters++;
        const shader = create.call(this, descriptor);
        if (brush && source.includes("msGrassBrush") && source.includes("@fragment")) brushModules.add(shader);
        return shader;
      };
      if (brush) {
        for (const name of ["createRenderPipeline", "createRenderPipelineAsync"]) {
          const make = GPUDevice.prototype[name];
          GPUDevice.prototype[name] = function (descriptor) {
            if (brushModules.has(descriptor.fragment?.module)) window.grassShadowShaders.brushBuffers.push(descriptor.vertex.buffers.length);
            return make.call(this, descriptor);
          };
        }
      }
    }, brush);
    const query = new URLSearchParams({ renderer: backend, gpuprobe: "", ao: "off", shadows: shadows ? "on" : "off" });
    if (native) query.set("backend", "native");
    if (cameraBlur && !authoredCamera) {
      query.set("grassblur", brush ? "0.8" : "1.2");
      if (brush) query.set("grassblurpatch", "lawn-accent");
      else if (lit) query.set("grassblurfrom", "0");
    }
    await page.goto(host + "/geometry.html?" + query);
    await page.locator('#status[data-state="ready"]').waitFor({ timeout: 35_000 });
    const begin = await page.locator("#viewport").getAttribute("data-revision");
    await page.locator("#open-project").setInputFiles(projectFile("editable-grass", project));
    await page.waitForFunction(revision => {
      const status = document.querySelector("#status"), viewport = document.querySelector("#viewport");
      if (status.dataset.state === "error") throw Error(status.textContent + " " + document.querySelector("#diagnostics").textContent);
      return status.dataset.state === "ready" && viewport.dataset.revision !== revision && window.__scene.foliage.meshes().length > 0;
    }, begin, { timeout: 35_000 });
    const view = page.locator("#viewport");
    if (shadows) await page.evaluate(() => {
      const view = window.__scene, Three = window.__three;
      const grass = new Three.Box3();
      for (const mesh of view.foliage.meshes()) grass.expandByObject(mesh);
      const center = grass.getCenter(new Three.Vector3());
      // Same concrete pillar exercise as the WebGL grass study, isolated from color.
      const pillar = new Three.Mesh(new Three.BoxGeometry(.8, .8, 2), new Three.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
      pillar.name = "test/root-shadow-pillar";
      pillar.position.set(center.x, center.y, grass.min.z + 1);
      pillar.castShadow = true;
      view.scene.add(pillar);
      view.setLighting(view.lights.lighting, view.lights.style);
      view.draw();
    });
    if (backend === "webgpu") assert.equal(await view.getAttribute("data-backend"), "webgpu");
    const selector = backend === "webgpu" ? "#viewport canvas[data-renderer=webgpu]" : "#viewport canvas";
    const samples = new Map();
    for (const pose of ["near", "wind", "far", "return"]) {
      const data = await page.evaluate(({ pose, cameraBlur }) => {
        const scene = window.__scene;
        const Three = window.__three;
        scene.setContinuous(false);
        const box = new Three.Box3();
        for (const mesh of scene.models.children) {
          if (mesh.userData.foliage?.family === "grass") { box.expandByObject(mesh); continue; }
          mesh.visible = false;
        }
        const center = box.getCenter(new Three.Vector3());
        const span = box.getSize(new Three.Vector3()).length();
        const d = pose === "far" ? 2.8 : .46;
        scene.camera.position.set(center.x - span * d, center.y - span * d, box.max.z + (pose === "far" ? 6 : .8));
        scene.controls.target.copy(center);
        scene.controls.update();
        const renderer = scene.editableRenderer?.renderer;
        // Controls can queue another draw in this browser frame. Inspect a complete graph evaluation.
        if (cameraBlur && renderer) scene.editableRenderer.post?.graph.invalidate();
        const counted = [];
        const draw = renderer?.render;
        if (cameraBlur && renderer) renderer.render = function (target, camera) {
          const buffer = this.getRenderTarget();
          const pass = target.name.startsWith("Grass blur ") ? {
            name: target.name, size: [buffer?.width, buffer?.height], samples: buffer?.samples,
          } : undefined;
          const result = draw.call(this, target, camera);
          if (pass) counted.push(pass);
          return result;
        };
        try {
          if (pose === "wind") { scene.clock.last = 0; scene.animatedFrame(100); }
          else scene.draw();
        } finally {
          if (cameraBlur && renderer) renderer.render = draw;
        }
        return {
          blurPasses: cameraBlur && renderer ? counted : undefined,
          blurLayers: cameraBlur && renderer ? [...(scene.editableLook?.grassBlur?.meshes ?? [])]
            .filter(mesh => mesh.visible).map(mesh => mesh.layers.mask) : undefined,
          vendor: scene.editableRenderer?.renderer.backend.device.adapterInfo?.vendor,
          foliage: scene.foliageState().described.patches.find(patch => patch.kind === "grass" && patch.id === "lawn"),
          frame: scene.frameStats, time: scene.time, backendError: document.querySelector("#viewport").dataset.backendError,
          storage: scene.editableRenderer ? scene.foliage.meshes().filter(mesh => mesh.count > 0).map(mesh => {
            const buffer = scene.editableRenderer.renderer.backend.get(mesh.instanceMatrix).buffer;
            return { expectedBytes: mesh.instanceMatrix.array.byteLength, bytes: buffer?.size, used: Boolean(buffer?.usage & GPUBufferUsage.STORAGE) };
          }) : undefined,
          meshes: scene.foliage.meshes().slice(0, 4).map(mesh => ({ count: mesh.count, size: mesh.instanceMatrix.count,
            geometry: mesh.geometry.uuid, matrix: Array.from(mesh.instanceMatrix.array.slice(0, 16)) })),
        };
      }, { pose, cameraBlur });
      await waitForFrames(page, 3);
      const png = PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, [compiler, backend, pose].join("-") + ".png") }));
      assert.ok(data.foliage?.tilesDrawn > 0, JSON.stringify(data));
      assert.equal(data.backendError, undefined);
      if (backend === "webgpu") assert.ok(data.storage?.length && data.storage.every(row => row.used && row.expectedBytes === row.bytes), JSON.stringify(data.storage));
      samples.set(pose, { png, data });
      console.log(JSON.stringify({ compiler, backend, pose, ...data }));
      if (cameraBlur && backend === "webgpu") {
        const expected = brush ? pose !== "far" : lit || pose === "far";
        assert.deepEqual(data.blurPasses.map(pass => pass.name.replace(" [ RTT ]", "")), expected
          ? ["Grass blur blocker depth", "Grass blur coverage", "Grass blur horizontal", "Grass blur vertical"] : []);
        assert.ok(data.blurLayers.every(layers => layers === 1), "drawing leaves the selected grass on its source camera layers");
        for (const pass of data.blurPasses) {
          assert.deepEqual(pass.size, [png.width, png.height]);
          assert.equal(pass.samples, 0, "the coverage filter uses one raster sample per pixel");
        }
      }
      if (cameraBlur && backend === "webgpu" && pose === (brush ? "near" : "far")) {
        const check = await page.evaluate(() => {
          const view = window.__scene;
          const renderer = view.editableRenderer.renderer;
          const capture = view.editableLook.grassBlur;
          const selected = [...capture.meshes].filter(mesh => mesh.visible);
          const excluded = selected[0];
          if (selected.length < 2) throw Error("The blur fixture needs two independently visible meshes.");
          const layers = excluded.layers.mask;
          excluded.layers.set(10);
          const before = () => ({
            camera: view.camera.layers.mask,
            layers: selected.map(mesh => mesh.layers.mask),
            target: renderer.getRenderTarget()?.uuid ?? null,
            mrt: renderer.getMRT()?.id ?? null,
            shadow: renderer.shadowMap.enabled,
            clear: renderer.getClearAlpha(),
            visible: selected.map(mesh => mesh.visible),
          });
          const draw = renderer.render, drawObject = renderer.renderObject;
          const saved = before();
          let sawExcluded = false, injected = false, recovered = false;
          renderer.renderObject = function (object, scene, ...args) {
            if (object === excluded && scene.name === "Grass blur coverage") sawExcluded = true;
            return drawObject.call(this, object, scene, ...args);
          };
          try {
            view.editableRenderer.post?.graph.invalidate();
            view.draw();
            view.editableRenderer.post?.graph.invalidate();
            renderer.render = function (scene, ...args) {
              if (scene.name === "Grass blur coverage") {
                injected = true;
                throw Error("intentional grass blur draw failure");
              }
              return draw.call(this, scene, ...args);
            };
            try { view.draw(); }
            catch (error) { recovered = error.message === "intentional grass blur draw failure"; }
            return { before: saved, after: before(), sawExcluded, injected, recovered };
          } finally {
            renderer.render = draw;
            renderer.renderObject = drawObject;
            excluded.layers.mask = layers;
            view.draw();
          }
        });
        assert.equal(check.sawExcluded, false, "grass outside the original camera layers stays outside the coverage pass");
        assert.equal(check.injected && check.recovered, true);
        assert.deepEqual(check.before, check.after, "a failed auxiliary draw restores camera, mesh, and renderer state");
      }
      if (cameraBlur && !brush && pose === "far") {
        await page.evaluate(() => {
          const view = window.__scene;
          const layers = view.foliage.meshes().map(mesh => [mesh, mesh.layers.mask]);
          window.verifiedGrassBlur = { settings: view.grassBlur, binding: view.editableLook?.grassBlur, layers };
          if (view.editableLook) view.editableLook.grassBlur = undefined;
          else { view.grassBlur = null; for (const [mesh] of layers) mesh.layers.enable(0); }
          view.draw();
        });
        await waitForFrames(page, 3);
        const sharp = PNG.sync.read(await page.locator(selector).screenshot({
          path: resolve(output, [compiler, backend, "far-sharp"].join("-") + ".png"),
        }));
        await page.evaluate(() => {
          const view = window.__scene;
          const { settings, binding, layers } = window.verifiedGrassBlur;
          view.grassBlur = settings;
          if (view.editableLook) view.editableLook.grassBlur = binding;
          for (const [mesh, mask] of layers) mesh.layers.mask = mask;
          view.draw();
          delete window.verifiedGrassBlur;
        });
        const changed = masks(sharp, png, 3).changed;
        console.log(JSON.stringify({ compiler, backend, farGrassBlurPixels: changed }));
        assert.ok(changed > 100, "the selected distant grass is softened");
      }
    }
    const fine = brush || lit;
    const returned = masks(samples.get("wind").png, samples.get("return").png, fine ? 3 : 0);
    assert.ok(returned.changed <= (fine ? 12 : 0), "camera return must restore the packed draw: " + JSON.stringify(returned));
    const wind = masks(samples.get("near").png, samples.get("wind").png);
    assert.ok(wind.changed > 200, JSON.stringify(wind));
    assert.ok(samples.get("wind").data.time > samples.get("near").data.time);
    assert.notDeepEqual(samples.get("near").data.foliage.levels.map(level => level.drawn),
      samples.get("far").data.foliage.levels.map(level => level.drawn));
    assert.deepEqual(samples.get("near").data.meshes.map(x => x.geometry), samples.get("far").data.meshes.map(x => x.geometry));
    if (lit) {
      const authoredLighting = await page.evaluate(() => {
        const view = window.__scene;
        const record = structuredClone(view.lights.lighting);
        const direct = structuredClone(record);
        direct.environment.source = "none";
        view.setLighting(direct, view.lights.style);
        view.draw();
        return record;
      });
      await waitForFrames(page, 3);
      samples.set("lit-without-environment", { png: PNG.sync.read(await page.locator(selector).screenshot({
        path: resolve(output, [compiler, backend, "lit-without-environment"].join("-") + ".png"),
      })) });
      if (cameraBlur) {
        await page.evaluate(() => {
          const view = window.__scene, Three = window.__three;
          const sun = view.lights.sun;
          const excluded = new Three.DirectionalLight(0xff0000, 12);
          excluded.layers.set(10);
          excluded.position.copy(sun.position);
          excluded.name = "test/grass-capture-excluded-light";
          const distance = view.camera.position.distanceTo(view.controls.target);
          const size = distance * .09;
          const blocker = new Three.Mesh(new Three.PlaneGeometry(size, size), new Three.MeshBasicMaterial({ color: 0xff00ff, toneMapped: false }));
          blocker.name = "test/grass-capture-blocker";
          blocker.quaternion.copy(view.camera.quaternion);
          blocker.position.lerpVectors(view.camera.position, view.controls.target, .15);
          view.scene.add(excluded, blocker);
          window.grassCaptureTest = { sun, excluded, blocker, sunLayers: sun.layers.mask, viewLayers: view.camera.layers.mask };
          sun.layers.set(4);
        });
        async function capture(name, sun, excluded = false, blocked = false) {
          await page.evaluate(({ sun, excluded, blocked }) => {
            const view = window.__scene;
            const test = window.grassCaptureTest;
            if (sun) view.camera.layers.enable(4);
            else view.camera.layers.disable(4);
            test.excluded.visible = excluded;
            test.blocker.visible = blocked;
            view.draw();
            if (test.sun.layers.mask !== 1 << 4 || test.excluded.layers.mask !== 1 << 10 ||
                view.camera.layers.isEnabled(4) !== sun) throw Error("Grass capture changed authored light or camera layers.");
          }, { sun, excluded, blocked });
          await waitForFrames(page, 2);
          return PNG.sync.read(await page.locator(selector).screenshot({
            path: resolve(output, [compiler, backend, name].join("-") + ".png"),
          }));
        }
        try {
          const litGrass = await capture("blur-lit", true);
          const unlitGrass = await capture("blur-sun-layer-excluded", false);
          const excludedLight = await capture("blur-unadmitted-light", true, true);
          const blocked = await capture("blur-lit-opaque-blocker", true, false, true);
          const litPixels = masks(litGrass, unlitGrass, 3).changed;
          const excludedPixels = masks(litGrass, excludedLight, 3).changed;
          const { width, height, data } = blocked;
          const center = 4 * (width * Math.floor(height / 2) + Math.floor(width / 2));
          const marker = data.subarray(center, center + 3);
          assert.ok(Math.min(marker[0], marker[2]) > marker[1] + 170, "the foreground marker blocks lit grass");
          let covered = 0;
          // Use the marker interior. The coverage filter can dilate its silhouette by a few pixels.
          for (let y = Math.floor(height * .46); y < height * .54; y++) {
            for (let x = Math.floor(width * .46); x < width * .54; x++) {
              const i = 4 * (width * y + x);
              if (data[i] === marker[0] && data[i + 1] === marker[1] && data[i + 2] === marker[2] &&
                  litGrass.data[i + 1] > Math.max(litGrass.data[i], litGrass.data[i + 2]) + 11) covered++;
            }
          }
          console.log(JSON.stringify({ compiler, backend, grassCaptureLights: { litPixels, excludedPixels, covered } }));
          assert.ok(litPixels > 500, "the blurred grass responds to its admitted sun layer");
          assert.ok(excludedPixels <= 12, "a light solely on the private capture layer cannot illuminate the grass");
          assert.ok(covered > 100, "the opaque marker hides genuinely lit grass");
        } finally {
          await page.evaluate(() => {
            const view = window.__scene, test = window.grassCaptureTest;
            test.sun.layers.mask = test.sunLayers;
            view.camera.layers.mask = test.viewLayers;
            test.excluded.removeFromParent();
            test.blocker.removeFromParent();
            test.blocker.material.dispose();
            test.blocker.geometry.dispose();
            delete window.grassCaptureTest;
            view.draw();
          });
        }
      }
      await page.evaluate(record => {
        const view = window.__scene;
        view.setLighting(record, view.lights.style);
        view.draw();
      }, authoredLighting);
    }
    if (brush) {
      const draw = async (accent, blocker, name) => {
        const layout = await page.evaluate(({ accent, blocker, cameraBlur }) => {
          const view = window.__scene, Three = window.__three;
          const meshes = view.foliage.meshes().filter(mesh => mesh.userData.foliage?.patch === "lawn-accent");
          for (const mesh of meshes) mesh.visible = accent && mesh.count > 0;
          let marker = view.scene.getObjectByName("test/brush-depth");
          if (!marker && blocker) {
            const distance = view.camera.position.distanceTo(view.controls.target);
            const size = distance * .06;
            marker = new Three.Mesh(new Three.PlaneGeometry(size, size * .8),
              new Three.MeshBasicMaterial({ color: 0xff00ff, toneMapped: false }));
            marker.name = "test/brush-depth";
            marker.quaternion.copy(view.camera.quaternion);
            marker.position.lerpVectors(view.camera.position, view.controls.target, .15);
            view.scene.add(marker);
          }
          if (marker) marker.visible = blocker;
          if (cameraBlur) view.editableRenderer?.post?.graph.invalidate();
          view.draw();
          return meshes.filter(mesh => mesh.visible).map(mesh => [mesh.name, mesh.count]);
        }, { accent, blocker, cameraBlur });
        await waitForFrames(page, 2);
        return { layout, png: PNG.sync.read(await page.locator(selector).screenshot({
          path: resolve(output, [compiler, backend, name].join("-") + ".png"),
        })) };
      };
      const on = await draw(true, false, "brush-on");
      const off = await draw(false, false, "brush-off");
      assert.ok(on.layout.reduce((sum, [, count]) => sum + count, 0) > 100);
      assert.deepEqual(off.layout, []);
      const blocked = await draw(true, true, "brush-depth");
      const blockedControl = await draw(false, true, "brush-depth-control");
      const restoredBrush = await draw(true, false, "brush-restored");
      assert.ok(masks(on.png, restoredBrush.png, 3).changed <= 12, "the accent draw restores the same overlap");
      const mask = new Set();
      const deltas = new Set();
      let overlap = 0, leaked = 0, hidden = 0;
      const { data: marker, width, height } = blockedControl.png;
      const center = (Math.floor(width / 2) + width * Math.floor(height / 2)) * 4;
      const [r, g, b] = marker.subarray(center, center + 3);
      assert.ok(Math.min(r, b) > g + 170, "the occluder covers the center of the frame");
      const difference = (a, b, i) => Math.max(...[0, 1, 2].map(channel => Math.abs(a.data[i + channel] - b.data[i + channel])));
      for (let i = 0; i < on.png.data.length; i += 4) {
        const delta = difference(on.png, off.png, i);
        if (delta > 3) { mask.add(i); deltas.add(delta); }
        if (marker[i] === r && marker[i + 1] === g && marker[i + 2] === b) {
          overlap++;
          hidden += delta > 3;
          leaked += difference(blocked.png, blockedControl.png, i) > 0;
        }
      }
      assert.ok(mask.size > 500 && deltas.size >= 12, "real pigment strokes vary over the opaque lawn");
      assert.ok(overlap > 1000 && hidden > 100 && leaked === 0, "an opaque foreground occludes overlapping strokes: " + JSON.stringify({ overlap, hidden, leaked }));
      const brushBuffers = await page.evaluate(() => window.grassShadowShaders?.brushBuffers);
      if (backend === "webgpu") assert.ok(brushBuffers?.length && brushBuffers.every(count => count <= 8),
        "brush fits the guaranteed WebGPU vertex-buffer budget: " + JSON.stringify(brushBuffers));
      console.log(JSON.stringify({ compiler, backend, brush: { painted: mask.size, levels: deltas.size, overlap, hidden, leaked, brushBuffers } }));
      samples.set("brush", { layout: on.layout, mask });
    }
    if (authoredCamera) {
      const camera = page.locator("#camera-grass-blur");
      assert.equal(await camera.inputValue(), "0.8");
      const original = await page.evaluate(() => {
        const view = window.__scene;
        const meshes = view.foliage.meshes();
        const bound = view.editableLook?.grassBlur;
        window.cameraGrassBaseline = {
          materials: meshes.map(mesh => view.editableLook?.materials.get(mesh) ?? mesh.material),
          meshes,
          geometries: meshes.map(mesh => mesh.geometry),
          versions: meshes.map(mesh => (view.editableLook?.materials.get(mesh) ?? mesh.material).version),
          post: view.editableRenderer?.post?.graph, target: view.grassBlurPass?.target,
          revision: document.querySelector("#viewport").dataset.revision,
          shaderBuilds: window.cameraShaderBuilds,
        };
        return { setting: view.grassBlur, patches: bound ? [...new Set([...bound.meshes].map(mesh => mesh.userData.foliage.patch))] : undefined };
      });
      assert.deepEqual(original.setting, { pixels: .8, patch: "lawn-accent", from: 0 });
      if (backend === "webgpu") assert.deepEqual(original.patches, ["lawn-accent"]);
      async function radius(value, name) {
        await camera.evaluate((input, value) => {
          input.value = String(value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
          window.__scene.draw();
        }, value);
        await waitForFrames(page, 2);
        return PNG.sync.read(await page.locator(selector).screenshot({
          path: resolve(output, [compiler, backend, name].join("-") + ".png"),
        }));
      }
      const low = samples.get("return").png;
      const high = await radius(1.7, "authored-radius");
      const reused = await page.evaluate(() => {
        const view = window.__scene, before = window.cameraGrassBaseline;
        return before.revision === document.querySelector("#viewport").dataset.revision
          && before.shaderBuilds > 0 && before.shaderBuilds === window.cameraShaderBuilds
          && before.post === view.editableRenderer?.post?.graph && before.target === view.grassBlurPass?.target
          && view.foliage.meshes().every((mesh, i) => {
            const material = view.editableLook?.materials.get(mesh) ?? mesh.material;
            return mesh === before.meshes[i] && mesh.geometry === before.geometries[i]
              && material === before.materials[i] && material.version === before.versions[i];
          });
      });
      assert.equal(reused, true, "camera-only radius edits reuse the targets, graph and compiled scene materials");
      await radius(0, "authored-off");
      assert.equal(await page.evaluate(() => !!window.__scene.grassBlurPass || !!window.__scene.editableRenderer?.post?.blur), false);
      const restored = await radius(.8, "authored-restored");
      assert.ok(masks(low, high, 3).changed > 150, "the authored radius edits alter the rendered camera filter");
      assert.ok(masks(low, restored, 3).changed <= 12, "restoring the authored radius restores the image");
      const [saved] = await Promise.all([page.waitForEvent("download"), page.locator("#save-project").click()]);
      assert.deepEqual(JSON.parse(await readFile(await saved.path(), "utf8")).style.camera, project.style.camera);
      const ruledOut = structuredClone(project);
      ruledOut.style.camera.grassBlur.minLevel = 5;
      // Restore the ordinary receivers hidden during the isolated foliage captures.
      await page.evaluate(() => {
        for (const mesh of window.__scene.models.children) mesh.visible = mesh.userData.source.visible;
      });
      const inputRevision = await view.getAttribute("data-input-revision");
      await page.locator("#open-project").setInputFiles(projectFile("camera-level-gate", ruledOut));
      await page.waitForFunction(before => {
        const status = document.querySelector("#status");
        if (status.dataset.state === "error") {
          throw Error(status.textContent + " " + document.querySelector("#diagnostics").textContent);
        }
        return status.dataset.state === "ready" && document.querySelector("#viewport").dataset.inputRevision !== before;
      }, inputRevision, { timeout: 30_000 }).catch(async error => {
        const state = await page.evaluate(() => {
          const status = document.querySelector("#status"), viewport = document.querySelector("#viewport");
          return { status: status.textContent, state: status.dataset.state, revision: viewport.dataset.inputRevision,
            backend: viewport.dataset.backend, error: viewport.dataset.backendError, camera: window.__scene.grassBlur };
        });
        throw Error("The reopened camera project did not settle: " + JSON.stringify(state), { cause: error });
      });
      const selection = await page.evaluate(() => {
        const view = window.__scene;
        view.draw();
        return { setting: view.grassBlur, active: !!view.grassBlurPass || !!view.editableRenderer?.post?.blur };
      });
      assert.deepEqual(selection, { setting: { pixels: .8, patch: "lawn-accent", from: 5 }, active: false });
      console.log(JSON.stringify({ compiler, backend, authoredCamera: { reused, changed: masks(low, high, 3).changed, selection } }));
    }
    if (bounded) {
      const field = await page.evaluate(async () => {
        const view = window.__scene;
        const active = view.editableLook?.grassBoundary;
        const legacy = view.foliage.boundary;
        const count = () => active?.made ?? view.foliage.stats.boundaryMade;
        const start = count();
        const shadowVersion = view.editableRenderer?.sunShadow.depthVersion;
        view.draw();
        view.draw();
        const during = count();
        const target = active?.distanceTarget ?? legacy.targets[0];
        const { width, height } = target;
        let rgba;
        if (active) rgba = await view.editableRenderer.renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
        else {
          rgba = new Float32Array(width * height * 4);
          view.renderer.readRenderTargetPixels(target, 0, 0, width, height, rgba);
        }
        const stride = active ? Math.ceil(width * 16 / 256) * 64 : 4 * width;
        const values = Array.from({ length: width * height }, (_, i) => {
          const x = i % width, y = Math.floor(i / width);
          return rgba[x * 4 + (active ? height - 1 - y : y) * stride];
        });
        return { width, height, values, start, during, shadowVersion };
      });
      assert.equal(field.width, 256);
      assert.ok(field.start > 0 && field.values.every(value => Number.isFinite(value) && value >= 0));
      if (backend === "webgpu") assert.equal(field.during, field.start, "idle draws reuse the shade-boundary field");
      const seeds = field.values.filter(value => value === 0).length;
      assert.ok(seeds > 30 && field.values.some(value => value > .3 && value < 1e4), "the real sun produces a local boundary");
      samples.set("boundary", field);
      console.log(JSON.stringify({ compiler, backend, boundary: { width: field.width, height: field.height, seeds, draws: field.during } }));
    }
    if (shadows && !brush) {
      const shadowStats = await page.evaluate(() => {
        const view = window.__scene;
        const lightShadow = view.lights.sun.shadow;
        const owner = view.editableRenderer?.sunShadow;
        const target = owner ? owner.depthTarget : lightShadow.map;
        const sharedMap = owner && lightShadow.shadowNode === owner;
        const detachedMap = owner && lightShadow.map !== target;
        const existing = structuredClone(view.lights.lighting);
        const unshadowed = structuredClone(existing);
        unshadowed.lights.find(light => light.role === "sun").castsShadow = false;
        view.setLighting(unshadowed, view.lights.style);
        view.draw();
        window.verifiedGrassTestLighting = existing;
        return { map: target?.depthTexture?.uuid, dimensions: [target?.width, target?.height], enabled: view.shadows,
          shaders: window.grassShadowShaders, sharedMap, detachedMap, groundFields: !!view.editableLook?.fields };
      });
      assert.ok(shadowStats.map && shadowStats.dimensions[0] >= 256);
      assert.equal(shadowStats.enabled, false);
      if (backend === "webgpu") {
        assert.equal(shadowStats.sharedMap, true);
        assert.equal(shadowStats.detachedMap, true, "The WebGL light holds its own map between editable frames.");
        if (lit) {
          assert.ok(shadowStats.shaders.deformedLitNormals > 0 && shadowStats.shaders.litShadowFilters > 0, JSON.stringify(shadowStats.shaders));
          assert.equal(shadowStats.shaders.vertices, 0, "the Rustwater lit base color needs no root shadow sample");
          assert.equal(shadowStats.groundFields, false, "the lit albedo omits painted-only ground fields");
        } else {
          assert.ok(shadowStats.shaders.vertices > 0, JSON.stringify(shadowStats.shaders));
          assert.equal(shadowStats.shaders.duplicateSurfaceFilters, 0);
        }
      }
      await waitForFrames(page, 3);
      const off = PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, compiler + "-" + backend + "-shadow-off.png") }));
      samples.set("shadow-off", { png: off });
      const previous = samples.get("return").png;
      let rootPixels = 0, max = 0;
      for (let i = 0; i < off.data.length; i += 4) {
        const delta = Math.abs(off.data[i + 1] - previous.data[i + 1]);
        rootPixels += delta > 3;
        max = Math.max(max, delta);
      }
      console.log(JSON.stringify({ compiler, backend, shadowStats, rootPixels, max }));
      assert.ok(rootPixels > 100 && max > 8, "the grass responds to the physical cast");
      await page.evaluate(() => {
        const view = window.__scene;
        view.setLighting(window.verifiedGrassTestLighting, view.lights.style);
        view.draw();
      });
      await waitForFrames(page, 3);
      const restored = PNG.sync.read(await page.locator(selector).screenshot());
      const settled = masks(previous, restored, lit ? 3 : 0);
      if (!bounded && !lit) assert.ok(settled.changed <= 8, "lighting changes restore the original root visibility");
      else assert.ok(settled.overlap > .95, "lighting changes restore foliage coverage: " + JSON.stringify(settled));
      const moveCost = await page.evaluate(() => {
        const view = window.__scene, lighting = structuredClone(window.verifiedGrassTestLighting);
        const sun = lighting.lights.find(light => light.role === "sun");
        sun.direction = [-sun.direction[0], sun.direction[1], sun.direction[2]];
        const active = view.editableLook?.grassBoundary;
        const shadowOwner = view.editableRenderer?.sunShadow;
        const before = shadowOwner?.depthVersion;
        const fieldPass = active?.draw;
        const fieldBefore = active?.made ?? view.foliage.stats.boundaryMade;
        let fieldCpuMs = 0;
        if (active) active.draw = function (...args) {
          const started = performance.now();
          const added = fieldPass.call(this, ...args);
          if (added) fieldCpuMs += performance.now() - started;
          return added;
        };
        const start = performance.now();
        try {
          view.setLighting(lighting, view.lights.style);
          view.draw();
        } finally {
          if (active) active.draw = fieldPass;
        }
        const cpuMs = performance.now() - start;
        return { fieldCpuMs, cpuMs, depthBuilds: shadowOwner && shadowOwner.depthVersion - before,
          fields: (active?.made ?? view.foliage.stats.boundaryMade) - fieldBefore };
      });
      await waitForFrames(page, 3);
      const relit = PNG.sync.read(await page.locator(selector).screenshot());
      assert.ok(masks(restored, relit).changed > 100, "changing the authored sun changes the grass lighting");
      if (lit) {
        assert.ok(await page.evaluate(() => window.__scene.setShadingParameters("painted-grass", { blade: [.52, .13, .25] })));
        await page.evaluate(() => window.__scene.draw());
        await waitForFrames(page, 3);
        const tinted = PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, compiler + "-" + backend + "-lit-albedo.png") }));
        const albedoPixels = masks(relit, tinted, 3).changed;
        assert.ok(albedoPixels > 500, "the authored MaterialSpec albedo reaches the lit blades");
        console.log(JSON.stringify({ compiler, backend, albedoPixels }));
      }
      if (bounded) {
        const cost = backend === "webgpu" ? moveCost : { ...moveCost, ...await page.evaluate(() => ({
          gpuMs: window.__scene.foliage.boundary.describe().gpuMs,
          fieldCpuMs: window.__scene.foliage.stats.boundaryMs,
        })) };
        console.log(JSON.stringify({ compiler, backend, movedSunCost: cost }));
      }
      if (bounded && backend === "webgpu") {
        const field = samples.get("boundary");
        const final = await page.evaluate(() => ({
          draws: window.__scene.editableLook.grassBoundary.made,
          shadowVersion: window.__scene.editableRenderer.sunShadow.depthVersion,
        }));
        assert.equal(final.draws - field.during, 3, "off, restored, and moved sun each settle one boundary");
        assert.ok(final.shadowVersion > field.shadowVersion, "the moved view settles the shared caster");
        assert.equal(moveCost.depthBuilds, 1, "one stock shadow update supplies the settled field");
        assert.equal(moveCost.fields, 1);
      }
    }
    if (rootMaterial && !brush && !lit) {
      const profile = await page.evaluate(async () => {
        const view = window.__scene;
        const fields = view.editableLook?.fields;
        const renderer = view.editableRenderer?.renderer;
        const snapshots = async () => {
          const records = {};
          for (const name of ["ground.color", "ground.normal"]) {
            const pass = fields?.passes.find(pass => pass.name === name);
            const gl = !pass && view.groundFields.read(name);
            const { width, height } = pass?.target ?? gl;
            const points = [[.21, .17], [.72, .21], [.55, .64], [.29, .77], [.79, .83]];
            const probes = [];
            for (const [u, v] of points) {
              const x = Math.floor(u * width), y = Math.floor(v * height);
              const values = renderer && pass
                ? await renderer.readRenderTargetPixelsAsync(pass.target, x, height - 1 - y, 1, 1)
                : gl.values.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
              probes.push([...values]);
            }
            records[name] = { width, height, probes };
          }
          return records;
        };
        const before = await snapshots();
        const passes = [];
        const render = renderer?.render;
        if (renderer) renderer.render = function (scene, camera) {
          if (scene === fields.scene) passes.push(this.getRenderTarget().texture.uuid);
          return render.call(this, scene, camera);
        };
        try {
          view.draw();
          view.draw();
          const idle = passes.length;
          const paint = [0.49, 0.63, 0.11];
          const parameters = {
            band0: paint, band1: paint, band2: paint, band3: paint, band4: paint,
            meadowAmount: 0, hueAmount: 0, grain: 0,
          };
          const accepted = view.setShadingParameters("painted-lawn", parameters);
          if (!fields) {
            const named = JSON.parse(document.querySelector("#viewport").dataset.sceneFields).ground;
            const ground = view.models.children.find(mesh => mesh.name === named);
            ground.visible = true;
            view.refreshSceneFields();
            ground.visible = false;
          }
          view.draw();
          view.draw();
          const after = await snapshots();
          if (fields) {
            view.setShadingParameters("painted-lawn", { ...parameters, threshold: -0.2 });
            view.draw();
          }
          return { before, after, idle, passes, accepted, fallbackFields: !!fields && !!view.groundFields };
        } finally {
          if (renderer) renderer.render = render;
        }
      });
      assert.equal(profile.accepted, true);
      for (const map of Object.values(profile.before)) {
        assert.equal(Math.max(map.width, map.height), 256);
        assert.ok(map.probes.every(probe => probe.length === 4 && probe.every(Number.isFinite) && (probe[3] === 0 || probe[3] === 1)), JSON.stringify(map));
        assert.ok(map.probes.filter(probe => probe[3] === 1).length >= 3, JSON.stringify(map));
      }
      assert.deepEqual(profile.before["ground.normal"], profile.after["ground.normal"]);
      assert.ok(profile.after["ground.color"].probes.flat().some(value => value > .6 && value < .7));
      if (backend === "webgpu") {
        assert.equal(profile.fallbackFields, false, "the WebGPU scene does not prepare a second set of ground targets");
        assert.equal(profile.idle, 0, "unchanged scenes keep the resident ground targets");
        assert.equal(profile.passes.length, 1, "a pigment edit redraws only the device-local color field");
      }
      samples.set("ground", profile);
      await waitForFrames(page, 3);
      const recolored = PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, compiler + "-" + backend + "-recolor.png") }));
      const edit = masks(samples.get("return").png, recolored);
      console.log(JSON.stringify({ compiler, backend, ground: profile, edit }));
      assert.ok(edit.changed > 500, "a real MaterialSpec ground pigment edit reaches the blades");
    }
    if (backend === "webgpu") {
      if (lit) {
        const diagnostic = await page.evaluate(async () => {
          try { await window.__scene.setFoliageProfile("painted"); }
          catch (error) { return error.message; }
        });
        assert.match(diagnostic, /Reopen the project to change the editable WebGPU grass profile on lawn/);
      }
      const previous = await view.getAttribute("data-revision");
      const unsupported = structuredClone(project);
      if (bounded) delete unsupported.batches[0].foliage.material;
      else unsupported.batches[0].foliage.material = "missing-root-material";
      await page.locator("#open-project").setInputFiles(projectFile("grass-boundary", unsupported));
      await page.locator('#status[data-state="error"]').waitFor({ timeout: 25_000 });
      assert.match(await page.locator("#diagnostics, #status").allTextContents().then(text => text.join(" ")),
        bounded ? /Incompatible shade-boundary materials .* on grass lawn\//
          : /No WGSL (?:lit|painted) root material missing-root-material on lawn\/clump-0\/lod0/);
      assert.equal(await view.getAttribute("data-revision"), previous);
      assert.equal(await view.getAttribute("data-backend"), "webgpu");
    }
    assert.deepEqual(errors, []);
    results.set(backend, samples);
    await page.close();
  }

  if (!webglOnly) for (const pose of ["near", "wind", "far"]) {
    const first = results.get("webgl").get(pose), second = results.get("webgpu").get(pose);
    assert.deepEqual(first.data.foliage, second.data.foliage);
    assert.deepEqual(first.data.meshes.map(({ geometry, ...mesh }) => mesh), second.data.meshes.map(({ geometry, ...mesh }) => mesh));
    const parity = masks(first.png, second.png);
    console.log(JSON.stringify({ compiler, pose, parity }));
    // The stock studio environment differs by renderer. Check the directional
    // and hemisphere contributions separately for the lit blade.
    assert.ok(Math.min(parity.a, parity.b) > 200 && parity.overlap > .8 && parity.interior < (lit ? 16 : 10), JSON.stringify(parity));
  }
  if (lit && !webglOnly) {
    const [gl, gpu] = ["webgl", "webgpu"].map(backend => results.get(backend).get("lit-without-environment").png);
    const parity = masks(gl, gpu);
    console.log(JSON.stringify({ compiler, litWithoutEnvironment: parity }));
    assert.ok(Math.min(parity.a, parity.b) > 200 && parity.overlap > .9 && parity.interior < 6, JSON.stringify(parity));
  }
  if (brush && !webglOnly) {
    const [gl, gpu] = ["webgl", "webgpu"].map(name => results.get(name).get("brush"));
    assert.deepEqual(gl.layout, gpu.layout);
    let shared = 0;
    for (const i of gl.mask) shared += gpu.mask.has(i);
    const overlap = shared / (gl.mask.size + gpu.mask.size - shared);
    console.log(JSON.stringify({ compiler, brushMaskOverlap: overlap }));
    assert.ok(overlap > .8, "painted strokes cover the same pixel regions");
  }
  if (bounded && !webglOnly) {
    const [gl, gpu] = ["webgl", "webgpu"].map(name => results.get(name).get("boundary"));
    assert.equal(gl.height, gpu.height);
    let bothSeeds = 0, eitherSeed = 0, close = 0, compared = 0, error = 0;
    for (const [i, a] of gl.values.entries()) {
      const b = gpu.values[i];
      if (a === 0 || b === 0) { eitherSeed++; if (a === b) bothSeeds++; }
      if (Math.min(a, b) < .4) {
        error += Math.abs(a - b);
        close += Math.abs(a - b) < .04;
        compared++;
      }
    }
    const stats = { bothSeeds, eitherSeed, compared, close, error: error / compared };
    console.log(JSON.stringify({ compiler, shadeBoundary: stats }));
    assert.ok(bothSeeds / eitherSeed > .9 && close / compared > .95 && stats.error < .02, JSON.stringify(stats));
  }
  if (rootMaterial && !brush && !lit && !webglOnly) {
    const [gl, gpu] = ["webgl", "webgpu"].map(backend => results.get(backend).get("ground"));
    for (const name of ["ground.color", "ground.normal"]) {
      assert.equal(gl.before[name].width, gpu.before[name].width);
      assert.equal(gl.before[name].height, gpu.before[name].height);
      const a = gl.before[name].probes.flat(), b = gpu.before[name].probes.flat();
      const maxError = Math.max(...a.map((value, i) => Math.abs(value - b[i])));
      console.log(JSON.stringify({ compiler, name, groundProbeMaxError: maxError }));
      assert.ok(maxError < .002, name + " keeps authored field values");
    }
  }
  if (shadows && !brush && !webglOnly) {
    const [gl, gpu] = ["webgl", "webgpu"].map(name => results.get(name));
    const pairs = [gl, gpu].map(poses => [poses.get("return").png, poses.get("shadow-off").png]);
    let shared = 0, total = 0;
    for (let i = 1; i < pairs[0][0].data.length; i += 4) {
      const [a, b] = pairs.map(([on, off]) => Math.abs(off.data[i] - on.data[i]) > 3);
      shared += a && b;
      total += a || b;
    }
    console.log(JSON.stringify({ compiler, sharedRootShadowPixels: shared, unionRootShadowPixels: total }));
    assert.ok(shared > 100 && shared / total > (lit ? .85 : .7), "the same grass receives the cast shadow");
  }
} finally {
  await browser?.close();
  if (studio && studio.exitCode == null) { studio.kill(); await once(studio, "exit"); }
  if (server) await new Promise((done, fail) => server.httpServer.close(error => error ? fail(error) : done()));
}
