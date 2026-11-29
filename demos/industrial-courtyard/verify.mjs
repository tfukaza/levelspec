import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  out: { type: "string" },
  engine: { type: "string" },
  ui: { type: "string" },
  studio: { type: "string" },
  renderer: { type: "string", default: "webgpu" },
  variant: { type: "string", multiple: true },
} });
const root = fileURLToPath(new URL(".", import.meta.url));
const output = resolve(values.out ?? join(root, "../../generated/industrial-courtyard"));
const engine = resolve(values.engine ?? join(root, "../../../superspec"));
const viewer = resolve(values.ui ?? join(engine, "generated/native-viewer"));
const { launchBrowser, waitForFrames } = await import(pathToFileURL(join(engine, "tools/browser.mjs")).href);
const { studioExecutable } = await import(pathToFileURL(join(engine, "tools/native-executable.mjs")).href);
const variants = values.variant ?? ["photographic-day", "photographic-night", "painterly-day", "painterly-night"];
assert.ok(variants.every(name => /^(photographic|painterly)-(day|night)$/.test(name)));
assert.ok(["webgpu", "webgl"].includes(values.renderer));
const delivery = join(output, "delivery"), screenshots = join(output, "verification", values.renderer);
await mkdir(screenshots, { recursive: true });
const views = JSON.parse(await readFile(join(root, "views.json"), "utf8")).filter(view => view.appearance === "full-render");
const overview = views.find(view => view.id === "courtyard-overview");
assert.deepEqual(overview?.position, [0, -5.6, 4.95]);
assert.deepEqual(overview.target, [0, 1.25, 7.12]);
assert.equal(overview.frameAspect, 1);
assert.equal(overview.fov, 85);
const mounts = [
  ["red", [1.52, 4.251, 9.34]],
  ["orange", [-1.28, 4.251, 11.23]],
  ["gold", [0.91, 4.251, 12.98]],
];
const presets = { "very-low": ".very-low", low: ".low", medium: "", high: "" };
const receipts = [];
let physical;

const studio = spawn(values.studio ?? studioExecutable(), ["serve", "--ui", viewer, "--artifacts", delivery],
  { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
const exited = once(studio, "close");
exited.catch(() => {});
let browser;
try {
  const origin = await new Promise((done, fail) => {
    const timeout = setTimeout(() => fail(Error("The native viewer did not start.")), 15000);
    createInterface({ input: studio.stderr }).on("line", line => {
      const address = /^Native Studio listening at (http:\/\/127\.0\.0\.1:\d+)\/$/.exec(line);
      if (address) { clearTimeout(timeout); done(address[1]); }
      else process.stderr.write(line + "\n");
    });
    exited.then(([code]) => { clearTimeout(timeout); fail(Error(`Native viewer exited ${code}`)); },
      error => { clearTimeout(timeout); fail(error); });
  });
  browser = await launchBrowser();
  const page = await browser.newPage({ reducedMotion: "reduce", viewport: { width: 960, height: 540 } });
  const browserErrors = [];
  page.on("pageerror", error => browserErrors.push(error.message));
  page.on("console", event => { if (event.type() === "error") browserErrors.push(event.text()); });
  for (const variant of variants) {
    const path = join(delivery, variant);
    const [game, manifest, collision] = await Promise.all([
      readFile(join(path, "game.json"), "utf8").then(JSON.parse),
      readFile(join(path, "manifest.json"), "utf8").then(JSON.parse),
      readFile(join(path, "collision.glb")),
    ]);
    const routes = manifest.validation.routes.map(({ id, verifiedRoutes, path }) => [id, verifiedRoutes, path]);
    assert.equal(routes.length, 6);
    assert.ok(routes.every(([, verified]) => verified === 1));
    assert.equal(game.markers.length, 6);
    const size = collision.readUInt32LE(12);
    const geometry = JSON.parse(collision.toString("utf8", 20, 20 + size));
    delete geometry.extras;
    for (const node of geometry.nodes) delete node.extras;
    const collisionKey = createHash("sha256").update(JSON.stringify(geometry))
      .update(collision.subarray(28 + size)).digest("hex");
    physical ??= { collisionKey, routes, player: game.player };
    assert.deepEqual({ collisionKey, routes, player: game.player }, physical);
    assert.equal(manifest.lighting.lights.filter(light => light.runtime).length, 2);
    assert.equal(manifest.lighting.lights.some(light => light.role === "sun"), variant.endsWith("-day"));
    assert.equal(manifest.style.indirect.look, variant.startsWith("painterly") ? "painted" : "smooth");
    const objects = new Map(manifest.architecture.objects.map(object => [object.id, object]));
    for (const [color, position] of mounts) {
      assert.deepEqual(objects.get(`${color}-power-plug`)?.matrix[3], position);
      assert.deepEqual(objects.get(`${color}-power-socket`)?.matrix[3], position);
      assert.ok(manifest.meshes.some(mesh => mesh.objectId === `${color}-power-lead` && mesh.visible));
    }
    assert.ok(manifest.batches.some(batch => batch.objectId === "grass"));
    assert.ok(manifest.batches.some(batch => batch.objectId === "tree-a"));
    assert.ok(manifest.batches.some(batch => batch.objectId === "tree-b"));
    for (const [preset, suffix] of Object.entries(presets)) {
      for (const view of views) {
        await page.setViewportSize({ width: 960, height: Math.round(960 / (view.frameAspect ?? 16 / 9)) });
        const expected = `/artifacts/${variant}/scene${suffix}.glb`;
        const responses = new Map();
        const record = response => {
          if (response.request().method() === "GET" && new URL(response.url()).pathname.startsWith("/artifacts/")) {
            responses.set(new URL(response.url()).pathname, response.status());
          }
        };
        page.on("response", record);
        const query = new URLSearchParams({
          gltf: `/artifacts/${variant}/${game.visual}`,
          camera: view.position.join(","), target: view.target.join(","), fov: String(view.fov),
          platform: "baseline", graphics: preset, renderer: values.renderer, gpuprobe: "",
        });
        await page.goto(origin + "/native.html?" + query);
        await page.addStyleTag({ content: "header, .caption { display: none !important; } main.file-preview { height: 100dvh; }" });
        const status = page.locator('#status:is([data-state="ready"], [data-state="error"])');
        await status.waitFor({ state: "attached", timeout: 180000 });
        assert.equal(await status.getAttribute("data-state"), "ready", await status.textContent());
        assert.equal(await status.getAttribute("data-renderer"), values.renderer, await status.textContent());
        const graphics = await page.evaluate(async () => {
          const view = window.__worldSpecView;
          view.render();
          await view.settle?.();
          const lights = [];
          view.scene.traverse(object => {
            if (object.isSpotLight && object.layers.mask !== 0) lights.push({ name: object.name, casts: object.castShadow });
          });
          return { ...view.graphics, lights };
        });
        await waitForFrames(page);
        assert.equal(graphics.preset, preset);
        assert.equal(graphics.lights.filter(light => light.name.startsWith("service-bay-fixture-")).length, 2);
        assert.equal(responses.get(expected), 200, [...responses.keys()].join(", "));
        assert.ok([...responses].every(([, status]) => status >= 200 && status < 300));
        page.removeListener("response", record);
        const screenshot = join(screenshots, `${variant}-${preset}-${view.id}.png`);
        await page.locator("#viewport canvas").screenshot({ path: screenshot });
        receipts.push({ variant, preset, view: view.id, screenshot, resources: [...responses], graphics });
      }
    }
  }
  assert.deepEqual(browserErrors, []);
  await writeFile(join(screenshots, "receipt.json"), JSON.stringify({
    renderer: values.renderer, collisionKey: physical?.collisionKey, routes: physical?.routes.length, views: receipts,
  }, null, 2) + "\n");
  console.log(`Verified ${receipts.length} delivered views and their canonical collision in ${values.renderer}.`);
} finally {
  try { await browser?.close(); }
  finally { studio.kill(); await exited.catch(() => {}); }
}
