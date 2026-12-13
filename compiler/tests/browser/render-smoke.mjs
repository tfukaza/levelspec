import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { parseArgs, promisify } from "node:util";
import { PNG } from "pngjs";
import { DataUtils } from "three";
import { libraryPath } from "../../tools/libraries.mjs";
import { nativeExecutable, studioExecutable } from "../../tools/native-executable.mjs";
import { Mesh, writeGlb } from "../studio/test-scene/geometry.mjs";

const { values } = parseArgs({ options: {
  renderer: { type: "string", default: process.env.RENDER_SMOKE_RENDERER ?? "webgl" },
  receivers: { type: "string", default: "hybrid" },
  "bake-only": { type: "boolean" },
  regional: { type: "boolean" },
} });
assert.ok(["webgl", "webgpu", "both"].includes(values.renderer), "Choose webgl, webgpu, or both.");
assert.ok(["all", "hybrid"].includes(values.receivers), "Choose all or hybrid receivers.");
const hybrid = values.receivers === "hybrid";
const cli = nativeExecutable("levelspec-compiler", process.env.RUST_CLI);
const studio = studioExecutable();
const ui = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
for (const file of values["bake-only"] ? [cli] : [cli, studio, join(ui, "native.html")]) {
  await access(file).catch(() => { throw Error(`Render smoke needs ${file}. See the build commands in docs/TESTING.md.`); });
}

const invoke = promisify(execFile);
const started = performance.now();
const root = resolve("generated/render-smoke");
await mkdir(root, { recursive: true });
const out = await mkdtemp(join(root, "run-"));
const source = join(out, "scene.aml");
const scene = join(out, "scene.glb");
const rig = JSON.parse(await readFile(libraryPath("@standard/rigs/day.lighting.json"), "utf8"));
rig.indirectLighting = { probeSamples: 16 };
const profile = { version: 1, rig: "./rig.lighting.json", effects: ["@standard/effects/contact-ao.lighting.ts"],
  bake: { globalIllumination: "hybrid", pageSize: 128, probeSpacing: 1, reflections: "on", reflectionResolution: 32,
    bounces: 1, maxSamples: 16, targetError: 0.12 } };
if (values.regional) profile.volumes = [
  { id: "threshold", kind: "irradiance", bounds: { min: [1.1, 1.0, -0.1], max: [2, 1.9, 1.0] },
    spacing: 0.25, priority: 1, blend: 0.15 },
  { id: "shelter", kind: "interior", bounds: { min: [0.55, 0.15, -0.1], max: [1.1, 0.98, 0.6] } },
];
const aml = (await readFile(new URL("../studio/test-scene/quick.aml", import.meta.url), "utf8"))
  .replace('lighting-profile="@standard/photographic-day.lighting.ts"', 'lighting-profile="./test.lighting.ts"')
  .replace("</architecture>", `
  <material id="awning-concrete" recipe="@standard/concrete/painterly.material.ts" recipe-mapping="metric"
            recipe-parameters='{"edgeWidth":0.024,"edgeWidthVariation":0,"edgeScreenWidth":1.95}'/>
  <box id="receiver-awning" position="0.60 0.10 0.65" width="0.65" depth="0.88" height="0.12"
       material="awning-concrete" collidable="false"/>
  <visual-mesh id="receiver-sun" src="receiver.glb" position="1.55 0.75 0.025" material="drain-metal"/>
  <visual-mesh id="receiver-shade" src="receiver.glb" position="0.55 1.1 0.025" material="drain-metal"/>
  <visual-mesh id="receiver-movable" src="receiver.glb" position="1.63 1.46 0.025" material="drain-metal" dynamic="true"/>
</architecture>`);

// A simplified drain from the test room. The box faces have independent vertices,
// so their authored UV charts meet at seams before this GLB reaches the importer.
const drain = new Mesh("drain", [0.35, 0.35, 0.36]);
for (const x of [-0.075, -0.0375, 0, 0.0375, 0.075]) {
  drain.box([x - 0.008, -0.085, 0.004], [x + 0.008, 0.085, 0.018]);
}
for (const y of [-0.085, 0.085]) drain.box([-0.09, y - 0.008, 0.004], [0.09, y + 0.008, 0.018]);
drain.uvs = [];
for (let vertex = 0; vertex < drain.positions.length; vertex += 3) {
  const [x, y, z] = drain.positions.slice(vertex, vertex + 3);
  if (drain.normals[vertex + 2]) drain.uvs.push(x, y);
  else if (drain.normals[vertex + 1]) drain.uvs.push(x, z);
  else drain.uvs.push(y, z);
}
const receiver = new Mesh("receiver", [0.35, 0.35, 0.36]);
receiver.quad([-0.18, -0.18, 0], [0.18, -0.18, 0], [0.18, 0.18, 0], [-0.18, 0.18, 0], [0, 0, 1]);
receiver.uvs = [0, 0, 1, 0, 1, 1, 0, 1];
const views = [{ id: "overview", position: [2.65, -1.85, 1.85], target: [0.86, 1.01, 0.43], fov: 52, frameAspect: 1.4 }];
await Promise.all([
  writeFile(source, aml),
  writeFile(join(out, "drain.glb"), writeGlb([drain], "Test scene drain")),
  writeFile(join(out, "receiver.glb"), writeGlb([receiver], "Lightmap receiver")),
  writeFile(join(out, "views.json"), JSON.stringify(views)),
  writeFile(join(out, "rig.lighting.json"), JSON.stringify(rig)),
  writeFile(join(out, "test.lighting.ts"),
    `import { defineLighting } from "@superspec/lighting/v1";\nexport default defineLighting(${JSON.stringify(profile)});\n`),
]);

const baking = performance.now();
const { stdout } = await invoke(cli, ["bake", source, "--out", out, "--json",
  ...(hybrid ? [] : ["--receivers", values.receivers])], { timeout: 45000, windowsHide: true })
  .catch(error => { throw Error(error.stdout?.trim() || error.stderr?.trim() || error.message); });
const bakedMs = Math.round(performance.now() - baking);
const { success, report } = JSON.parse(stdout);
assert.equal(success, true);
const pageReports = report.lightmapPages;
assert.ok(pageReports.length && pageReports.every(page => page.width <= 128 && page.height <= 128));
assert.ok(pageReports.reduce((pixels, page) => pixels + page.validTexels, 0) > 100);
if (values.regional) {
  assert.equal(report.probeRegions.length, 3);
  assert.deepEqual(report.probeRegions.map(region => region.spacing), [0.25, 0.25, 1]);
} else {
  assert.equal(report.probes.spacing, 1);
  assert.ok(report.probes.dimensions.every(size => size >= 2 && size <= 8));
}
assert.equal(report.reflections.width, 32);
assert.equal(report.reflections.count, 1);
const probeCount = report.probes?.count ?? report.probeRegions.reduce((total, region) => total + region.count, 0);
assert.deepEqual(report.stages, { lightmapPages: pageReports.length, irradianceProbes: probeCount,
  ...(values.regional ? { irradianceRegions: 3 } : {}),
  reflectionProbes: 1, bakedSkyVisibility: true, screenSpaceAmbientOcclusion: true });
const bytes = await readFile(scene);
assert.equal(bytes.toString("ascii", 0, 4), "glTF");
assert.ok(bytes.length < 2 * 1024 * 1024, "The render smoke asset must stay compact.");
const jsonEnd = 20 + bytes.readUInt32LE(12);
const gltf = JSON.parse(bytes.subarray(20, jsonEnd));
assert.equal(gltf.scenes[gltf.scene].extras.worldSpecRender.style.occlusion.applyWhenBaked, true);
const { lightmapPages: pages, probes, probeRegions, reflections } = gltf.scenes[gltf.scene].extras.superspec.lighting;
const dimensions = page => [page.width, page.height];
assert.deepEqual(pages.map(dimensions), pageReports.map(dimensions));
const volumes = values.regional ? probeRegions.map(region => region.volume) : [probes];
assert.deepEqual(volumes.map(volume => volume.dimensions),
  (values.regional ? report.probeRegions : [report.probes]).map(volume => volume.dimensions));
assert.ok(volumes.every(volume => volume.version === 1 && volume.encoding === "sky-bounce-rgba16f"));
for (const index of [...pages.flatMap(page => [page.transport, page.chroma, page.sky, page.shadow]), ...volumes.map(volume => volume.bufferView)]) {
  assert.ok(gltf.bufferViews[index]?.byteLength > 0, "A baked lighting resource is missing from the GLB.");
}
const pageIds = new Set(pages.map(page => page.id));
const lightmapPlanes = new Map();
for (const page of pages) {
  const transport = gltf.bufferViews[page.transport], shadow = gltf.bufferViews[page.shadow];
  const terrain = gltf.buffers[transport.buffer];
  assert.match(terrain.uri, /^lightmap-[a-f0-9]{64}\.bin$/);
  assert.equal(page.transportFormat, "split-luma-chroma");
  assert.equal(page.filterPadding, 4);
  const chromaTexels = Math.ceil(page.width / 2) * Math.ceil(page.height / 2);
  // Every bake stores its raw planes compressed. Each plane restores to its texel count.
  assert.equal(page.encoding, "gzip");
  const stored = await readFile(join(out, terrain.uri));
  const plane = index => {
    const view = gltf.bufferViews[index], start = view.byteOffset ?? 0;
    return gunzipSync(stored.subarray(start, start + view.byteLength));
  };
  const luma = plane(page.transport), sun = plane(page.shadow);
  assert.equal(plane(page.chroma).length, chromaTexels * 2);
  assert.equal(luma.length + plane(page.sky).length + sun.length, page.width * page.height * 4);
  assert.equal(transport.buffer, shadow.buffer);
  lightmapPlanes.set(page.id, { page, resource: Buffer.concat([luma, sun]), lumaOffset: 0, shadowOffset: luma.length });
}
assert.equal(reflections.width, report.reflections.width);
assert.equal(reflections.probes.length, report.reflections.count);
const seen = new Set();
const receiverLight = new Map();
let triangles = 0;
const expected = ["tile-floor", "concrete-back", "concrete-return", "tile-wainscot", "round-pillar",
  "drain-import", "receiver-awning", "receiver-sun", "receiver-shade", "receiver-movable"];
const bin = bytes.subarray(jsonEnd + 8);

function readAccessor(id) {
  const { bufferView, byteOffset = 0, componentType, count, type } = gltf.accessors[id];
  const view = gltf.bufferViews[bufferView];
  const [size, read] = { 5123: [2, "readUInt16LE"], 5125: [4, "readUInt32LE"], 5126: [4, "readFloatLE"] }[componentType];
  const width = type === "VEC2" ? 2 : 1;
  const start = (view.byteOffset ?? 0) + byteOffset;
  return Array.from({ length: count }, (_, index) => Array.from({ length: width }, (_, lane) =>
    bin[read](start + index * (view.byteStride ?? size * width) + lane * size)));
}

// The lightmap planner assigns detached distance variants to the probe volume.
const distantNodes = new Set();
function collectDistant(index) {
  if (distantNodes.has(index)) return;
  distantNodes.add(index);
  for (const child of gltf.nodes[index].children ?? []) collectDistant(child);
}
for (const node of gltf.nodes) {
  for (const index of node.extensions?.MSFT_lod?.ids ?? []) collectDistant(index);
}
for (const [index, node] of gltf.nodes.entries()) {
  const name = expected.find(id => node.extras?.objectId === id || node.name === id || node.name?.startsWith(`${id}/`));
  if (!name || node.mesh === undefined) continue;
  seen.add(name);
  for (const { attributes, indices, material, extras } of gltf.meshes[node.mesh].primitives) {
    assert.ok(attributes.TEXCOORD_0 !== undefined, `${node.name} is missing surface UVs.`);
    if (name === "receiver-awning") {
      const gleam = gltf.materials[material].extras?.materialSpec?.live.find(operation => operation.id === "edgeGlint");
      assert.equal(gleam?.arguments.screenWidth?.value, 1.95, "The render smoke must compile a screen-width gleam.");
    }
    const charted = name !== "receiver-movable" && !distantNodes.has(index);
    assert.equal(attributes.TEXCOORD_1 !== undefined, charted, `${node.name} has the wrong lighting receiver.`);
    if (charted) assert.ok(pageIds.has(extras?.superspecLightmapPage));
    if (name === "tile-floor") {
      const finish = gltf.materials[material];
      assert.ok(finish.pbrMetallicRoughness.baseColorTexture && finish.normalTexture, "The floor lost its baked tile maps.");
    }
    const uv = readAccessor(attributes.TEXCOORD_0);
    const corners = indices === undefined ? uv.map((_, index) => index) : readAccessor(indices).flat();
    if (name === "receiver-sun" || name === "receiver-shade") {
      const { page, resource, lumaOffset, shadowOffset } = lightmapPlanes.get(extras.superspecLightmapPage);
      const lightUv = readAccessor(attributes._SUPERSPEC_LIGHT_UV);
      const samples = receiverLight.get(name) ?? [];
      for (let i = 0; i < corners.length; i += 3) {
        const face = corners.slice(i, i + 3);
        const [u, v] = [0, 1].map(axis => face.reduce((sum, index) => sum + lightUv[index][axis], 0) / 3);
        const texel = Math.floor(v * page.height) * page.width + Math.floor(u * page.width);
        samples.push({
          sun: resource[shadowOffset + texel],
          indirect: DataUtils.fromHalfFloat(resource.readUInt16LE(lumaOffset + texel * 2)),
        });
      }
      receiverLight.set(name, samples);
    }
    triangles += corners.length / 3;
    for (let i = 0; i < corners.length; i += 3) {
      const [a, b, c] = corners.slice(i, i + 3).map(index => uv[index]);
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      assert.ok(Number.isFinite(area) && area !== 0, `${node.name} has a collapsed UV triangle.`);
    }
  }
}
assert.deepEqual([...seen].sort(), expected.sort());
assert.ok(triangles <= 600, "The render smoke geometry must stay compact.");
// The identical fixed geometry resolves both kinds of light separately at each placed surface.
const open = receiverLight.get("receiver-sun"), covered = receiverLight.get("receiver-shade");
assert.equal(open.length, 2);
assert.equal(covered.length, 2);
assert.ok(open.every(sample => sample.sun > 240), "The prop in the open should see the sun.");
assert.ok(covered.every(sample => sample.sun < 16), "The awning should block sun on the second prop.");
assert.ok(covered.every(sample => sample.indirect > 0 && open.every(other => sample.indirect < other.indirect)),
  "The covered placement should receive less indirect light.");

const timings = {};
const renderers = values["bake-only"] ? [] : values.renderer === "both" ? ["webgl", "webgpu"] : [values.renderer];
for (const renderer of renderers) {
  const screenshot = join(out, `${renderer}.png`);
  const rendering = performance.now();
  await invoke(process.execPath, ["tools/capture-still.mjs", scene, join(out, "views.json"), "overview", screenshot,
    "--renderer", renderer, "--ui", ui, "--width", "384", "--supersample", "1", "--timeout", "30000"], {
    env: { ...process.env, STUDIO_CLI: studio }, windowsHide: true,
  });
  timings[renderer] = Math.round(performance.now() - rendering);
  const frame = PNG.sync.read(await readFile(screenshot));
  const brightness = new Set();
  let greenTiles = 0;
  for (let i = 0; i < frame.data.length; i += 64) {
    const [r, g, b] = frame.data.subarray(i, i + 3);
    brightness.add(Math.round((r + g + b) / 24));
    if (g >= r + 8 && g >= b + 2) greenTiles++;
  }
  assert.ok(brightness.size >= 12, `${renderer} produced a nearly uniform image.`);
  assert.ok(greenTiles >= 30, `${renderer} failed to draw the green wall tiles.`);

  const crt = join(out, `${renderer}-crt.png`);
  await invoke(process.execPath, ["tools/capture-still.mjs", scene, join(out, "views.json"), "overview", crt,
    "--renderer", renderer, "--ui", ui, "--width", "384", "--supersample", "1", "--timeout", "30000",
    "--aa", "smooth", "--crt", "1"], { env: { ...process.env, STUDIO_CLI: studio }, windowsHide: true });
  const treated = PNG.sync.read(await readFile(crt));
  assert.deepEqual(dimensions(treated), dimensions(frame));
  assert.deepEqual([...treated.data.subarray(0, 3)], [0, 0, 0], `${renderer} removed the CRT mask.`);
  let adjusted = 0, visible = 0;
  for (let y = frame.height >> 2; y < frame.height * .75; y++) {
    for (let x = frame.width >> 2; x < frame.width * .75; x++) {
      const i = (y * frame.width + x) * 4;
      if (Math.abs(treated.data[i + 1] - frame.data[i + 1]) >= 5) adjusted++;
      if (treated.data[i + 1] > 35) visible++;
    }
  }
  assert.ok(adjusted > 1000 && visible > 1000, `${renderer} failed to apply CRT to the visible scene.`);
}
const receipt = { bakedMs, renderMs: timings, totalMs: Math.round(performance.now() - started), bytes: bytes.length, triangles,
  lightmap: pages.map(dimensions), probes: volumes.map(volume => volume.dimensions), receivers: [...seen].sort() };
await writeFile(join(out, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify({ out, ...receipt }));
