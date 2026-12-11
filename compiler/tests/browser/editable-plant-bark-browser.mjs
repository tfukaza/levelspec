import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { PNG } from "pngjs";
import { preview } from "vite";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { studioExecutable } from "../../tools/native-executable.mjs";
import { buildProject, loadLawn, loadTrees } from "../studio/test-scene/build.mjs";

const native = process.argv.includes("--native");
const packedLeaves = process.argv.includes("--packed-leaves");
const leafAtlas = packedLeaves || process.argv.includes("--leaf-atlas");
const hulls = process.argv.includes("--hulls");
const leaves = hulls || leafAtlas || process.argv.includes("--leaves");
const root = resolve(process.env.STUDIO_UI_ROOT ?? (native ? "generated/native-viewer" : "generated/rust-editor"));
const group = hulls ? "editable-plant-hull" : packedLeaves ? "editable-packed-leaves" : leafAtlas ? "editable-leaf-atlas"
  : leaves ? "editable-plant-leaf" : "editable-plant-bark";
const output = resolve(process.env.OUT ?? "generated/verification/" + group);
const compiler = native ? "native" : "wasm";
const trees = loadTrees();
const rows = trees.batches.filter(batch => hulls || ["bark", "shadow"].includes(batch.foliage.family) || leaves && batch.foliage.family === "leaves");
const unsupported = trees.batches.find(batch => batch.foliage.family === "leaves");
const shrub = trees.plants.find(tree => tree.id === "shrub"), tree = trees.plants.find(tree => tree.id === "broadleaf");
assert.equal(rows.length, hulls ? 18 : leaves ? 12 : 8);
if (leaves) {
  const cards = rows.filter(batch => batch.foliage.family === "leaves");
  assert.ok(cards.every(batch => batch.foliage.material === "painted-canopy" && !batch.vectors.openness));
  assert.deepEqual(cards.map(batch => batch.instances.length).sort((a, b) => a-b), [283, 608, 791, 1698]);
}
assert.ok(rows.filter(({ foliage }) => foliage.family === "bark").every(({ foliage }) => foliage.material === "painted-bark" && foliage.wind.angle > 0));
assert.ok(unsupported && shrub && tree);

// Use the normal project path for the test scene, the actual tree batches and their assigned bark recipe.
const { project } = buildProject(64, undefined, { batches: false, grass: { ...loadLawn(), batches: [] }, trees: { ...trees, batches: rows } });
const canopyMaterial = project.materials.find(({ id }) => id === "painted-canopy");
project.materials = project.materials.filter(({ id }) => id === "painted-bark" || leaves && id === "painted-canopy");
assert.ok(canopyMaterial);
const file = (name, data) => ({ name: name + ".studio.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)) });
const views = {
  near: { position: [tree.base[0] + 3, tree.base[1] - 3.3, 1.9], target: [tree.base[0] - .2, tree.base[1] + .3, 2] },
  far: { position: [tree.base[0] + 19, tree.base[1] - 19, 8], target: [(tree.base[0] + shrub.base[0]) / 2, (tree.base[1] + shrub.base[1]) / 2, 1.2] },
};

function compare(first, second, againstFirst, againstSecond) {
  assert.equal(first.width, second.width);
  assert.equal(first.height, second.height);
  let changed = 0, max = 0, maskFirst = 0, maskSecond = 0, overlap = 0, interiorError = 0, changedInMask = 0;
  const distance = (a, b, i) => Math.max(...[0, 1, 2].map(c => Math.abs(a.data[i + c] - b.data[i + c])));
  for (let i = 0; i < first.data.length; i += 4) {
    const delta = distance(first, second, i);
    changed += delta > 3;
    max = Math.max(max, delta);
    if (!againstFirst) continue;
    const a = distance(first, againstFirst, i) > 8, b = distance(second, againstSecond, i) > 8;
    maskFirst += a; maskSecond += b; overlap += a && b; changedInMask += a && delta > 3;
    if (a && b) interiorError += [0, 1, 2].reduce((sum, c) => sum + Math.abs(first.data[i + c] - second.data[i + c]), 0);
  }
  return { changed, max, maskFirst, maskSecond, changedInMask, overlap: overlap / Math.max(1, maskFirst + maskSecond - overlap),
    interiorMean: interiorError / Math.max(1, 3 * overlap) };
}

let browser, studio, server;
await mkdir(output, { recursive: true });
try {
  let host = process.env.STUDIO_URL;
  if (!host && native) {
    studio = spawn(studioExecutable(), ["serve", "--ui", root, "--port", "0"], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    host = await Promise.race([
      (async () => {
        for await (const line of createInterface({ input: studio.stderr })) {
          const match = line.match(/listening at (http:\/\/[^/\s]+)/);
          if (match) return match[1];
        }
      })(),
      once(studio, "exit").then(([code]) => { throw Error("Native Studio exited " + code); }),
    ]);
  }
  if (!host) {
    server = await preview({ configFile: false, build: { outDir: root }, preview: { host: "127.0.0.1", port: 0 } });
    host = "http://127.0.0.1:" + server.httpServer.address().port;
  }

  browser = await launchBrowser();
  const images = new Map();
  for (const backend of leafAtlas && !packedLeaves || process.argv.includes("--webgl-only") ? ["webgl"] : ["webgl", "webgpu"]) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
    const atlasUrl = /\/leaf-card-atlas[^/]*\.bin(?:\?|$)/;
    let resumeAtlas;
    let atlasRequests = 0;
    if (leafAtlas) {
      const hold = new Promise(resolve => { resumeAtlas = resolve; });
      await page.route(atlasUrl, async route => {
        atlasRequests++;
        await hold;
        await route.continue();
      });
    }
    if (leaves && backend === "webgpu") await page.addInitScript(() => {
      const shader = new WeakSet(), dabs = new WeakSet();
      window.plantLeafPipelines = [];
      window.packedLeafPipelines = [];
      if (!globalThis.GPUDevice) return;
      const original = GPUDevice.prototype.createShaderModule;
      GPUDevice.prototype.createShaderModule = function (descriptor) {
        const module = original.call(this, descriptor);
        if (descriptor.code.includes("fn msPlantLeafSilhouette")) shader.add(module);
        if (descriptor.code.includes("fn msPlantCardAtlasUv")) dabs.add(module);
        return module;
      };
      for (const method of ["createRenderPipeline", "createRenderPipelineAsync"]) {
        const original = GPUDevice.prototype[method];
        GPUDevice.prototype[method] = function (descriptor) {
          if (shader.has(descriptor.fragment?.module)) window.plantLeafPipelines.push(descriptor.vertex.buffers.length);
          if (dabs.has(descriptor.fragment?.module)) window.packedLeafPipelines.push(descriptor.vertex.buffers.length);
          return original.call(this, descriptor);
        };
      }
    });
    const query = new URLSearchParams({ renderer: backend, gpuprobe: "", ao: "off" });
    if (native) query.set("backend", "native");
    await page.goto(host + "/geometry.html?" + query);
    await page.waitForFunction(() => document.querySelector("#status").dataset.state === "ready");
    const viewport = page.locator("#viewport");
    const openProject = async (name, source) => {
      const revision = await viewport.getAttribute("data-revision");
      await page.locator("#open-project").setInputFiles(file(name, source));
      await page.waitForFunction(({ revision, count }) => {
        const state = document.querySelector("#status");
        if (state.dataset.state === "error") throw Error(state.textContent + " " + document.querySelector("#diagnostics").textContent);
        return state.dataset.state === "ready" && document.querySelector("#viewport").dataset.revision !== revision &&
          window.__scene.foliage.meshes().length === count;
      }, { revision, count: source.batches.length }, { timeout: 45_000 });
    };
    await openProject("rustwater-plant-bark", project);
    if (backend === "webgpu") assert.equal(await viewport.getAttribute("data-backend"), "webgpu");
    const canvas = page.locator(backend === "webgpu" ? "#viewport canvas[data-renderer=webgpu]" : "#viewport canvas");
    const samples = new Map();
    const capture = async name => {
      await waitForFrames(page, 2);
      await page.evaluate(() => {
        const scene = window.__scene;
        scene.editableRenderer?.post?.graph.invalidate();
        scene.draw();
      });
      const image = PNG.sync.read(await canvas.screenshot({ path: resolve(output, compiler + "-" + backend + "-" + name + ".png") }));
      samples.set(name, image);
      return image;
    };
    const select = view => page.evaluate(view => {
      const scene = window.__scene;
      scene.setContinuous(false);
      scene.camera.position.fromArray(view.position);
      scene.controls.target.fromArray(view.target);
      scene.controls.update();
      scene.draw();
      return scene.foliage.meshes().filter(mesh => mesh.visible).map(mesh => [mesh.name, mesh.count, mesh.geometry.index.count / 3]);
    }, view);
    await page.evaluate(() => {
      const scene = window.__scene;
      const lighting = structuredClone(scene.lights.lighting);
      const sun = lighting.lights.find(light => light.role === "sun");
      sun.direction = [.4, -.4, Math.sqrt(.68)];
      scene.setLighting(lighting, scene.lights.style);
      scene.draw(); scene.draw();
    });
    if (leafAtlas) {
      const planes = () => page.evaluate(() => window.__scene.foliage.meshes()
        .filter(mesh => mesh.userData.foliage.family === "leaves")
        .map(mesh => ["msFoliageCards", "msFoliageCardNormals"].map(key => {
          const { width, height, data } = mesh.userData.foliageLevel[key].value.image;
          return [width, height, data.byteLength];
        })));
      const dormant = [[1, 1, 4], [1, 1, 4]];
      assert.equal(atlasRequests, 0, "plain foliage does not request a leaf atlas");
      assert.deepEqual(await planes(), [dormant, dormant, dormant, dormant]);
      await select(views.near);
      const plain = await capture("without-atlas");
      const source = rows.find(row => row.id === "broadleaf/leaves/lod0");
      assert.ok(source);
      const packed = { ...source, vectors: { ...source.vectors,
        openness: source.instances.flatMap((_, i) => {
          const openness = packedLeaves && i % 13 === 3 ? 86.27 : 255.999;
          return [i % 4 ? openness : -openness, packedLeaves && i % 17 === 1 ? -openness : openness, openness];
        }) } };
      const dabProject = { ...project, batches: rows.map(row => row === source ? packed : row) };
      const request = page.waitForRequest(atlasUrl, { timeout: 15_000 });
      await page.locator("#open-project").setInputFiles(file("rustwater-delayed-dabs", dabProject));
      await request;
      // A newer ordinary revision can settle while the prior one’s atlas is still blocked.
      await openProject("rustwater-plain-again", { ...project, seed: project.seed + 1 });
      assert.equal(atlasRequests, 1);
      assert.deepEqual(await planes(), [dormant, dormant, dormant, dormant]);
      resumeAtlas();
      await openProject("rustwater-with-dabs", dabProject);
      assert.equal(atlasRequests, 1, "the same atlas fetch serves both requesting revisions");
      const bound = await planes();
      const full = [[1024, 2048, 8 * 1024 * 1024], [1024, 2048, 8 * 1024 * 1024]];
      assert.equal(bound.filter(plane => JSON.stringify(plane) === JSON.stringify(full)).length, 1);
      assert.equal(bound.filter(plane => JSON.stringify(plane) === JSON.stringify(dormant)).length, 3);
      await select(views.near);
      const withAtlas = await capture("with-atlas");
      const drawn = compare(plain, withAtlas);
      assert.ok(drawn.changed > 500, JSON.stringify(drawn));
      if (packedLeaves) images.set(backend, { plain, withAtlas });
      const pipelines = await page.evaluate(() => window.packedLeafPipelines);
      if (backend === "webgpu") assert.ok(pipelines.length && pipelines.every(count => count <= 8),
        "Packed leaves must fit eight GPU vertex buffers: " + JSON.stringify(pipelines));
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ compiler, backend, atlasRequests, planes: bound, packedPixels: drawn.changed, pipelines }));
      await page.close();
      continue;
    }
    const near = await select(views.near);
    assert.ok(near.some(([name]) => /bark\/lod0/.test(name)), JSON.stringify(near));
    assert.equal(near.filter(([name]) => name.endsWith("/shadow")).length, 2);
    if (leaves) assert.deepEqual(near.filter(([name]) => name.includes("/leaves/")).map(([, count]) => count), [1698, 608]);
    if (hulls) assert.equal(near.filter(([name]) => name.includes("/hull/lod0")).length, 2);
    const active = await page.evaluate(() => {
      const scene = window.__scene;
      const host = scene.editableRenderer;
      const target = host ? host.sunShadow.depthTarget : scene.lights.sun.shadow.map;
      return {
        map: target?.depthTexture?.uuid,
        layer: scene.lights.sun.shadow.camera.layers.mask & (1 << 7),
        vendor: scene.editableRenderer?.renderer.backend.device.adapterInfo.vendor,
        drawFamilies: [...(scene.editableLook?.foliage.keys() ?? [])].map(mesh => mesh.userData.foliage.family),
        depthVersion: scene.editableRenderer?.sunShadow.depthVersion,
        leafPipelines: window.plantLeafPipelines,
        canopyMaterial: scene.editableLook?.bindings.has("painted-canopy"),
      };
    });
    assert.ok(active.map && active.layer);
    if (backend === "webgpu") {
      assert.deepEqual(active.drawFamilies.sort(), rows.map(batch => batch.foliage.family).sort());
      if (leaves) {
        assert.equal(active.canopyMaterial, true, "the authored canopy recipe is linked");
        assert.ok(active.leafPipelines.length && active.leafPipelines.every(buffers => buffers <= 8),
          "leaf cards fit WebGPU’s guaranteed vertex buffer limit: " + JSON.stringify(active.leafPipelines));
      }
    }
    await capture("near");

    const proxyCast = enabled => page.evaluate(enabled => {
      const scene = window.__scene;
      for (const mesh of scene.foliage.meshes()) if (mesh.userData.foliage.family === "shadow") mesh.castShadow = enabled;
      scene.renderer.shadowMap.needsUpdate = scene.lights.sun.shadow.needsUpdate = true;
      scene.editableRenderer?.invalidateShadows();
      scene.draw(); scene.draw();
    }, enabled);
    // Stock WebGL also filters casters by the view camera layers. The proxy has no display writes.
    await page.evaluate(() => window.__scene.camera.layers.enable(7));
    await proxyCast(true);
    const withProxy = await capture("proxy");
    await proxyCast(false);
    const noProxy = await capture("no-proxy");
    assert.equal(await viewport.getAttribute("data-backend-error"), null, String(errors));
    assert.deepEqual(errors, []);
    await proxyCast(true);
    const hideReceiver = hidden => page.evaluate(({ hidden, family }) => {
      const scene = window.__scene;
      for (const mesh of scene.foliage.meshes()) {
        if (mesh.userData.foliage.family !== family) continue;
        const material = scene.editableLook?.materials.get(mesh) ?? mesh.material;
        material.colorWrite = material.depthWrite = !hidden;
      }
      scene.draw();
    }, { hidden, family: hulls ? "hull" : leaves ? "leaves" : "bark" });
    await hideReceiver(true);
    const bare = await capture("bare");
    const response = compare(withProxy, noProxy, bare, bare);
    assert.ok((hulls ? response.changed : response.changedInMask) > 5 && response.max > 8, JSON.stringify(response));
    await hideReceiver(false);
    await page.evaluate(() => window.__scene.camera.layers.disable(7));
    await proxyCast(true);
    const hullUniform = async (field, value) => page.evaluate(({ field, value }) => {
      const scene = window.__scene;
      const previous = [];
      for (const mesh of scene.foliage.meshes()) {
        if (mesh.userData.foliage.family !== "hull") continue;
        const level = mesh.userData.foliageLevel;
        const next = Array.isArray(value) ? value[previous.length] : value;
        if (field === "backing") {
          const backing = level.msFoliageBackingShade ?? mesh.material.userData.foliageUniforms.msFoliageBackingShade;
          previous.push(backing.value);
          backing.value = next;
        } else {
          previous.push(level.msFoliageFringe.value.z);
          level.msFoliageFringe.value.z = next;
        }
      }
      return previous;
    }, { field, value });

    const still = await capture("still");
    let backing, fringe;
    if (hulls) {
      const previous = await hullUniform("backing", 0);
      assert.deepEqual([...previous].sort((a,b) => a-b), [0, 0, 2, 2, 2, 2]);
      backing = compare(still, await capture("unbacked"));
      assert.ok(backing.changed > 5, JSON.stringify(backing));
      await hullUniform("backing", previous);
    }
    const windTime = await page.evaluate(() => {
      const scene = window.__scene;
      scene.clock.last = 0;
      // Advance the real viewer clock by one second for a stable wind comparison.
      for (let i = 1; i <= 10; i++) {
        scene.editableRenderer?.post?.graph.invalidate();
        scene.animatedFrame(i * 100);
      }
      return scene.time;
    });
    assert.ok(windTime >= .99);
    const windy = compare(still, await capture("wind"));
    assert.ok(windy.changed > 5, JSON.stringify(windy));
    const far = await select(views.far);
    assert.ok(far.some(([name]) => /bark\/lod2/.test(name)), JSON.stringify(far));
    if (leaves) assert.ok(far.every(([name]) => !name.includes("/leaves/")), "far TreeSpec LOD omits the leaf cards");
    const distant = await capture("far");
    if (hulls) {
      assert.equal(far.filter(([name]) => name.includes("/hull/lod2")).length, 2);
      const previous = await hullUniform("fringe", 0);
      fringe = compare(distant, await capture("without-fringe-mask"));
      assert.ok(fringe.changed > 5, JSON.stringify(fringe));
      await hullUniform("fringe", previous);
      await hideReceiver(true);
      await capture("far-bare");
      await hideReceiver(false);
    }
    assert.deepEqual(await select(views.near), near);
    await capture("return");
    images.set(backend, samples);

    if (backend === "webgpu") {
      const profile = await page.evaluate(async () => {
        try { await window.__scene.setFoliageProfile("lit"); }
        catch (error) { return error.message; }
        return "accepted";
      });
      assert.match(profile, /Reopen the project to change the editable WebGPU (?:bark|leaves) profile on /);
      const revision = await viewport.getAttribute("data-revision");
      const previousState = await select(views.near);
      const lit = { ...unsupported, foliage: { ...unsupported.foliage, profile: "lit" } };
      const incompatible = leaves ? rows.map(row => row === unsupported ? lit : row) : [...rows, lit];
      await page.locator("#open-project").setInputFiles(file("rustwater-incompatible-foliage", { ...project,
        batches: incompatible, materials: leaves ? project.materials : [...project.materials, canopyMaterial] }));
      await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error", undefined, { timeout: 40_000 });
      const diagnostic = await page.locator("#status").textContent() + " " + await page.locator("#diagnostics").textContent();
      assert.match(diagnostic, /Editable WebGPU cannot draw foliage leaves on shrub\/leaves\/lod0/);
      assert.equal(await viewport.getAttribute("data-revision"), revision);
      assert.deepEqual(await select(views.near), previousState, "an unsupported batch preserves the accepted source revision");
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ compiler, backend, near, far, active, response, windy, backing, fringe }));
    await page.close();
  }

  const gl = images.get("webgl"), gpu = images.get("webgpu");
  if (gpu && packedLeaves) {
    const coverage = compare(gl.withAtlas, gpu.withAtlas, gl.plain, gpu.plain);
    assert.ok(coverage.maskFirst > 500 && coverage.maskSecond > 500 && coverage.overlap > .55, JSON.stringify(coverage));
    console.log(JSON.stringify({ compiler, packedCoverage: coverage }));
  } else if (gpu) {
    const near = compare(gl.get("proxy"), gpu.get("proxy"), gl.get("bare"), gpu.get("bare"));
    const far = hulls ? compare(gl.get("far"), gpu.get("far"), gl.get("far-bare"), gpu.get("far-bare")) : undefined;
    if (far) {
      assert.ok(far.maskFirst > 100 && far.maskSecond > 100 && far.overlap > .75 && far.interiorMean < 10, JSON.stringify(far));
    } else assert.ok(near.maskFirst > 100 && near.maskSecond > 100 && near.overlap > (leaves ? .96 : .8) && near.interiorMean < (leaves ? 3 : 15), JSON.stringify(near));
    console.log(JSON.stringify({ compiler, near, far }));
  }
} finally {
  await browser?.close();
  await server?.close();
  if (studio && studio.exitCode === null && studio.signalCode === null) {
    const closed = once(studio, "close").catch(() => {});
    studio.kill();
    await closed;
  }
}
