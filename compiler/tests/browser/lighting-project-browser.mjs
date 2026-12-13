import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { launchBrowser } from "../../tools/browser.mjs";
import { nativeExecutable, studioExecutable } from "../../tools/native-executable.mjs";
import { latestProjectLighting, projectEntry } from "../../tools/lighting/project.mjs";
import { worldProjectSettingsAsset } from "../../browser/model/world-project-settings.ts";
import { studioPostProcessingAsset } from "../../browser/model/studio-post-processing.ts";
import { readPostProcessingQuery } from "../../adapters/three/src/postProcessing.ts";
import { graphicsDeliveryAsset } from "../../tools/delivery/graphics-delivery.mjs";
import { authoringArchive } from "../../editor/studio/project.ts";

const fixtures = resolve("generated/lighting-project-test");
await mkdir(fixtures, { recursive: true });
const trial = await mkdtemp(join(fixtures, "run-"));
const seed = join(trial, "seed");
const source = join(seed, "sources/authored/scene.aml");
const settings = worldProjectSettingsAsset;
const original = join(trial, "original"), project = join(trial, "relocated");
const profile = `import { defineLighting } from "@superspec/lighting/v1";
export default defineLighting({ "version":1, "rig":"@standard/rigs/day.lighting.json",
  "bake":{"globalIllumination":"hybrid","pageSize":128,"reflections":"on","reflectionResolution":32,
    "probeSpacing":1,"bounces":1,"maxSamples":16,"targetError":0.15} });`;
const aml = (await readFile(new URL("../studio/test-scene/quick.aml", import.meta.url), "utf8")).replace(/\r\n/g, "\n")
  .replace("@standard/photographic-day.lighting.ts", "./light setup #1%.lighting.ts")
  .replace(/  <visual-mesh id="drain-import"[^\n]*\n/, "");
const translated = aml.replace('position="-0.16 0 0"', 'position="-0.40 0 0"');
assert.notEqual(translated, aml);
await mkdir(join(seed, "sources/authored"), { recursive: true });
await writeFile(source, "\ufeff" + aml.replace(/\n/g, "\r\n"));
await writeFile(join(seed, "sources/authored/light setup #1%.lighting.ts"), profile);
await writeFile(join(seed, "sources/authored/night.lighting.ts"), profile.replace("/day.lighting.json", "/night.lighting.json"));
await writeFile(join(seed, "sources/authored", settings), JSON.stringify({
  lightingProfiles: [
    { label: "Day", entry: "./light setup #1%.lighting.ts" },
    { label: "Night", entry: "./night.lighting.ts" },
  ],
  views: [{ id: "overview", projection: "perspective", position: [4, -4, 3], target: [0, 0, 1], fov: 50, frameAspect: 16 / 9 }],
}));
await writeFile(join(seed, "sources/authored", graphicsDeliveryAsset), JSON.stringify({
  version: 1, tiers: { high: { maxMapBytes: 1 }, low: { maxDeliveryBytes: 100_000_000 },
    "very-low": { lighting: { texelsPerMeter: 3, reflections: "off" }, textureMaxEdge: 32,
      maxDeliveryBytes: 1, compactGeometry: true, compressLightmaps: true } },
  profiles: { default: { "very-low": { surface: "base-color" } } }, entities: {},
}));
const starter = join(seed, projectEntry);
await writeFile(starter, JSON.stringify({ schemaVersion: 1, kind: "world",
  entry: "sources/authored/scene.aml", lighting: null,
  assets: Object.fromEntries([settings, graphicsDeliveryAsset, "light setup #1%.lighting.ts", "night.lighting.ts"].map(name => [name, `sources/authored/${name}`])),
}));
const cli = nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
const invoke = promisify(execFile);
const navigation = join(seed, "navigation.json");
const gameNavigation = { points: [[0, 0, 0], [1, 0, 0]], edges: [[0, 1]] };
await writeFile(navigation, JSON.stringify(gameNavigation));
const publish = () => invoke(process.execPath, ["--experimental-transform-types", "tools/lighting/publish.mjs", starter,
  "--out", original, "--superspec", cli, "--navigation", navigation], { windowsHide: true, timeout: 60000 });
let built = JSON.parse((await publish()).stdout);
assert.deepEqual(Object.keys(built.tiers).sort(), ["high", "low", "medium", "very-low"]);
assert.equal(new Set(Object.values(built.tiers)).size, 4);
assert.ok(built.inputs.companions["light setup #1%.lighting.ts"], "A relative LightingSpec file is part of the receipt.");
assert.ok(built.inputs.companions[graphicsDeliveryAsset], "Changing a graphics delivery profile invalidates the build.");
const delivery = JSON.parse(await readFile(join(original, built.generation, "receipts/delivery.json"), "utf8"));
assert.deepEqual(built.warnings, delivery.warnings);
// The cheap test bake also reports its unconverged lightmap. The budget warnings are the ones under test.
assert.deepEqual(built.warnings.filter(warning => warning.includes("project budget")), [
  `Very Low (very-low) visual delivery is ${delivery.bundles["very-low"].deliveryBytes.toLocaleString("en-US")} bytes, exceeding the 1-byte project budget.`,
  `High (high) complete map is ${delivery.bundles.high.gameBundle.bytes.toLocaleString("en-US")} bytes, exceeding the 1-byte project budget.`,
]);
assert.equal(delivery.sharedBake.compiledScenes, 1, "All real-time lighting tiers share a single audited Studio scene.");
for (const dir of [".", ...Object.values(built.tiers).map(dirname)]) {
  const folder = join(original, built.generation, dir);
  const game = JSON.parse(await readFile(join(folder, "game.json"), "utf8"));
  assert.deepEqual(JSON.parse(await readFile(join(folder, game.navigation), "utf8")), gameNavigation);
}
assert.equal(delivery.bakeByTier.medium.stages.reflectionProbes, 1);
assert.equal(delivery.bakeByTier["very-low"].stages.reflectionProbes, 0);
assert.ok(delivery.bakeByTier["very-low"].stages.lightmapPages > 0);
const readProject = directory => readFile(join(directory, "project.studio.json"), "utf8");
const initialProject = await readProject(original);
await writeFile(source, "<invalid");
await assert.rejects(publish());
const current = async directory => (await latestProjectLighting(directory)).latest;
assert.deepEqual(await current(original), built, "A failed build preserves every published tier.");
assert.equal(await readProject(original), initialProject, "A failed build preserves the editable project.");
await rename(original, project);

const lightingBuilds = join(trial, "lighting-builds");
const studio = spawn(studioExecutable(), ["serve", "--project", project, "--lighting-builds", lightingBuilds,
  "--ui", resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer")],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, RUST_CLI: cli } });
const exited = once(studio, "close");
let browser;
try {
  const home = await new Promise((done, fail) => {
    const timeout = setTimeout(() => fail(Error("Studio did not start.")), 15000);
    createInterface({ input: studio.stderr }).on("line", line => {
      const match = /^Native Studio listening at (http:\/\/127\.0\.0\.1:\d+\/)$/u.exec(line);
      if (match) { clearTimeout(timeout); done(match[1]); }
      else process.stderr.write(line + "\n");
    });
    exited.then(([code]) => { clearTimeout(timeout); fail(Error(`Studio exited with status ${code}.`)); }, fail);
  });
  browser = await launchBrowser();
  const page = await browser.newPage();
  page.setDefaultTimeout(45000);
  const warning = state => page.waitForSelector(`#lighting-build-status[data-state=${state}]`);
  const ready = () => page.waitForSelector('#status[data-state="ready"]');
  const field = page.locator("#aml");
  await page.goto(home);
  await ready();
  await warning("valid");
  for (const message of built.warnings) assert.ok((await page.locator("#lighting-build-status").innerText()).includes(message));
  assert.equal(await field.inputValue(), aml);
  const lighting = page.getByLabel("Lighting profile", { exact: true });
  assert.equal(await lighting.inputValue(), "./light setup #1%.lighting.ts");
  const canvas = page.locator("#viewport canvas:visible");
  await page.addStyleTag({ content: ".caption, .editor-preview-graphics { visibility: hidden; } .preview { background: #ccc; }" });
  const frameSummary = bytes => {
    const { data } = PNG.sync.read(bytes);
    let colorSpread = 0, colored = 0;
    const luma = new Set();
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = data.subarray(i, i + 3);
      colorSpread = Math.max(colorSpread, Math.abs(r - g), Math.abs(g - b));
      if (Math.max(r, g, b) - Math.min(r, g, b) > 2) colored++;
      luma.add(Math.round((r + g + b) / 24));
    }
    return { colorSpread, colored: colored / (data.length / 4), luma: luma.size };
  };
  assert.ok(frameSummary(await canvas.screenshot()).colorSpread > 10, "The untreated viewport shows surface color.");
  await page.getByText("Post-processing", { exact: true }).click();
  const shadowLift = page.getByLabel("Shadow lift", { exact: true });
  assert.equal(await shadowLift.inputValue(), "0.6", "A new Standard project inherits the courtyard grade without a companion.");
  await page.getByLabel("Anti-aliasing", { exact: true }).selectOption("fxaa");
  const saturation = page.getByLabel("Saturation", { exact: true });
  await saturation.fill("0");
  await saturation.press("Tab");
  await warning("valid");
  const graded = frameSummary(await canvas.screenshot());
  assert.ok(graded.colored < 0.005 && graded.luma >= 12, `The live profile converts the visible scene to grayscale (${JSON.stringify(graded)}).`);
  await shadowLift.fill("0.28");
  await shadowLift.press("Tab");
  const link = page.getByRole("link", { name: "Open baked scene" });
  const href = new URL(await link.getAttribute("href"), home);
  assert.equal(href.searchParams.get("bakedProject"), "project");
  const post = { version: 1, antialiasing: "fxaa", smoothStrength: 1,
    colorAdjustment: { brightness: 1, contrast: 1, saturation: 0, shadowLift: 0.28 } };
  assert.deepEqual(readPostProcessingQuery(href.searchParams), post);
  await page.getByRole("button", { name: "Save Studio project", exact: true }).click();
  await page.getByRole("button", { name: "Studio project saved", exact: true }).waitFor();
  const saved = await latestProjectLighting(project);
  assert.deepEqual(saved.latest, built, "A presentation-only edit reuses the lighting generation.");
  assert.deepEqual(saved.project.postProcessing, post);
  assert.ok(!Object.hasOwn(saved.latest.inputs.companions, studioPostProcessingAsset));
  for (const renderer of process.env.RENDER_SMOKE_RENDERER === "both" ? ["webgl", "webgpu"] : ["webgl"]) {
    const out = join(trial, `graded-${renderer}.png`);
    const capture = JSON.parse((await invoke(process.execPath, ["tools/capture-still.mjs", join(project, projectEntry),
      "--out", out, "--width", "256", "--supersample", "1", "--renderer", renderer, "--timeout", "45000",
      "--ui", resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer")], { windowsHide: true })).stdout);
    assert.deepEqual(capture.postProcessing, post);
    assert.equal(capture.canvasSamples, 1, "FXAA uses a single-sample scene.");
    const frame = frameSummary(await readFile(out));
    assert.ok(frame.colored < 0.005 && frame.luma >= 12, `The ${renderer} capture grades the visible scene (${JSON.stringify(frame)}).`);
  }
  for (const entry of new Set(Object.values(built.tiers))) {
    const response = await page.request.head(`${home}lighting-builds/project/${built.generation}/${entry}`);
    assert.ok(response.ok(), `Relocated graphics entry ${entry} is unavailable.`);
  }
  const mobile = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 640, height: 360 } });
  try {
    const receipts = [], rejectedLightmaps = [];
    mobile.on("console", message => {
      if (message.text().includes("unavailable lightmap page")) rejectedLightmaps.push(message.text());
    });
    const settings = [];
    mobile.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (!path.startsWith("/lighting-builds/") || path.endsWith("/latest.json")) return;
      // The project record and its settings companion carry the camera sequence.
      if (path === "/lighting-builds/project/project.studio.json" || path.endsWith("/.superspec-project-settings.json")) settings.push(path);
      else receipts.push(path);
    });
    const url = new URL(href);
    url.searchParams.set("renderer", "webgl");
    url.searchParams.set("graphics", "very-low");
    url.searchParams.set("platform", "phone-cellular");
    await mobile.goto(url.href);
    await mobile.waitForSelector('#status[data-state="ready"]');
    const bundle = `/lighting-builds/project/${built.generation}/tiers/very-low/`;
    assert.ok(receipts.includes(bundle + "scene.glb"), "Very Low opened its own GLB.");
    assert.ok(receipts.some(path => path.endsWith(".bin")), "The viewer fetched the selected bundle's companions.");
    assert.ok(receipts.every(path => path.startsWith(bundle)), `The phone fetched files outside its tier and project settings (${receipts}).`);
    assert.ok(settings.length <= 2, `The phone read the project record and its settings once (${settings}).`);
    receipts.length = 0;
    url.searchParams.set("gltf", bundle + "scene.glb");
    url.searchParams.delete("graphics");
    await mobile.goto(url.href);
    await mobile.waitForSelector('#status[data-state="ready"]');
    assert.ok(receipts.includes(bundle + "scene.glb") && receipts.every(path => path.startsWith(bundle)),
      "A direct link kept the tier named by its bundle.");
    assert.deepEqual(rejectedLightmaps, [], "The compact HDR pages loaded without falling back to probes.");
  } finally { await mobile.close(); }
  await field.fill(translated);
  await ready();
  await warning("stale");
  const follower = await browser.newPage();
  try {
    const follow = new URL(href);
    follow.searchParams.set("renderer", "webgl");
    follow.searchParams.set("graphics", "very-low");
    follow.searchParams.set("camera", "2.65,-1.85,1.85");
    await follower.goto(follow.href);
    const viewing = generation => follower.waitForSelector(`#status[data-state="ready"][data-bake-generation="${generation}"]`);
    await viewing(built.generation);
    const next = JSON.parse((await invoke(process.execPath, ["--experimental-transform-types", "tools/lighting/publish.mjs",
      join(project, projectEntry), "--superspec", cli], { windowsHide: true, timeout: 60000 })).stdout);
    assert.notEqual(next.generation, built.generation);
    const gameCollision = await readFile(join(project, next.generation, "collision.glb"));
    for (const visual of Object.values(next.tiers)) {
      const folder = join(project, next.generation, dirname(visual));
      const game = JSON.parse(await readFile(join(folder, "game.json"), "utf8"));
      assert.equal(game.visual, "scene.glb");
      assert.deepEqual(await readFile(join(folder, game.collision)), gameCollision);
      assert.equal(game.navigation, undefined);
    }
    await viewing(next.generation);
    assert.equal(new URL(follower.url()).searchParams.get("graphics"), "very-low", "The project viewer keeps the selected graphics tier.");
    assert.ok(new URL(follower.url()).searchParams.get("camera").split(",").every((value, axis) =>
      Math.abs(Number(value) - [2.65, -1.85, 1.85][axis]) < 1e-6), "The project viewer keeps the camera.");
    await page.bringToFront();
    await page.waitForSelector(`#lighting-build-status[data-state="stale"][data-bake-generation="${next.generation}"]`);
    assert.equal(await field.inputValue(), translated, "Following a bake preserves unsaved edits.");
    built = next;
  } finally { await follower.close(); }
  await field.fill(aml);
  await ready();
  await warning("valid");
  await field.fill(translated);
  await warning("stale");
  await ready();
  assert.match(await page.locator("#lighting-build-status").textContent(), /Objects moved/);
  await field.fill(aml);
  await ready();
  await warning("valid");
  await field.fill(translated);
  await ready();
  await warning("stale");
  await page.getByRole("button", { name: "Save Studio project", exact: true }).click();
  await page.getByRole("button", { name: "Studio project saved", exact: true }).waitFor();
  assert.deepEqual(await current(project), built, "Saving an edit preserves the last complete bake.");
  await assert.rejects(invoke(process.execPath, ["tools/capture-still.mjs", "--latest", project,
    "unused-views.json", "overview", join(trial, "stale.png")]), /The saved project changed\. Rebuild lighting/);
  await page.reload();
  await ready();
  await warning("stale");
  assert.equal(await field.inputValue(), translated);
  await lighting.selectOption({ label: "Night" });
  await ready();
  await warning("stale");
  const night = translated.replace("./light setup #1%.lighting.ts", "./night.lighting.ts");
  assert.equal(await field.inputValue(), night, "Switching the profile edits only the LightingSpec reference.");
  await page.getByRole("button", { name: "Build lighting", exact: true }).click();
  await warning("valid");
  await page.getByRole("link", { name: "Open baked scene" }).waitFor();
  const replaced = await current(project);
  assert.notEqual(replaced.generation, built.generation);
  assert.notEqual(replaced.inputs.source, built.inputs.source);
  assert.deepEqual(replaced.tiers, built.tiers);
  await Promise.all(Object.values(replaced.tiers).map(entry => access(join(project, replaced.generation, entry))));
  assert.ok(replaced.inputs.companions["night.lighting.ts"], "The rebuild uses the selected LightingSpec source.");
  await page.reload();
  await ready();
  await warning("valid");
  assert.equal(await lighting.inputValue(), "./night.lighting.ts", "Reopening preserves the selected lighting.");
  await page.getByText("Post-processing", { exact: true }).click();
  assert.equal(await saturation.inputValue(), "0", "Reopening preserves the post-processing profile.");
  const oldReader = await page.request.head(`${home}lighting-builds/project/${built.generation}/${built.tiers.high}`);
  assert.ok(oldReader.ok(), "An older viewer can still fetch the generation it opened.");
  await checkComposition(home, browser);
  console.log(JSON.stringify({ project, tiers: Object.keys(replaced.tiers), status: "saved, moved, rebuilt" }));
} finally {
  await browser?.close();
  studio.kill();
  await exited.catch(() => {});
}

async function checkComposition(home, browser) {
  const sceneId = "lighting-composed-test";
  const directory = join(lightingBuilds, "world-composed", sceneId);
  const entry = "room.aml", item = "sample.geometry.json";
  const document = {
    schemaVersion: 1, kind: "world", entry, parameters: {}, seed: 0, resolution: 48,
    inspection: "final", mapping: "object", domain: [1, 1], base: { kind: "swatch" },
    target: { scope: "mesh", enabled: false },
    modules: {
      [entry]: aml.replace('id="quick-render-test"', `id="${sceneId}"`).replace("</architecture>", `
  <box id="receiver-awning" position="0.60 0.10 0.65" width="0.65" depth="0.88" height="0.12"
       material="room-concrete" collidable="false"/>
  <box id="wall-roof-contact" position="0 1.35 1.65" width="2" depth="0.81" height="0.12"
       material="room-concrete" collidable="false"/>
  <box id="wide-sun-extent-west" position="-30 12 0" width="0.5" depth="0.5" height="0.5"
       material="room-concrete" collidable="false"/>
  <box id="wide-sun-extent-east" position="30 12 0" width="0.5" depth="0.5" height="0.5"
       material="room-concrete" collidable="false"/>
</architecture>`),
      [item]: JSON.stringify({
        format: "studiospec-geometry", version: 1, id: "sample", collision: "none", bakedLighting: "surface",
        parts: [{ id: "body", generator: { kind: "box", size: [.20, .20, .02] },
          slots: { side: "metal", top: "metal", bottom: "metal" } }],
        slots: { metal: { entry: "@standard/window/frame.material.ts", parameters: { roughness: .5, metalness: .65 } } },
      }),
    },
    world: { items: [["sun", [1.46, .66, .025]], ["shade", [.46, 1.01, .025]]].map(([id, position]) =>
      ({ id, entry: item, transform: [[1, 0, 0], [0, 1, 0], [0, 0, 1], position] })) },
    assets: { "light setup #1%.lighting.ts": new TextEncoder().encode(profile.replace('"reflections":"on"', '"reflections":"off"')) },
  };
  const bytes = async () => Buffer.from(await authoringArchive(document).arrayBuffer());
  const editor = await browser.newPage({ viewport: { width: 980, height: 760 } });
  const camera = new URLSearchParams({ camera: "1.56,0.76,2", target: "1.56,0.77,0", fov: "45" });
  try {
    await editor.goto(home + "native.html?" + camera);
    const open = async () => {
      await editor.locator("#file").setInputFiles({ name: "world.studio.zip", mimeType: "application/zip", buffer: await bytes() });
      await editor.waitForSelector('#status[data-state="ready"], #status[data-state="error"]');
      assert.equal(await editor.locator("#status").getAttribute("data-state"), "ready",
        await editor.locator("#status").innerText());
    };
    const status = state => editor.waitForSelector(`#lighting-build-status[data-state="${state}"]`);
    await open();
    await status("unbuilt");
    await editor.getByRole("button", { name: "Inspect lighting" }).click();
    const canvas = editor.locator("#viewport canvas");
    const centerClick = async canvas => {
      const bounds = await canvas.boundingBox();
      await canvas.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
    };
    await centerClick(canvas);
    const live = await editor.locator(".lighting-inspector").innerText();
    assert.match(live, /item\/sun/);
    assert.match(live, /Clear.*geometric sun check/);
    await editor.getByRole("button", { name: "Build lighting", exact: true }).click();
    await status("valid");
    const first = (await latestProjectLighting(directory)).latest;
    const firstDelivery = JSON.parse(await readFile(join(directory, first.generation, "receipts/delivery.json"), "utf8"));
    assert.ok(firstDelivery.bakeByTier.high.materialBake.groupsEvaluated > 0);
    const rebuilt = editor.waitForResponse(response => response.request().method() === "POST"
      && new URL(response.url()).pathname.startsWith("/api/lighting-builds/world-composed/"));
    await editor.getByRole("button", { name: "Build lighting", exact: true }).click();
    const response = await rebuilt;
    assert.ok(response.ok(), await response.text());
    await editor.waitForSelector(`#lighting-build-status[data-state="valid"]:not([data-bake-generation="${first.generation}"])`);
    const { latest } = await latestProjectLighting(directory);
    assert.notEqual(latest.generation, first.generation);
    const repeated = JSON.parse(await readFile(join(directory, latest.generation, "receipts/delivery.json"), "utf8"));
    assert.equal(repeated.bakeByTier.high.materialBake.groupsEvaluated, 0);
    assert.ok(repeated.bakeByTier.high.materialBake.diskHits > 0);
    assert.equal(repeated.bakeByTier.high.transportCache, "hit");
    assert.deepEqual(await readFile(join(directory, latest.generation, latest.tiers.high)),
      await readFile(join(directory, first.generation, first.tiers.high)));
    assert.match(latest.inputs.composition, /^[a-f0-9]{64}$/);
    const planned = JSON.parse((await invoke(cli, ["bake", join(directory, projectEntry), "--plan", "--json"], { windowsHide: true })).stdout);
    for (const id of ["sun", "shade"]) {
      assert.ok(planned.report.lightmap.receivers.some(receiver => receiver.id.startsWith(`item/${id}/`) && receiver.class === "surface"),
        `The assembled bake did not plan a surface receiver for the ${id} placement.`);
    }
    for (const renderer of process.env.RENDER_SMOKE_RENDERER === "both" ? ["webgl", "webgpu"] : ["webgl"]) {
      const baked = await browser.newPage({ viewport: { width: 980, height: 760 } });
      try {
        const url = new URL(await editor.getByRole("link", { name: "Open baked scene" }).getAttribute("href"));
        url.searchParams.set("renderer", renderer);
        for (const [id, position] of [["sun", [1.56, .76]], ["shade", [.56, 1.11]]]) {
          const [x, y] = position;
          url.searchParams.set("camera", `${x},${y},${id === "sun" ? 2 : .48}`);
          url.searchParams.set("target", `${x},${y + .01},0`);
          await baked.goto(url.href);
          await baked.waitForSelector('#status[data-state="ready"]');
          await baked.getByRole("button", { name: "Inspect lighting" }).click();
          await centerClick(baked.locator("#viewport canvas"));
          const values = await baked.locator(".lighting-inspector").innerText();
          assert.match(values, new RegExp(`item/${id}`));
          assert.match(values, /Baked surface lightmap/);
          assert.match(values, /Rough reflection from nearby light/);
          const visibility = Number(/Baked sun visibility (\d+)%/.exec(values)?.[1]);
          assert.ok(id === "sun" ? visibility >= 90 : visibility <= 10, `Unexpected sun visibility for ${id}: ${values}`);
        }
        const contact = new URL(url);
        contact.searchParams.set("camera", "1,0.8,1.53");
        contact.searchParams.set("target", "1,2,1.53");
        contact.searchParams.set("fov", "38");
        contact.searchParams.set("graphics", "high");
        const means = {};
        for (const filter of ["standard", "painted"]) {
          contact.searchParams.set("castshadowfilter", filter);
          await baked.goto(contact.href);
          await baked.waitForSelector('#status[data-state="ready"]');
          const image = PNG.sync.read(await baked.locator("#viewport canvas").screenshot());
          let sum = 0, pixels = 0;
          for (let y = Math.ceil(image.height * .37); y < image.height * .43; y++) {
            for (let x = Math.ceil(image.width * .43); x < image.width * .62; x++) {
              const i = (y * image.width + x) * 4;
              sum += .2126 * image.data[i] + .7152 * image.data[i + 1] + .0722 * image.data[i + 2];
              pixels++;
            }
          }
          means[filter] = sum / pixels;
        }
        assert.ok(means.painted <= means.standard + 7, `${renderer} leaked sun into the roof contact: ${JSON.stringify(means)}`);
      } finally { await baked.close(); }
    }
    document.world.items[1].transform[3][0] += .08;
    await open();
    await status("stale");
    await editor.getByRole("button", { name: "Save Studio project", exact: true }).click();
    await editor.getByRole("button", { name: "Studio project saved", exact: true }).waitFor();
    await editor.goto(home + `native.html?studioProject=world-composed/${sceneId}`);
    await status("stale");
    const saved = await latestProjectLighting(directory);
    assert.equal(saved.latest.generation, latest.generation);
    document.world.items[0].entry = "absent.geometry.json";
    const invalid = join(trial, "invalid.studio.zip");
    await writeFile(invalid, await bytes());
    await assert.rejects(invoke(process.execPath, ["--experimental-transform-types", "tools/lighting/publish.mjs",
      invalid, "--out", directory, "--superspec", cli], { windowsHide: true, timeout: 60000 }), /Missing saved item/);
    assert.equal((await latestProjectLighting(directory)).latest.generation, latest.generation);
  } finally { await editor.close(); }
}
