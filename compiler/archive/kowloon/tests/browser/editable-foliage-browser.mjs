import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { PNG } from "pngjs";
import { preview } from "vite";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { studioExecutable } from "../../tools/native-executable.mjs";

const native = process.argv.includes("--native") || !process.argv.includes("--wasm") && process.env.STUDIO_BACKEND === "native";
const root = resolve(process.env.STUDIO_UI_ROOT ?? (native ? "generated/native-viewer" : "generated/rust-editor"));
const output = resolve(process.env.OUT ?? "generated/verification/editable-foliage");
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
const names = native ? "native" : "wasm";
const webglOnly = process.argv.includes("--webgl-only");
const shellsOnly = process.argv.includes("--shells-only");
const impostorsOnly = process.argv.includes("--impostors-only");
const legacyMassOnly = process.argv.includes("--legacy-mass-only");
// Replays the shipped Stoa street tree with the rotation/scale used in the native canopy proof.
const source = [
  '<architecture version="1" id="stoa-leaf-check" units="meters" validation="premap">',
  '  <material id="stone" color="#828d88" roughness="0.9"/>',
  '  <box id="ground" position="-12 -14 -0.2" width="24" depth="36" height="0.2" material="stone"/>',
  '  <city><tree id="sample" position="0 0 0" heading="71" scale="0.73"/></city>',
  '</architecture>',
].join("\n");
const median = [
  '<architecture version="1" id="stoa-spray-median" units="meters" validation="premap">',
  '  <city><avenue id="median" position="-6 4.1 0.105" length="12" width="8.2"/></city>',
  '</architecture>',
].join("\n");
const portableLiveFixture = [
  '<architecture version="1" id="portable-live-check" units="meters" validation="premap" theme="industrial-photographic">',
  '  <visual-item id="window" src="@standard/window/courtyard-window.item.json" position="0 0 0"/>',
  '</architecture>',
].join("\n");
const editableFixture = [
  '<architecture version="1" id="editable-check" units="meters" validation="premap">',
  '  <box id="panel" position="0 0 0" width="3" depth="2" height="1"/>',
  '</architecture>',
].join("\n");

async function openFoliageEditor(page, url) {
  await page.goto(url);
  // The editor installs its input listener and opens the starter before this status is ready.
  await page.waitForFunction(() => {
    const status = document.querySelector("#status");
    if (status.dataset.state === "error") throw Error(status.textContent + " " + document.querySelector("#diagnostics").textContent);
    return status.dataset.state === "ready" && !!document.querySelector("#viewport").dataset.revision;
  }, undefined, { timeout: 35_000 });
}

async function acceptSource(page, field, aml, id) {
  const view = page.locator("#viewport");
  const revision = await view.getAttribute("data-revision");
  await field.fill(aml);
  await page.waitForFunction(({ id, revision }) => {
    const status = document.querySelector("#status");
    if (status.dataset.state === "error") throw Error(status.textContent + " " + document.querySelector("#diagnostics").textContent);
    return status.dataset.state === "ready" && document.querySelector("#viewport").dataset.revision !== revision
      && document.querySelector("#title").textContent.includes(id);
  }, { id, revision }, { timeout: 35_000 });
}

async function rejectMissingImpostor(page, field) {
  const host = page.locator("#viewport");
  const accepted = await host.getAttribute("data-revision");
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("treelook", "impostors");
    history.replaceState(null, "", url);
    const worker = window.__scene.canopy, prepare = worker.prepare;
    worker.prepare = function (job, signal) {
      if (job.kind === "canopy" && job.input.look === "impostor-atlas") throw Error("Fixture omitted the atlas reference.");
      return prepare.call(this, job, signal);
    };
    window.restoreCanopy = () => { worker.prepare = prepare; };
  });
  try {
    await field.fill(source.replace("stoa-leaf-check", "stoa-incomplete-impostor").replace('position="0 0 0"', 'position="0.4 0 0"'));
    await page.waitForFunction(() => document.querySelector("#status").dataset.state === "error", undefined, { timeout: 35_000 });
    assert.match(await page.locator("#diagnostics").textContent(), /Editable WebGPU cannot draw foliage impostors on city\/sample\/street\/shadow/);
    assert.equal(await host.getAttribute("data-revision"), accepted);
    assert.equal(await host.getAttribute("data-backend"), "webgpu");
  } finally { await page.evaluate(() => window.restoreCanopy()); }
}

async function shellCapture(page, field, selector, backend) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("treelook", "shells");
    history.replaceState(null, "", url);
  });
  await acceptSource(page, field, source.replace("stoa-leaf-check", "stoa-shell-check"), "stoa-shell-check");
  await page.evaluate(() => {
    const view = window.__scene;
    view.setContinuous(false);
    view.camera.position.set(7, -13, 5);
    view.controls.target.set(0, 0, 4.35);
    view.controls.update();
  });
  await waitForFrames(page, 3);
  const data = await page.evaluate(() => {
    const view = window.__scene, host = document.querySelector("#viewport");
    const carrier = view.models.children.find(mesh => mesh.userData.paintedMass?.length);
    const shell = carrier?.userData.paintedMass.find(mesh => mesh.name === "anime/shells");
    const spray = carrier?.userData.paintedMass.find(mesh => mesh.name === "anime/sprays");
    if (!shell || !spray) throw Error("The Stoa canopy did not bind both shell and silhouette sprays.");
    let hash = 2166136261;
    for (const field of ["position", "normal", "aShade", "aPhase"]) {
      const array = shell.geometry.getAttribute(field).array;
      for (const word of new Uint32Array(array.buffer, array.byteOffset, array.length)) hash = Math.imul(hash ^ word, 16777619);
    }
    const tile = shell.material.uniforms.atPattern.value;
    window.shellFixture = shell;
    const shown = { shell: 0, spray: 0, shellShadow: 0 };
    const dispose = Object.entries({ shell, spray }).map(([name, mesh]) => {
      const after = mesh.onAfterRender;
      mesh.onAfterRender = function (...args) {
        if (args[2] === view.camera) shown[name]++;
        if (name === "shell" && args[2] === view.lights.sun.shadow.camera) shown.shellShadow++;
        after.apply(this, args);
      };
      return () => { mesh.onAfterRender = after; };
    });
    view.editableRenderer?.invalidateShadows();
    try { view.draw(); }
    finally { dispose.forEach(restore => restore()); }
    return { prepared: shell.userData.animeTree.prepared && spray.userData.animeTree.prepared,
      shells: shell.userData.animeTree.instances, triangles: shell.userData.animeTree.triangles,
      sprays: spray.geometry.instanceCount, hash: hash >>> 0, atlas: [tile.image.width, tile.image.height],
      vendor: view.editableRenderer?.renderer.backend.device.adapterInfo?.vendor,
      shown, frame: view.frameStats, backend: host.dataset.backend, error: host.dataset.backendError };
  });
  assert.equal(data.prepared, true);
  assert.deepEqual([data.shells, data.triangles, data.sprays], [36, 6480, 916]);
  assert.deepEqual(data.atlas, [512, 512]);
  assert.equal(data.error, undefined);
  if (backend === "webgpu") assert.equal(data.backend, "webgpu");
  assert.ok(data.shown.shell > 0 && data.shown.spray > 0, JSON.stringify(data));
  if (backend === "webgpu") assert.ok(data.shown.shellShadow > 0, "The shell must submit to the standard sun pass.");

  async function capture(name) {
    await waitForFrames(page, 3);
    return PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, [names, backend, "shell", name].join("-") + ".png") }));
  }
  const composite = await capture("composite");
  await page.evaluate(() => {
    const view = window.__scene, shell = window.shellFixture;
    const spray = shell.parent.children.find(mesh => mesh.name === "anime/sprays");
    const saved = [];
    view.models.traverse(mesh => {
      if (!mesh.isMesh || mesh === shell) return;
      saved.push([mesh, mesh.castShadow, mesh.layers.mask]);
      mesh.castShadow = false;
    });
    spray.layers.set(29);
    window.restoreShellComparison = () => {
      for (const [mesh, cast, layers] of saved) { mesh.castShadow = cast; mesh.layers.mask = layers; }
      view.camera.position.set(7, -13, 5);
      view.controls.target.set(0, 0, 4.35);
      view.controls.update();
    };
    view.camera.position.set(7, -13, 7.5);
    view.controls.target.set(0, 0, 3.1);
    view.controls.update();
  });
  const draw = (cast, hidden, time) => page.evaluate(({ cast, hidden, time }) => {
    const view = window.__scene, shell = window.shellFixture;
    shell.castShadow = cast;
    shell.layers.set(hidden ? 29 : 0);
    shell.material.uniforms.atTime.value = time;
    if (view.editableRenderer) view.editableRenderer.invalidateShadows();
    else view.lights.sun.shadow.needsUpdate = view.renderer.shadowMap.needsUpdate = true;
    view.draw();
  }, { cast, hidden, time });
  await draw(true, false, 0);
  const full = await capture("covered");
  await draw(false, false, 0);
  const withoutShadow = await capture("without-shadow");
  await draw(false, true, 0);
  const removed = await capture("removed");
  await draw(true, false, 1);
  const windy = await capture("wind");
  await draw(true, false, 0);
  const restored = await capture("restored");
  const meanDelta = (a, b) => {
    let difference = 0;
    for (let at = 0; at < a.data.length; at++) difference += Math.abs(a.data[at] - b.data[at]);
    return difference / a.data.length;
  };
  assert.ok(meanDelta(restored, full) < .001, "Restoring the authored shell must restore the first frame.");
  await page.evaluate(() => window.restoreShellComparison());
  await draw(true, false, 0);
  assert.ok(meanDelta(await capture("recomposed"), composite) < .001, "Restore the complete authored tree after the camera move.");

  const mask = new Uint8Array(full.width * full.height);
  const delta = (a, b, at) => Math.max(Math.abs(a.data[at] - b.data[at]),
    Math.abs(a.data[at + 1] - b.data[at + 1]), Math.abs(a.data[at + 2] - b.data[at + 2]));
  let visible = 0, shadow = 0, wind = 0;
  for (let pixel = 0; pixel < mask.length; pixel++) {
    const at = pixel * 4;
    mask[pixel] = Number(delta(withoutShadow, removed, at) > 14);
    visible += mask[pixel];
    shadow += Number(delta(full, withoutShadow, at) > 14);
    wind += Number(delta(full, windy, at) > 14);
  }
  assert.ok(visible > 1000 && wind > 30, JSON.stringify({ visible, wind }));
  console.log(JSON.stringify({ compiler: names, backend, shell: { ...data, visible, shadow, wind } }));
  assert.ok(shadow > 30, "The isolated shell must cast a visible ground shadow.");
  return { withoutShadow, mask, data };
}

async function observeFoliageDraw(page, fixture, backend, camera, target) {
  const submitted = await page.evaluate(async ({ fixture, camera, target, backend }) => {
    const view = window.__scene, mesh = window[fixture];
    const viewport = document.querySelector("#viewport");
    const count = { visible: 0, shadow: 0 };
    const original = mesh.onAfterRender;
    mesh.onAfterRender = function (...args) {
      if (args[2] === view.camera) count.visible++;
      if (args[2] === view.lights.sun.shadow.camera) count.shadow++;
      original.apply(this, args);
    };
    const attempts = [];
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise(resolve => requestAnimationFrame(resolve));
        view.camera.position.set(...camera);
        view.controls.target.set(...target);
        view.controls.update();
        count.visible = count.shadow = 0;
        view.editableRenderer?.invalidateShadows();
        view.draw();
        attempts.push({ ...count, frame: view.frameStats });
        if (viewport.dataset.backendError || count.visible && (backend === "webgl" || count.shadow)) break;
      }
    } finally { mesh.onAfterRender = original; }
    return { ...count, attempts, meshVisible: mesh.visible, layers: mesh.layers.mask,
      deviceFailed: view.editableRenderer?.device.failed, error: viewport.dataset.backendError };
  }, { fixture, camera, target, backend });
  assert.ok(!submitted.error && !submitted.deviceFailed && submitted.visible > 0 && (backend === "webgl" || submitted.shadow > 0),
    JSON.stringify({ fixture, camera, ...submitted }));
  return { visibleDraws: submitted.visible, shadowDraws: submitted.shadow,
    drawAttempts: submitted.attempts.length, frame: submitted.attempts.at(-1).frame };
}

async function medianCapture(page, field, selector, backend) {
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.delete("treelook");
    history.replaceState(null, "", url);
  });
  await acceptSource(page, field, median, "stoa-spray-median");
  if (backend === "webgpu") {
    const tints = await page.evaluate(() => [...window.__scene.editableLook.materials]
      .filter(([mesh, material]) => mesh.name.startsWith("city/median/") && !mesh.userData.foliage
        && (material.surfaceProgramNode || material.colorNode || material.paintedOutputNode))
      .map(([mesh, material]) => [mesh.geometry.hasAttribute("color"), material.vertexColors]));
    assert.ok(tints.length > 0 && tints.every(([stream, setting]) => stream && setting),
      "Median MaterialSpec surfaces must keep their authored vertex color streams: " + JSON.stringify(tints));
  }
  const data = await page.evaluate(() => {
    const view = window.__scene;
    view.setContinuous(false);
    const carrier = view.models.children.find(mesh => mesh.name.includes("lane-groundcover/shadow"));
    const spray = carrier?.userData.paintedMass?.find(part => part.name === "anime/sprays");
    if (!spray) throw Error("The authored median did not bind its spray draw.");
    const { geometry } = spray;
    const draw = geometry.attributes.iBase.data;
    const words = new Uint32Array(draw.array.buffer, draw.array.byteOffset, draw.array.length);
    let hash = 2166136261;
    for (const word of words) hash = Math.imul(hash ^ word, 16777619);
    const atlas = spray.material.uniforms.atSprays.value;
    window.sprayFixture = spray;
    return { carrier: carrier.name, prepared: spray.userData.animeTree.prepared, stride: draw.stride,
      count: geometry.instanceCount, vertices: geometry.attributes.position.count, indices: geometry.index.count,
      triangles: spray.userData.animeTree.triangles, hash: hash >>> 0, atlas: [atlas.image.width, atlas.image.height],
      geometry: geometry.uuid };
  });
  assert.equal(data.prepared, true, "The Stoa median must consume Rust-prepared cards");
  assert.deepEqual([data.stride, data.vertices, data.indices], [18, 4, 6]);
  assert.deepEqual(data.atlas, [1024, 1024]);
  assert.ok(data.count > 20 && data.triangles === 2 * data.count);
  const draw = await observeFoliageDraw(page, "sprayFixture", backend, [6, -6.4, 3.4], [0, 0, .45]);

  async function capture(name) {
    await waitForFrames(page, 3);
    return PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, [names, backend, "median", name].join("-") + ".png") }));
  }
  const full = await capture("covered");
  await page.evaluate(() => {
    const view = window.__scene;
    window.sprayFixture.castShadow = false;
    if (view.editableRenderer) view.editableRenderer.invalidateShadows();
    else view.lights.sun.shadow.needsUpdate = view.renderer.shadowMap.needsUpdate = true;
    view.draw();
  });
  const withoutShadow = await capture("without-shadow");
  await page.evaluate(() => {
    const view = window.__scene;
    window.sprayFixture.layers.set(29);
    view.editableRenderer?.invalidateShadows();
    view.draw();
  });
  const removed = await capture("removed");
  const mask = new Uint8Array(full.width * full.height);
  let visible = 0, shadow = 0;
  for (let pixel = 0; pixel < mask.length; pixel++) {
    const at = pixel * 4;
    const difference = Math.max(Math.abs(withoutShadow.data[at] - removed.data[at]),
      Math.abs(withoutShadow.data[at + 1] - removed.data[at + 1]), Math.abs(withoutShadow.data[at + 2] - removed.data[at + 2]));
    mask[pixel] = Number(difference > 14);
    visible += mask[pixel];
    if (withoutShadow.data[at + 1] > full.data[at + 1] + 12) shadow++;
  }
  assert.ok(visible > 250, "Removing the prepared spray draw must change visible coverage");
  if (backend === "webgpu") assert.ok(shadow > 40, "The prepared spray alpha must affect the actual shadow map");
  await page.evaluate(() => {
    window.sprayFixture.layers.set(0);
    window.sprayFixture.castShadow = true;
  });
  await acceptSource(page, field, median.replace("stoa-spray-median", "stoa-spray-median-renamed"), "stoa-spray-median-renamed");
  assert.equal(await page.evaluate(() =>
    window.__scene.models.children.find(mesh => mesh.name.includes("lane-groundcover/shadow")).userData.paintedMass[0].geometry.uuid), data.geometry);
  console.log(JSON.stringify({ compiler: names, backend, median: { ...data, ...draw, visible, shadow } }));
  return { full, mask, data };
}

async function captureImpostorFixture(page, field, selector, backend) {
  const opening = performance.now();
  const aml = source.replace("stoa-leaf-check", "stoa-impostor-check");
  await acceptSource(page, field, aml, "stoa-impostor-check");
  const settleMs = Math.round(performance.now() - opening);
  const data = await page.evaluate(async backend => {
    const view = window.__scene;
    const carrier = view.models.children.find(mesh => mesh.userData.paintedMass?.length);
    const impostor = carrier?.userData.paintedMass.find(mesh => mesh.name === "anime/impostors");
    if (!impostor) throw Error("The Stoa tree did not bind its prepared impostor draw.");
    window.impostorFixture = impostor;
    view.setContinuous(false);
    const source = impostor.geometry.attributes.iCentre.data;
    let hash = 2166136261;
    for (const word of new Uint32Array(source.array.buffer, source.array.byteOffset, source.array.length)) hash = Math.imul(hash ^ word, 16777619);
    const gpu = backend === "webgpu" ? view.editableRenderer : undefined;
    const glTargets = ["atNormals", "atDepths"].map(name => impostor.material.uniforms[name].value.renderTarget);
    const atlas = gpu ? [gpu.impostorAtlas, gpu.impostorAtlas] : glTargets;
    const { width, height } = atlas[0];
    const pixels = await Promise.all(atlas.map(async (target, index) => {
      if (gpu) return (await gpu.renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, index)).toBase64();
      const bytes = new Uint8Array(width * height * 4);
      view.renderer.readRenderTargetPixels(target, 0, 0, width, height, bytes);
      return bytes.toBase64();
    }));
    return { prepared: impostor.userData.animeTree.prepared, count: impostor.geometry.instanceCount, stride: source.stride,
      hash: hash >>> 0, triangles: impostor.userData.animeTree.triangles, identity: atlas[0].uuid,
      vendor: gpu?.renderer.backend.device.adapterInfo.vendor, width, height, pixels,
      resolved: !atlas[0].samples && !atlas[0].depthBuffer && atlas[0].textures.every(plane => plane.generateMipmaps),
      legacyAtlasUploaded: !!view.renderer.properties.get(glTargets[0].texture).__webglTexture,
      error: document.querySelector("#viewport").dataset.backendError };
  }, backend);
  assert.ok(data.prepared && data.count > 20 && data.triangles === data.count * 2);
  assert.deepEqual([data.stride, data.width, data.height], [12, 1536, 576]);
  assert.equal(data.error, undefined);
  if (backend === "webgpu") {
    assert.equal(data.legacyAtlasUploaded, false, "Editable WebGPU must use only its own device atlas.");
    assert.equal(data.resolved, true, "The sampled atlas must keep only the two resolved mip chains.");
  }
  const { width, height, pixels, ...summary } = data;
  const row = width * 4;
  const maps = pixels.map(text => {
    const bytes = Buffer.from(text, "base64");
    assert.equal(bytes.length, row * height);
    if (backend === "webgl") return bytes;
    const upright = Buffer.alloc(bytes.length);
    for (let y = 0; y < height; y++) bytes.copy(upright, y * row, (height - 1 - y) * row, (height - y) * row);
    return upright;
  });
  for (const [index, name] of ["normal", "depth"].entries()) {
    await writeFile(resolve(output, [names, backend, "impostor", name].join("-") + ".png"), PNG.sync.write({ width, height, data: maps[index] }));
  }
  const cells = Array.from({ length: 24 }, () => 0);
  let disagreement = 0;
  for (let at = 0; at < maps[0].length; at += 4) {
    const x = at / 4 % width, y = Math.floor(at / row);
    if (maps[0][at + 3] >= 128) cells[Math.floor(y / 192) * 8 + Math.floor(x / 192)]++;
    if (maps[0][at + 3] !== maps[1][at + 3]) disagreement++;
  }
  assert.equal(disagreement, 0, "Both atlas roles must carry the same resolved coverage.");
  assert.ok(cells.every(count => count > 100), JSON.stringify(cells));
  const signs = [];
  for (const [name, camera] of [["from-below", [7, -13, 1.7]], ["middle", [-7, 13, 9]], ["from-above", [3, 5, 14]]]) {
    const { drawAttempts } = await observeFoliageDraw(page, "impostorFixture", backend, camera, [0, 0, 4.35]);
    await waitForFrames(page, 3);
    const full = PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, [names, backend, "impostor", name].join("-") + ".png") }));
    const hide = hidden => page.evaluate(hidden => {
      const view = window.__scene, card = window.impostorFixture;
      card.layers.set(hidden ? 29 : 0);
      card.castShadow = !hidden;
      if (view.editableRenderer) view.editableRenderer.invalidateShadows();
      else view.lights.sun.shadow.needsUpdate = view.renderer.shadowMap.needsUpdate = true;
      view.draw();
    }, hidden);
    await hide(true);
    await waitForFrames(page, 3);
    const bare = PNG.sync.read(await page.locator(selector).screenshot());
    await hide(false);
    let visible = 0;
    for (let at = 0; at < full.data.length; at += 4) {
      visible += Math.max(Math.abs(full.data[at] - bare.data[at]), Math.abs(full.data[at + 1] - bare.data[at + 1]),
        Math.abs(full.data[at + 2] - bare.data[at + 2])) > 15 ? 1 : 0;
    }
    assert.ok(visible > 300, name + ": the atlas must contribute an actual crown to the view.");
    signs.push({ name, visible, drawAttempts });
  }
  await acceptSource(page, field, aml.replace("stoa-impostor-check", "stoa-impostor-renamed"), "stoa-impostor-renamed");
  assert.equal(await page.evaluate(backend => {
    const view = window.__scene;
    if (backend === "webgpu") return view.editableRenderer.impostorAtlas.uuid;
    const carrier = view.models.children.find(mesh => mesh.userData.paintedMass?.length);
    return carrier.userData.paintedMass.find(mesh => mesh.name === "anime/impostors").material.uniforms.atNormals.value.renderTarget.uuid;
  }, backend), data.identity);
  console.log(JSON.stringify({ compiler: names, backend, impostor: { ...summary, cells, signs, settleMs } }));
  return { maps, hash: data.hash, count: data.count };
}

async function legacyMassCapture(page, field, selector, backend) {
  const roles = ["painted/surface", "painted/fuzz", "painted/cards"];
  await page.evaluate(() => {
    const url = new URL(location.href);
    url.searchParams.set("treelook", "painted");
    history.replaceState(null, "", url);
  });
  await acceptSource(page, field, source.replace("stoa-leaf-check", "stoa-painted-mass"), "stoa-painted-mass");
  const draws = await page.evaluate(async roles => {
    const view = window.__scene;
    view.setContinuous(false);
    const carrier = view.models.children.find(mesh => mesh.userData.paintedMass?.length);
    const parts = roles.map(role => carrier?.userData.paintedMass.find(part => part.name === role));
    if (parts.some(part => !part)) throw Error("The Stoa tree must bind its core, contour and density draws.");
    window.legacyMassParts = parts;
    const restore = [];
    const result = parts.map(part => {
      const { geometry, onAfterRender: after } = part;
      let hash = 2166136261;
      for (const [name, attribute] of Object.entries(geometry.attributes)) {
        if (name.startsWith("msPacked_")) continue;
        const data = attribute.array;
        for (const word of new Uint32Array(data.buffer, data.byteOffset, data.length))
          hash = Math.imul(hash ^ word, 16777619);
      }
      const draw = { role: part.name, vertices: geometry.attributes.position.count,
        instances: geometry.instanceCount ?? 1, hash: hash >>> 0, visible: 0, shadow: 0 };
      part.onAfterRender = function (...args) {
        if (args[2] === view.camera) draw.visible++;
        if (args[2] === view.lights.sun.shadow.camera) draw.shadow++;
        after.apply(this, args);
      };
      restore.push(() => { part.onAfterRender = after; });
      return draw;
    });
    try {
      for (let i = 0; i < 3; i++) {
        await new Promise(requestAnimationFrame);
        view.editableRenderer?.invalidateShadows();
        view.draw();
      }
    } finally { restore.forEach(callback => callback()); }
    return result;
  }, roles);
  assert.deepEqual(draws.map(({ vertices, instances }) => [vertices, instances]), [[19464, 1], [4, 1762], [4, 909]]);
  assert.ok(draws.every(draw => draw.visible > 0), JSON.stringify(draws));
  if (backend === "webgpu") assert.ok(draws.every(draw => draw.shadow > 0), "All three layers must cast in the ordinary sun pass.");

  async function capture(role) {
    await waitForFrames(page, 3);
    const path = resolve(output, [names, backend, "mass", role.slice(role.lastIndexOf("/") + 1)].join("-") + ".png");
    return PNG.sync.read(await page.locator(selector).screenshot({ path }));
  }
  const composite = await capture("composite");
  const images = {};
  for (const role of [...roles, "empty"]) {
    await page.evaluate(role => {
      const view = window.__scene;
      view.models.traverse(object => { if (object.isMesh) object.castShadow = false; });
      for (const part of window.legacyMassParts) part.layers.set(part.name === role ? 0 : 29);
      if (view.editableRenderer) view.editableRenderer.invalidateShadows();
      else view.lights.sun.shadow.needsUpdate = view.renderer.shadowMap.needsUpdate = true;
      view.draw();
    }, role);
    images[role] = await capture(role);
  }
  const empty = images.empty;
  const masks = roles.map(role => {
    const png = images[role], mask = new Uint8Array(png.width * png.height);
    for (let pixel = 0; pixel < mask.length; pixel++) {
      const at = pixel * 4;
      for (let channel = 0; channel < 3; channel++) {
        if (Math.abs(png.data[at + channel] - empty.data[at + channel]) > 15) mask[pixel] = 1;
      }
    }
    assert.ok(mask.reduce((sum, covered) => sum + covered, 0) > 5000, role + " must cover visible pixels.");
    return { png, mask };
  });
  console.log(JSON.stringify({ compiler: names, backend, draws, dimensions: [composite.width, composite.height] }));
  return { hashes: draws.map(draw => draw.hash), masks };
}

let browser;
try {
  browser = await launchBrowser();
  const results = new Map();
  const medians = new Map();
  const shells = new Map();
  const impostors = new Map();
  const legacyMasses = new Map();
  for (const backend of webglOnly ? ["webgl"] : ["webgl", "webgpu"]) {
    const page = await browser.newPage({ viewport: { width: 1150, height: 760 }, reducedMotion: "reduce" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(`${message.text()} at ${message.location().url}`);
      if (process.env.DEBUG_FOLIAGE && ["error", "warning"].includes(message.type())) console.log(backend, message.type(), message.text());
    });
    await page.route("**/favicon.ico", route => route.fulfill({ status: 204 }));
    await page.addInitScript(() => {
      window.foliagePipelines = 0;
      if (!globalThis.GPUDevice) return;
      for (const method of ["createRenderPipeline", "createRenderPipelineAsync"]) {
        const create = GPUDevice.prototype[method];
        GPUDevice.prototype[method] = function (...args) {
          window.foliagePipelines++;
          return create.apply(this, args);
        };
      }
    });

    const query = new URLSearchParams({ renderer: backend, gpuprobe: "", camera: "7,-13,5", target: "0,0,4.35", ao: "off" });
    if (native) query.set("backend", "native");
    if (legacyMassOnly) query.set("treelook", "painted");
    if (impostorsOnly && backend === "webgl") query.set("treelook", "impostors");
    await openFoliageEditor(page, host + "/index.html?" + query);
    const view = page.locator("#viewport");
    const field = page.locator("#aml");
    if (backend === "webgpu") {
      await acceptSource(page, field, editableFixture, "editable-check");
      assert.equal(await view.getAttribute("data-backend"), "webgpu");
      await acceptSource(page, field, portableLiveFixture, "portable-live-check");
      assert.equal(await view.getAttribute("data-backend"), "webgl");
      assert.equal(await view.locator("canvas[data-renderer=webgpu]").count(), 0);
      assert.match(await page.locator("#status").getAttribute("title"), /preserves portable live materials/);
      assert.match(await page.locator("#status").textContent(), /WebGL preview/);
      const operations = Object.entries(JSON.parse(await view.getAttribute("data-live-operations")));
      assert.ok(operations.some(([id, ids]) => id.startsWith("window/") && ids.includes("edgeGlint")));
      assert.ok(operations.some(([id, ids]) => id.startsWith("window/") && ids.includes("reflectionProbe")));
    }
    const selector = backend === "webgpu" ? "#viewport canvas[data-renderer=webgpu]" : "#viewport canvas";
    if (legacyMassOnly || shellsOnly || impostorsOnly) {
      if (legacyMassOnly) legacyMasses.set(backend, await legacyMassCapture(page, field, selector, backend));
      if (shellsOnly) shells.set(backend, await shellCapture(page, field, selector, backend));
      if (impostorsOnly) {
        if (backend === "webgpu") {
          await acceptSource(page, field, source.replace('position="0 0 0"', 'position="-0.3 0 0"'), "stoa-leaf-check");
          await rejectMissingImpostor(page, field);
        }
        impostors.set(backend, await captureImpostorFixture(page, field, selector, backend));
      }
      assert.deepEqual(errors, []);
      await page.close();
      continue;
    }
    await acceptSource(page, field, source, "stoa-leaf-check");
    if (backend === "webgpu") {
      assert.equal(await view.getAttribute("data-backend"), "webgpu");
      assert.equal(await page.locator("#status").getAttribute("title"), "");
    }
    const captures = [];
    for (const far of [false, true]) {
      const data = await page.evaluate(far => {
        const view = window.__scene;
        view.setContinuous(false);
        view.camera.position.set(...(far ? [14, -46, 10] : [7, -13, 5]));
        view.controls.target.set(0, 0, 4.35);
        view.controls.update();
        view.draw();
        const body = view.models.children.find(mesh => mesh.userData.paintedMass?.length);
        const leaf = body?.userData.paintedMass.find(part => part.name === "anime/leaves");
        const canvas = document.querySelector("#viewport");
        const visibleBark = view.models.children.filter(mesh => mesh.visible && mesh.userData.foliage?.family === "bark");
        return { gpuVendor: view.editableRenderer?.renderer.backend.device.adapterInfo?.vendor,
          pipelines: window.foliagePipelines, atlas: leaf?.geometry.attributes.iOrigin.data?.stride,
          count: leaf?.geometry.instanceCount, total: leaf?.userData.animeTree?.instances, prepared: leaf?.userData.animeTree?.prepared,
          bark: visibleBark.map(mesh => mesh.name), frame: view.frameStats, backendError: canvas.dataset.backendError,
          leafIdentity: leaf?.geometry.uuid, revision: canvas.dataset.revision };
      }, far);
      await waitForFrames(page, 3);
      const png = PNG.sync.read(await page.locator(selector).screenshot({ path: resolve(output, names + "-" + backend + "-" + (far ? "far" : "near") + ".png") }));
      console.log(JSON.stringify({ compiler: names, backend, far, ...data }));
      assert.equal(data.prepared, true, "The scene bound the authored prepared rows");
      assert.equal(data.atlas, 18, "The interleaved leaf atlas retained the same named values");
      assert.ok(data.bark.length === 1 && data.count > 0 && data.total >= data.count, JSON.stringify(data));
      assert.ok(data.frame.triangles >= data.count * 2 && data.frame.calls > 0, JSON.stringify(data));
      assert.equal(data.backendError, undefined);
      if (backend === "webgpu") assert.ok(data.pipelines > 0);
      captures.push({ png, data });
    }
    assert.ok(captures[0].data.count > captures[1].data.count, "The far view retained fewer leaf instances");
    if (backend === "webgpu") {
      await page.evaluate(() => {
        const view = window.__scene;
        const leaf = view.models.children.find(mesh => mesh.userData.paintedMass?.length).userData.paintedMass[0];
        leaf.castShadow = false;
        view.editableRenderer.invalidateShadows();
        view.draw();
      });
      await waitForFrames(page);
      const noShadow = PNG.sync.read(await page.locator(selector).screenshot());
      const far = captures[1].png;
      let exposed = 0;
      for (let y = 395; y < 424; y++) for (let x = 285; x < 348; x++) {
        const at = (y * far.width + x) * 4;
        exposed += noShadow.data[at + 1] > far.data[at + 1] + 20 ? 1 : 0;
      }
      console.log(JSON.stringify({ leafShadowExposed: exposed }));
      assert.ok(exposed > 200, "The foliage coverage actually casts a ground shadow");
      await page.evaluate(() => {
        const view = window.__scene;
        const leaf = view.models.children.find(mesh => mesh.userData.paintedMass?.length).userData.paintedMass[0];
        leaf.castShadow = true;
        view.editableRenderer.invalidateShadows();
        view.draw();
      });
      const batch = await page.evaluate(async () => {
        const view = window.__scene, three = window.__three;
        const bark = view.models.children.find(mesh => mesh.visible && mesh.userData.foliage?.family === "bark");
        const carrier = view.models.children.find(mesh => mesh.userData.paintedMass?.length);
        const limit = view.editableRenderer.renderer.backend.device.limits.maxUniformBufferBindingSize;
        const instances = Math.floor(limit / 64) + 1;
        const large = new three.InstancedMesh(bark.geometry, bark.material, instances);
        large.name = bark.name;
        large.userData = { ...bark.userData };
        try {
          // Admission compiles the same authored bark nodes with one more instance matrix
          // than could fit in a uniform buffer, without submitting thousands of limbs.
          const packet = { manifest: { meshes: [], batches: [large.userData.source, carrier.userData.source] } };
          const prepare = await view.prepareEditableShading(packet, { materials: {}, meshes: {}, gravity: [0, 0, -1], domain: [1, 1] },
            {}, () => { throw Error("The bark fixture needs no project images."); }, () => true);
          const staged = await prepare([large, carrier]);
          staged.discard();
          return { instances, limit };
        } finally { large.dispose(); }
      });
      assert.ok(batch.instances * 64 > batch.limit);
      console.log(JSON.stringify({ barkInstanceAdmission: batch }));
      await field.fill(source.replace("stoa-leaf-check", "stoa-leaf-renamed"));
      await page.waitForFunction(() => document.querySelector("#title").textContent.includes("stoa-leaf-renamed"), undefined, { timeout: 35_000 });
      assert.equal(await page.evaluate(() => window.__scene.models.children.find(mesh => mesh.userData.paintedMass?.length)
        .userData.paintedMass[0].geometry.uuid), captures[1].data.leafIdentity);
      const accepted = await view.getAttribute("data-revision");
      await page.evaluate(() => {
        const url = new URL(location.href);
        url.searchParams.set("treelook", "sprays");
        history.replaceState(null, "", url);
      });
      const override = source.replace('position="0 0 0"', 'position="0.2 0 0"').replace("stoa-leaf-check", "stoa-spray-override");
      await acceptSource(page, field, override, "stoa-spray-override");
      assert.notEqual(await view.getAttribute("data-revision"), accepted);
      assert.equal(await page.evaluate(() => {
        const carrier = window.__scene.models.children.find(mesh => mesh.userData.paintedMass?.length);
        return carrier.userData.paintedMass.find(part => part.name === "anime/sprays")?.userData.animeTree.prepared;
      }), true);
      await rejectMissingImpostor(page, field);
    }
    medians.set(backend, await medianCapture(page, field, selector, backend));
    if (backend === "webgpu") {
      const road = '<architecture version="1" id="city-road-tint" units="meters" validation="premap">'
        + '<city><road id="road" position="0 0 0" length="12" width="8.2"/></city></architecture>';
      await acceptSource(page, field, road, "city-road-tint");
      const asphalt = await page.evaluate(() => [...window.__scene.editableLook.materials]
        .filter(([mesh, material]) => mesh.name.startsWith("city/road/") && (material.surfaceProgramNode || material.colorNode))
        .map(([mesh, material]) => [mesh.geometry.hasAttribute("color"), material.vertexColors]));
      assert.ok(asphalt.length > 0 && asphalt.every(([stream, setting]) => stream && !setting),
        "Asphalt must use its linked recipe without multiplying the fallback road tint: " + JSON.stringify(asphalt));
    }
    shells.set(backend, await shellCapture(page, field, selector, backend));
    // Open the diagnostic URL directly. A name-only AML edit retains the previous tree's draw.
    query.set("treelook", "impostors");
    await openFoliageEditor(page, host + "/index.html?" + query);
    impostors.set(backend, await captureImpostorFixture(page, field, selector, backend));
    assert.deepEqual(errors, []);
    results.set(backend, captures);
    await page.close();
  }
  if (!webglOnly && legacyMassOnly) {
    const gl = legacyMasses.get("webgl"), gpu = legacyMasses.get("webgpu");
    assert.deepEqual(gpu.hashes, gl.hashes, "The prepared source rows must agree before packing.");
    for (const [index, a] of gl.masks.entries()) {
      const b = gpu.masks[index];
      assert.deepEqual([b.png.width, b.png.height], [a.png.width, a.png.height]);
      let union = 0, overlap = 0, difference = 0;
      for (let pixel = 0; pixel < a.mask.length; pixel++) {
        union += a.mask[pixel] | b.mask[pixel];
        if (!(a.mask[pixel] & b.mask[pixel])) continue;
        overlap++;
        for (let channel = 0; channel < 3; channel++) {
          const at = pixel * 4 + channel;
          difference += Math.abs(a.png.data[at] - b.png.data[at]);
        }
      }
      const coverage = overlap / union, pigment = difference / (3 * overlap);
      console.log(JSON.stringify({ comparison: ["mass core", "contour cards", "density cards"][index], coverage, pigment }));
      assert.ok(coverage > .9 && pigment < 9, "The prepared canopy draw must retain its silhouette and pigment.");
    }
  }
  if (!webglOnly && !impostorsOnly && !legacyMassOnly) {
    const a = shells.get("webgl"), b = shells.get("webgpu");
    assert.equal(b.data.hash, a.data.hash, "Both renderers must use the same shell vertex channels.");
    assert.deepEqual([b.withoutShadow.width, b.withoutShadow.height], [a.withoutShadow.width, a.withoutShadow.height]);
    let intersection = 0, union = 0, difference = 0;
    for (let pixel = 0; pixel < a.mask.length; pixel++) {
      union += a.mask[pixel] | b.mask[pixel];
      if (!(a.mask[pixel] & b.mask[pixel])) continue;
      intersection++;
      for (let channel = 0; channel < 3; channel++) {
        const at = pixel * 4 + channel;
        difference += Math.abs(a.withoutShadow.data[at] - b.withoutShadow.data[at]);
      }
    }
    const overlap = intersection / union, coreMean = difference / (3 * intersection);
    console.log(JSON.stringify({ comparison: "shell coverage", intersection, union, overlap, coreMean }));
    assert.ok(overlap > .9 && coreMean < 8, "The prepared shells must retain their silhouette and pigment.");
  }
  if (!webglOnly && !shellsOnly && !legacyMassOnly) {
    const a = impostors.get("webgl"), b = impostors.get("webgpu");
    assert.equal(a.hash, b.hash, "Both renderers must use the same signed impostor records.");
    assert.equal(a.count, b.count);
    let intersection = 0, union = 0, normalDelta = 0, depthDelta = 0;
    for (let at = 3; at < a.maps[0].length; at += 4) {
      const gl = a.maps[0][at] >= 128, gpu = b.maps[0][at] >= 128;
      intersection += gl && gpu;
      union += gl || gpu;
      if (gl && gpu) for (let channel = 1; channel <= 3; channel++) {
        normalDelta += Math.abs(a.maps[0][at - channel] - b.maps[0][at - channel]);
        depthDelta += Math.abs(a.maps[1][at - channel] - b.maps[1][at - channel]);
      }
    }
    const coverageOverlap = intersection / union;
    const normalMean = normalDelta / (3 * intersection), depthMean = depthDelta / (3 * intersection);
    console.log(JSON.stringify({ comparison: "impostor atlas", coverageOverlap, normalMean, depthMean }));
    assert.ok(coverageOverlap > .95 && normalMean < 4 && depthMean < 2, "The two roles must preserve the rasterized blade views.");
  }
  if (!webglOnly && !shellsOnly && !impostorsOnly && !legacyMassOnly) {
    const a = medians.get("webgl"), b = medians.get("webgpu");
    assert.equal(b.data.hash, a.data.hash, "Both renderers must bind the same prepared instance fields");
    assert.equal(b.data.count, a.data.count);
    assert.deepEqual([b.full.width, b.full.height], [a.full.width, a.full.height]);
    let intersection = 0, union = 0;
    for (let pixel = 0; pixel < a.mask.length; pixel++) {
      intersection += a.mask[pixel] & b.mask[pixel];
      union += a.mask[pixel] | b.mask[pixel];
    }
    console.log(JSON.stringify({ comparison: "median spray coverage", intersection, union, overlap: intersection / union }));
    assert.ok(intersection / union > .70, "The prepared median must cover the same region on both renderers");
  }
  if (!webglOnly && !shellsOnly && !impostorsOnly && !legacyMassOnly) for (const [index, reference] of results.get("webgl").entries()) {
    const candidate = results.get("webgpu")[index];
    assert.equal(candidate.data.count, reference.data.count);
    assert.deepEqual(candidate.data.bark, reference.data.bark);
    const { width, height } = reference.png;
    assert.equal(candidate.png.width, width);
    assert.equal(candidate.png.height, height);
    // Compare the canopy above the floor. Low-luminance pixels avoid most of the multisample fringes.
    const [left, top, right, bottom] = index ? [305, 283, 405, 362] : [206, 168, 500, 417];
    let overlap = 0, union = 0, core = 0, difference = 0;
    const referenceSum = [0, 0, 0], candidateSum = [0, 0, 0];
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4;
      const a = reference.png.data.subarray(i, i + 3), b = candidate.png.data.subarray(i, i + 3);
      const referenceValue = Math.max(...a), candidateValue = Math.max(...b);
      overlap += referenceValue < 180 && candidateValue < 180 ? 1 : 0;
      union += referenceValue < 180 || candidateValue < 180 ? 1 : 0;
      if (referenceValue >= 110 || candidateValue >= 110) continue;
      core++;
      for (let channel = 0; channel < 3; channel++) {
        referenceSum[channel] += a[channel];
        candidateSum[channel] += b[channel];
        difference += Math.abs(a[channel] - b[channel]);
      }
    }
    const silhouette = overlap / union, coreMean = difference / (core * 3);
    const average = values => values.map(value => value / core);
    console.log(JSON.stringify({ comparison: index ? "far" : "near", silhouette, core, coreMean,
      glRgb: average(referenceSum), gpuRgb: average(candidateSum) }));
    assert.ok(silhouette > .92 && core > 1500, "Canopy silhouette and covered interior must agree");
    assert.ok(coreMean < 7, "The covered leaf pigment must retain its palette");
    for (let channel = 0; channel < 3; channel++)
      assert.ok(Math.abs(referenceSum[channel] - candidateSum[channel]) / core < 5);
  }
} finally {
  await browser?.close();
  if (studio && studio.exitCode === null) {
    const stopped = once(studio, "exit");
    studio.kill();
    await stopped;
  }
  if (server) await new Promise(done => server.httpServer.close(done));
}
