import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { nativeExecutable } from "../../tools/native-executable.mjs";

const invoke = promisify(execFile);
const root = resolve("generated/pigment-lod-test");
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, "run-"));
const source = join(output, "wall.aml");
const ui = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
await writeFile(source, `<architecture version="1" id="pigment-lod" theme="standard-painterly" validation="premap">
  <material id="concrete" role="wall-concrete" recipe-mapping="metric" recipe-texel-density="36"/>
  <box id="wall" position="-16 0 0" width="32" depth="0.4" height="6" material="concrete"/>
</architecture>`);
const { stdout: plain } = await invoke(nativeExecutable("levelspec-compiler", process.env.RUST_CLI), ["glb", source, "--textures", "png"], {
  encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: 180000, windowsHide: true,
});
const end = 20 + plain.readUInt32LE(12);
const gltf = JSON.parse(plain.subarray(20, end));
const pigments = gltf.materials.flatMap(material => material.extras?.materialSpec?.live ?? []).filter(op => op.id === "pigmentLod");
assert.ok(pigments.length > 0, "The catalog finish must reach the published wall.");
for (const op of pigments) {
  assert.equal(op.version, 2);
  assert.equal(op.stage, "surface-pigment");
  assert.ok(Number.isInteger(op.arguments.edgeDistance.texture), "The crease distance must come from actual wall geometry.");
  const [red, green, blue] = op.arguments.color.components.map(component => component.value);
  assert.ok(red < green && green < blue);
}

function variant(change) {
  const data = structuredClone(gltf);
  for (const material of data.materials) {
    const spec = material.extras?.materialSpec;
    if (spec?.live) spec.live = spec.live.filter(op => op.id !== "pigmentLod" || change(op));
  }
  const bytes = Buffer.from(JSON.stringify(data));
  const json = Buffer.alloc(Math.ceil(bytes.length / 4) * 4, 0x20);
  bytes.copy(json);
  const header = Buffer.from(plain.subarray(0, 20));
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(20 + json.length + plain.length - end, 8);
  return Buffer.concat([header, json, plain.subarray(end)]);
}

const targetHeight = 5.25;
const views = Object.fromEntries([["near", 2.5], ["middle", 10], ["far", 31]].map(([id, distance]) => [id, {
  id, position: [0, -distance, targetHeight], target: [0, 0, targetHeight], fov: 45, frameAspect: 1.5,
}]));
const diagonal = { id: "diagonal", position: [-16, -3, 3], target: [2, 0, 3], fov: 72, frameAspect: 1.5 };
const viewFile = join(output, "views.json");
await Promise.all([
  writeFile(join(output, "painterly.glb"), plain),
  writeFile(join(output, "base.glb"), variant(() => false)),
  writeFile(join(output, "no-stain.glb"), variant(op => {
    op.arguments.edgeStrength.value = 0;
    return true;
  })),
  writeFile(join(output, "flat.glb"), variant(op => {
    op.arguments.middleContrast.value = op.arguments.farContrast.value = 0;
    return true;
  })),
  writeFile(viewFile, JSON.stringify([...Object.values(views), diagonal])),
]);

async function capture(backend, view, material) {
  const image = join(output, `${backend}-${view}-${material}.png`);
  const { stdout } = await invoke(process.execPath, ["tools/capture-still.mjs", join(output, `${material}.glb`), viewFile,
    view, image, "--renderer", backend, "--graphics", "high", "--width", view === diagonal.id ? "960" : "600", "--supersample", "1",
    "--ui", ui, "--ao", "off", "--aa", "none", "--timeout", "45000"], { windowsHide: true, timeout: 60000 });
  assert.equal(JSON.parse(stdout).renderer, backend);
  return PNG.sync.read(await readFile(image));
}

function difference(image, control, [left, top, right, bottom], absolute) {
  let total = 0, count = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const at = (y * image.width + x) * 4;
      const delta = control.data[at + 1] - image.data[at + 1];
      total += absolute ? Math.abs(delta) : delta;
      count++;
    }
  }
  return total / count;
}

/** Compare the same world-space strip measured below the top edge in each view. */
function stripDifference(view, image, control, edgeDistance, { absolute = false, radius = 1 } = {}) {
  const { width, height } = image;
  const { position, fov } = views[view];
  const row = Math.round(height / 2 - (6 - edgeDistance - targetHeight) * height
    / (2 * Math.abs(position[1]) * Math.tan(fov * Math.PI / 360)));
  return difference(image, control, [width / 4, row - radius, width * 3 / 4, row + radius + 1], absolute);
}

const report = {};
const renderer = process.env.RENDER_SMOKE_RENDERER ?? "both";
for (const backend of renderer === "both" ? ["webgl", "webgpu"] : [renderer]) {
  const results = {};
  for (const view of Object.keys(views)) {
    const image = await capture(backend, view, "painterly");
    const noStain = await capture(backend, view, "no-stain");
    const narrowAndWide = [0.06, 0.30, 0.85].map(edge => stripDifference(view, image, noStain, edge));
    const control = await capture(backend, view, view === "near" ? "base" : "flat");
    const tone = stripDifference(view, view === "near" ? noStain : image, control, 1.5, { absolute: true, radius: 5 });
    results[view] = { edge: narrowAndWide, tone };
  }
  report[backend] = results;
  const { near, middle, far } = results;
  const context = `${backend}: ${JSON.stringify(results)}`;
  // WebGL draws plain PBR: the pigment stain is a live operation, so no pattern appears there.
  if (backend === "webgl") {
    assert.ok([near, middle, far].every(({ tone }) => tone < .25), `webgl draws the plain material without pigment patterns. ${context}`);
    continue;
  }
  assert.ok(near.tone < .25 && middle.tone > .6 && far.tone > .6, `The close color is retained and two broad patterns are visible. ${context}`);
  assert.ok(near.edge[0] > 1 && near.edge[1] < .5, `The close stain is narrow. ${context}`);
  assert.ok(middle.edge[1] > 1 && middle.edge[2] < .5, `The middle stain extends beyond the close band. ${context}`);
  assert.ok(far.edge[2] > 1, `The far stain reaches substantially farther. ${context}`);
  const continuous = await capture(backend, diagonal.id, "painterly");
  const closeOnly = await capture(backend, diagonal.id, "base");
  // Both rectangles are at mid-height on the same wall and contain no geometry edges.
  const front = difference(continuous, closeOnly, [40, 285, 95, 350], true);
  const back = difference(continuous, closeOnly, [470, 285, 495, 350], true);
  results.diagonal = { front, back };
  assert.ok(front < .35 && back > 1.35, `${backend} must blend within one wall. ${JSON.stringify(results.diagonal)}`);
}
await writeFile(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ output, ...report }));
