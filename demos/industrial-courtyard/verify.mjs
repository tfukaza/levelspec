import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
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

/** Reads the delivered glTF metadata without loading texture, geometry or lighting buffers. */
async function readSceneJson(file) {
  const input = await open(file, "r");
  try {
    const header = Buffer.alloc(20);
    assert.equal((await input.read(header, 0, header.length, 0)).bytesRead, header.length, file);
    assert.equal(header.toString("ascii", 0, 4), "glTF", file);
    assert.equal(header.toString("ascii", 16, 20), "JSON", file);
    const chunk = Buffer.alloc(header.readUInt32LE(12));
    assert.equal((await input.read(chunk, 0, chunk.length, 20)).bytesRead, chunk.length, file);
    return JSON.parse(chunk.toString("utf8"));
  } finally {
    await input.close();
  }
}

/** Ensures the transparent panes keep their surface UVs and skip the opaque lightmap UVs. */
async function verifyDeliveredGlazing(file) {
  const model = await readSceneJson(file);
  const panes = model.meshes.flatMap(mesh => mesh.primitives.filter(primitive => {
    const material = model.materials[primitive.material];
    return material?.alphaMode === "BLEND" &&
      material.extras?.materialSpec?.live?.some(operation => operation.id === "reflectionProbe");
  }));
  assert.ok(panes.length > 0, `${file} has no transparent reflective window glass`);
  for (const { attributes } of panes) {
    assert.ok(Number.isInteger(attributes.TEXCOORD_0), `${file} window glass is missing its surface UVs`);
    assert.equal(attributes.TEXCOORD_1, undefined, `${file} window glass must bypass opaque lightmap UVs`);
  }
}

/** Checks that each cubic run clears a conservative rectangle enclosing the raised garden in XY. */
function verifyLeadClearance(declaration, bed, radius) {
  const minX = Math.min(...bed.map(point => point[0]));
  const maxX = Math.max(...bed.map(point => point[0]));
  const minY = Math.min(...bed.map(point => point[1]));
  const maxY = Math.max(...bed.map(point => point[1]));
  const samples = 128;
  let [start] = declaration.attributes.points;
  for (const { attributes: { controls, to } } of declaration.children) {
    const [first, second] = controls;
    const hull = [start, first, second, to];
    const longestEdge = Math.max(...hull.slice(1).map(([x, y], index) =>
      Math.hypot(x - hull[index][0], y - hull[index][1])));
    const samplingBound = 3 * longestEdge / (2 * samples);
    for (let index = 0; index <= samples; ++index) {
      const t = index / samples, u = 1 - t;
      const [x, y] = start.slice(0, 2).map((value, axis) =>
        u ** 3 * value + 3 * u ** 2 * t * first[axis] + 3 * u * t ** 2 * second[axis] + t ** 3 * to[axis]);
      const distance = Math.hypot(Math.max(minX - x, x - maxX, 0), Math.max(minY - y, y - maxY, 0));
      assert.ok(distance >= radius + 0.10 + samplingBound,
        `${declaration.id} must clear the raised bed by 0.10 m at [${x}, ${y}]`);
    }
    start = to;
  }
}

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
    const declarations = new Map(manifest.architecture.declarations.map(declaration => [declaration.id, declaration]));
    const windows = [...objects.values()].filter(({ attributes }) =>
      attributes.src === "@sci-fi-industrial/window/courtyard-window.item.json");
    const windowRows = windows.map(({ attributes }) => JSON.parse(attributes.parameters));
    assert.equal(windowRows.length, 10, `${variant} courtyard window runs`);
    for (const [height, bays, count] of [[3.3, 3, 6], [3.13, 10, 2], [2.78, 10, 2]]) {
      assert.equal(windowRows.filter(row => row.width === 0.825 && row.height === height && row.bayCount === bays).length, count,
        `${variant} ${bays}-bay windows at height ${height} m`);
    }
    const bed = declarations.get("garden-kerb-plan").attributes.points;
    for (const axis of [0, 1]) {
      const coordinates = bed.map(point => point[axis]);
      assert.ok(Math.abs(Math.min(...coordinates) + Math.max(...coordinates)) < 0.05,
        `${variant} garden must be centered under the lightwell`);
    }
    const cableSection = declarations.get("cable-cross-section").attributes.points;
    const cableRadius = Math.max(...cableSection.map(([x, y]) => Math.hypot(x, y)));
    for (const [color, position] of mounts) {
      assert.deepEqual(objects.get(`${color}-power-plug`)?.matrix[3], position);
      assert.deepEqual(objects.get(`${color}-power-socket`)?.matrix[3], position);
      assert.ok(manifest.meshes.some(mesh => mesh.objectId === `${color}-power-lead` && mesh.visible));
      verifyLeadClearance(declarations.get(`${color}-cable-axis`), bed, cableRadius);
    }
    assert.ok(manifest.batches.some(batch => batch.objectId === "grass" && batch.visible));
    const soilElevation = objects.get("garden-bed").attributes.elevation;
    for (const id of ["tree-a", "tree-b"]) {
      const batches = manifest.batches.filter(batch => batch.objectId === id && batch.visible);
      const height = Math.max(...batches.map(batch => batch.bounds[1][2])) - soilElevation;
      assert.ok(height >= 2.6 && height <= 3.9, `${variant} ${id} must stand 2.6–3.9 m above the soil`);
    }
    for (const suffix of new Set(Object.values(presets))) {
      await verifyDeliveredGlazing(join(path, `scene${suffix}.glb`));
    }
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
