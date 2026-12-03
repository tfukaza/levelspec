import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, open, readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PNG } from "pngjs";

const { values } = parseArgs({ options: {
  out: { type: "string" },
  engine: { type: "string" },
  ui: { type: "string" },
  studio: { type: "string" },
  renderer: { type: "string", default: "webgpu" },
  variant: { type: "string", multiple: true },
  compare: { type: "boolean" },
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
const entries = new Map();
let physical;

/** Fingerprint the built render programs and their visible page shell. */
async function viewerHash() {
  const files = (await readdir(viewer, { recursive: true })).filter(file => /\.(html|css|js)$/.test(file)).sort();
  const hash = createHash("sha256");
  for (const file of files) {
    const source = join(viewer, file);
    hash.update(relative(viewer, source).replaceAll("\\", "/") + "\0");
    hash.update(createHash("sha256").update(await readFile(source)).digest());
  }
  return hash.digest("hex");
}

/** Sample pane interiors so edge antialiasing and mullion geometry cannot dominate the comparison. */
function medianColor(image, x, y) {
  const values = [[], [], []];
  const centerX = Math.floor(x * image.width);
  const centerY = Math.floor(y * image.height);
  for (let row = centerY - 4; row <= centerY + 4; ++row) {
    for (let column = centerX - 4; column <= centerX + 4; ++column) {
      const offset = 4 * (row * image.width + column);
      for (let channel = 0; channel < 3; ++channel) values[channel].push(image.data[offset + channel]);
    }
  }
  return values.map(channel => channel.sort((a, b) => a - b)[Math.floor(channel.length / 2)]);
}

/** The west gallery has dark rails with narrow highlights at this camera. */
function brightRailShare(image) {
  const left = Math.ceil(image.width * .242), right = Math.floor(image.width * .328);
  const top = Math.ceil(image.height * .169), bottom = Math.floor(image.height * .307);
  let highlights = 0;
  for (let row = top; row < bottom; ++row) {
    for (let column = left; column < right; ++column) {
      const offset = 4 * (row * image.width + column);
      if (Math.min(...image.data.subarray(offset, offset + 3)) > 190) ++highlights;
    }
  }
  return highlights / ((right - left) * (bottom - top));
}

/** Compare matching packed inputs. A stale receipt cannot qualify a current scene. */
async function compareRenderers(report) {
  const variant = "photographic-day";
  const other = report.renderer === "webgl" ? "webgpu" : "webgl";
  const previous = JSON.parse(await readFile(join(output, "verification", other, "receipt.json"), "utf8"));
  assert.equal(previous.collisionKey, report.collisionKey, "renderer receipts must cover the same courtyard");
  assert.equal(previous.viewerHash, report.viewerHash, "renderer receipts must use the same built viewer");
  assert.deepEqual(previous.cameraViews, report.cameraViews, "renderer receipts must use the same saved cameras");
  assert.ok(report.entries[variant], "the parity check requires the photographic day variant");
  assert.equal(previous.entries?.[variant], report.entries[variant], "renderer receipts must use the same visual GLB");
  const image = async receipt => {
    const frame = receipt.views.find(view => view.variant === variant && view.preset === "high" && view.view === "courtyard-overview");
    assert.ok(frame, `${receipt.renderer} photographic overview at High`);
    return PNG.sync.read(await readFile(frame.screenshot));
  };
  const [active, baseline] = await Promise.all([image(report), image(previous)]);
  assert.deepEqual([active.width, active.height], [baseline.width, baseline.height]);
  for (const [feature, x, y] of [["west glazing", .32, .41], ["east glazing", .68, .41]]) {
    const a = medianColor(active, x, y);
    const b = medianColor(baseline, x, y);
    assert.ok(a.every((channel, index) => Math.abs(channel - b[index]) <= 16),
      `${feature} differs between ${report.renderer} [${a}] and ${other} [${b}]`);
    console.log(`${feature} RGB medians ${report.renderer} [${a}] and ${other} [${b}]`);
  }
  for (const [renderer, frame] of [[report.renderer, active], [other, baseline]]) {
    const sky = medianColor(frame, .5, .195);
    assert.ok(sky[0] >= 195 && sky[0] <= 225 && sky[2] - sky[0] >= 5,
      `${renderer} daylight opening should keep a pale blue sky, got [${sky}]`);
    const lower = medianColor(frame, .495, .454), upper = medianColor(frame, .49, .321);
    assert.ok(lower[0] >= 120 && upper[0] <= 65,
      `${renderer} should keep daylight in the lower opening and shade in the upper opening, got [${lower}] and [${upper}]`);
    const railShare = brightRailShare(frame);
    assert.ok(railShare <= .006, `${renderer} west rails have ${(railShare * 100).toFixed(2)}% near-white pixels`);
  }
}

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

/** Checks the lighting page and the independent glazing and foliage surface data. */
async function verifyDeliveredVisual(file, bake, painterly) {
  const model = await readSceneJson(file);
  const look = model.extras?.superspec;
  assert.equal(look?.style?.version, 1, `${file} lost the compiled document look`);
  assert.equal(look.legacyMaterialDefaults, undefined, `${file} requested legacy material defaults`);
  const delivered = (plant, part) => model.nodes
    .filter(node => node.name?.startsWith(`${plant}/`) && node.name.includes(part) && node.mesh !== undefined)
    .flatMap(node => model.meshes[node.mesh].primitives);
  const checkPaint = (plant, part, alphaMode) => {
    const draws = delivered(plant, part);
    assert.ok(draws.length, `${file} is missing ${plant} ${part}`);
    for (const { material, attributes } of draws) {
      const surface = model.materials[material];
      assert.equal(surface.alphaMode, alphaMode, `${file} is missing ${plant} ${part} coverage`);
      assert.ok(surface.pbrMetallicRoughness.baseColorTexture && attributes.COLOR_0 !== undefined,
        `${file} is missing ${plant} ${part} pigment or texture`);
    }
  };
  for (const plant of ["tree-a", "tree-b"]) {
    checkPaint(plant, "/leaves/", "MASK");
    for (const { material } of delivered(plant, "/leaves/")) {
      const surface = model.materials[material];
      assert.ok(surface.normalTexture && surface.occlusionTexture,
        `${file} is missing ${plant}'s leaf normal or occlusion map`);
      assert.equal(surface.extras?.foliageClusterNormals, true);
      assert.equal(surface.extras?.castsShadow, false);
      if (painterly) assert.ok(surface.extras?.foliageLighting?.strength > 0);
    }
    const proxies = delivered(plant, "/shadow");
    assert.equal(proxies.length, 1, `${file} needs one canopy shadow proxy for ${plant}`);
    const proxy = model.materials[proxies[0].material];
    assert.equal(proxy.extras?.shadowOnly, true);
    assert.equal(proxy.extras?.castsShadow, true);
    assert.equal(proxy.pbrMetallicRoughness.baseColorFactor[3], 0);
  }
  assert.ok(delivered("grass", "/turf").some(({ attributes }) => attributes.COLOR_0 !== undefined),
    `${file} is missing the painted turf receiver`);
  checkPaint("grass", "/soft/lod/", "BLEND");
  checkPaint("grass", "/tall/lod/", "MASK");
  if (painterly) {
    for (const plant of ["tree-a", "tree-b"]) for (const level of [2, 3]) {
      const shell = delivered(plant, `/hull/lod${level}`);
      assert.ok(shell.length, `${file} is missing ${plant} canopy LOD ${level}`);
      for (const { material, attributes } of shell) {
        assert.ok(model.materials[material].normalTexture && attributes.TEXCOORD_0 !== undefined,
          `${file} is missing ${plant} leaf normals on canopy LOD ${level}`);
      }
    }
  } else {
    for (const plant of ["tree-a", "tree-b"]) {
      assert.equal(delivered(plant, "/hull/lod0").length + delivered(plant, "/hull/lod1").length, 0,
        `${file} is drawing a shell through ${plant}'s near sprigs`);
      assert.ok(delivered(plant, "/hull/lod2").some(({ material }) => model.materials[material].normalTexture),
        `${file} is missing ${plant}'s leaf normals on the distant crown`);
    }
  }
  assert.equal(bake.materialProfile, "production", `${file} must publish production materials`);
  const lighting = model.scenes[model.scene ?? 0].extras.superspec.lighting;
  assert.deepEqual([lighting.lightmap.width, lighting.lightmap.height], [bake.lightmap.width, bake.lightmap.height],
    `${file} lost the published lightmap dimensions`);
  assert.deepEqual(lighting.probes.dimensions, bake.probes.dimensions, `${file} lost the published probe grid`);
  assert.equal(lighting.probes.spacing, bake.probes.spacing, `${file} lost the published probe spacing`);
  assert.deepEqual([lighting.reflections.width, lighting.reflections.height, lighting.reflections.probes.length],
    [bake.reflections.width, bake.reflections.height, bake.reflections.count], `${file} lost the published reflection resolution`);
  const panes = model.meshes.flatMap(mesh => mesh.primitives.filter(primitive => {
    const material = model.materials[primitive.material];
    return material?.alphaMode === "BLEND" &&
      material.extras?.materialSpec?.live?.some(operation => operation.id === "reflectionProbe");
  }));
  assert.equal(panes.length, 62, `${file} transparent reflective window panes`);
  for (const { attributes } of panes) {
    assert.ok(Number.isInteger(attributes.TEXCOORD_0), `${file} window glass is missing its surface UVs`);
    assert.equal(attributes.TEXCOORD_1, undefined, `${file} window glass must bypass opaque lightmap UVs`);
  }
}

/** Checks coverage against a published slab's triangulated top in domain XY. */
function slabCovers(slab, x, y) {
  return slab.triangles.some(triangle => {
    const edges = triangle.map((index, edge) => {
      const [ax, ay] = slab.points[index];
      const [bx, by] = slab.points[triangle[(edge + 1) % 3]];
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    });
    return edges.every(value => value >= 0) || edges.every(value => value <= 0);
  });
}

/** Verifies catalog ownership and the separate canonical physical envelope of each curved piece. */
function verifyCurvedReceivers(manifest, objects, variant) {
  const columns = ["west", "east"].map(side => [
    `courtyard-column-${side}/shaft`, `courtyard-column-${side}/collision`, "circular-pillar",
  ]);
  const corners = ["nw", "ne", "sw", "se"].map(direction => [
    `ground-rounded-${direction}/wall`, `ground-rounded-${direction}/collision`, "curved-wall",
  ]);
  const colliders = new Set(manifest.colliders);
  for (const [visualId, physicalId, item] of [...columns, ...corners]) {
    const label = `${variant} ${visualId}`;
    assert.equal(objects.get(visualId)?.attributes.src, `@standard/concrete/${item}.item.json`, label);
    const rendered = manifest.meshes.filter(mesh => mesh.objectId === visualId && mesh.visible);
    assert.ok(rendered.length > 0 && rendered.every(mesh => !colliders.has(mesh.id)), label);
    const physical = manifest.meshes.find(mesh => mesh.objectId === physicalId && colliders.has(mesh.id));
    assert.equal(physical?.visible, false, `${label} missing a separate invisible collider`);
    for (const axis of [0, 1, 2]) {
      const min = Math.min(...rendered.map(mesh => mesh.bounds[0][axis]));
      const max = Math.max(...rendered.map(mesh => mesh.bounds[1][axis]));
      assert.ok(Math.abs(min - physical.bounds[0][axis]) <= 0.001, `${label} collision minimum`);
      assert.ok(Math.abs(max - physical.bounds[1][axis]) <= 0.001, `${label} collision maximum`);
    }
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

const builtViewer = await viewerHash();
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
    const [game, manifest, collision, published] = await Promise.all([
      readFile(join(path, "game.json"), "utf8").then(JSON.parse),
      readFile(join(path, "manifest.json"), "utf8").then(JSON.parse),
      readFile(join(path, "collision.glb")),
      readFile(join(path, "delivery.json"), "utf8").then(JSON.parse),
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
    verifyCurvedReceivers(manifest, objects, variant);
    const declarations = new Map(manifest.architecture.declarations.map(declaration => [declaration.id, declaration]));
    const floors = new Map(manifest.architecture.floors.map(floor => [floor.id, floor]));
    const coping = floors.get("lightwell-coping");
    const [, opening] = coping.loops;
    assert.deepEqual([
      Math.max(...opening.map(([x]) => x)),
      Math.min(...opening.map(([, y]) => y)),
      Math.max(...opening.map(([, y]) => y)),
    ], [3.30, -5.025, 4.20], `${variant} lightwell crest dimensions`);
    const gallery = floors.get("second-gallery");
    assert.equal(slabCovers(gallery, 0, 6.6), false, `${variant} lower aperture sightline`);
    assert.equal(slabCovers(gallery, 2, 6.6), true, `${variant} side of the gallery behind the aperture`);
    const roof = floors.get("gallery-roof");
    assert.equal(slabCovers(roof, 1.5, 6.3), false, `${variant} offset skylight illuminating the lower aperture`);
    assert.equal(slabCovers(roof, 0, 6.3), true, `${variant} roof over the upper aperture's sightline`);
    for (const slab of [floors.get("first-gallery"), gallery, roof]) {
      for (const side of [-1, 1]) {
        assert.equal(slabCovers(slab, side * 3.34, 0), false, `${variant} ${slab.id} lightwell edge`);
        assert.equal(slabCovers(slab, side * 3.36, 0), true, `${variant} ${slab.id} projecting nose`);
      }
    }
    const windows = [...objects.values()].filter(({ attributes }) =>
      attributes.src === "@sci-fi-industrial/window/courtyard-window.item.json");
    const windowRows = windows.map(({ attributes }) => JSON.parse(attributes.parameters));
    assert.equal(windowRows.length, 10, `${variant} courtyard window runs`);
    for (const [height, bays, count] of [[3.3, 3, 6], [3.13, 11, 2], [2.78, 11, 2]]) {
      assert.equal(windowRows.filter(row => row.width === 0.825 && row.height === height && row.bayCount === bays).length, count,
        `${variant} ${bays}-bay windows at height ${height} m`);
    }
    for (const { id, matrix } of windows) {
      const [, [nx, ny], , [x, y]] = matrix;
      assert.ok(nx * x + ny * y > 0, `${variant} ${id} presents the frame front to the court`);
    }
    for (const side of ["west", "east"]) {
      const middle = objects.get(`${side}-middle-window`).matrix;
      const upper = objects.get(`${side}-upper-window`).matrix;
      assert.deepEqual(middle[3].slice(0, 2), upper[3].slice(0, 2), `${variant} ${side} stacked window anchors`);
      assert.deepEqual(middle.slice(0, 2), upper.slice(0, 2), `${variant} ${side} stacked mullion grid`);
      const benchId = `courtyard-bench-${side}/seat`;
      const [[xx, xy]] = objects.get(benchId).matrix;
      assert.ok(Math.abs(xx) < 1e-9 && Math.abs(Math.abs(xy) - 1) < 1e-9,
        `${variant} ${side} bench runs along its wall`);
      const seat = manifest.meshes.find(mesh => mesh.objectId === benchId && mesh.visible);
      const wallGap = 6.65 - Math.max(...seat.bounds.map(([x]) => Math.abs(x)));
      assert.ok(wallGap > 0.02 && wallGap < 0.15, `${variant} ${side} bench sits next to its pier`);
    }
    const bed = declarations.get("garden-kerb-plan").attributes.points;
    for (const axis of [0, 1]) {
      const coordinates = bed.map(point => point[axis]);
      assert.ok(Math.abs(Math.min(...coordinates) + Math.max(...coordinates)) < 0.05,
        `${variant} garden must stay centered on the courtyard datum`);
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
    const [back, front] = ["tree-a", "tree-b"].map(id => objects.get(id).matrix[3]);
    const [cameraX, cameraY] = overview.target.map((coordinate, axis) => coordinate - overview.position[axis]);
    const [treeX, treeY] = back.map((coordinate, axis) => coordinate - front[axis]);
    assert.ok(treeY > 0 && Math.abs(treeX * cameraY - treeY * cameraX) < 1e-9,
      `${variant} both tree anchors follow the overview axis`);
    const treeHeights = ["tree-a", "tree-b"].map(id => {
      const batches = manifest.batches.filter(batch => batch.objectId === id && batch.visible);
      const height = Math.max(...batches.map(batch => batch.bounds[1][2])) - soilElevation;
      const [minHeight, maxHeight] = id === "tree-a" ? [4.3, 5.5] : [2.6, 4.3];
      assert.ok(height >= minHeight && height <= maxHeight,
        `${variant} ${id} draw bounds must stand ${minHeight}–${maxHeight} m above the soil`);
      return height;
    });
    assert.ok(treeHeights[0] > treeHeights[1], `${variant} the rear crown must clear the front tree`);
    for (const suffix of new Set(Object.values(presets))) {
      await verifyDeliveredVisual(join(path, `scene${suffix}.glb`), suffix ? published.mobileBake : published.bake,
        variant.startsWith("painterly-"));
    }
    entries.set(variant, createHash("sha256").update(await readFile(join(path, "scene.glb"))).digest("hex"));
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
  assert.equal(await viewerHash(), builtViewer, "the built viewer changed while captures were running");
  const report = { renderer: values.renderer, collisionKey: physical?.collisionKey, routes: physical?.routes.length,
    viewerHash: builtViewer, cameraViews: views, entries: Object.fromEntries(entries), views: receipts };
  if (values.compare) await compareRenderers(report);
  await writeFile(join(screenshots, "receipt.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(`Verified ${receipts.length} delivered views and their canonical collision in ${values.renderer}.`);
} finally {
  try { await browser?.close(); }
  finally { studio.kill(); await exited.catch(() => {}); }
}
