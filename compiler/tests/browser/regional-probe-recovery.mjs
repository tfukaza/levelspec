import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { PNG } from "pngjs";
import { DataUtils } from "three";
import { Mesh, writeGlb } from "../studio/test-scene/geometry.mjs";

const run = promisify(execFile);
const gallery = resolve("generated/render-smoke");
await mkdir(gallery, { recursive: true });
const out = await mkdtemp(join(gallery, "interior-probes-"));
const width = 600, height = 250, fov = 22, cameraDistance = 8;
const camera = { id: "front", position: [0, -cameraDistance, 0.55], target: [0, 0, 0.55], fov };
const scene = join(out, "scene.glb"), views = join(out, "views.json");

// Probe-only receivers share one small view. The two right panels stand alongside
// a thin partition, each in a different compartment and both inside the bright exterior grid.
const referenceWhite = [0.8, 0.8, 0.8];
const panel = (name, x, span) => {
  const mesh = new Mesh(name, referenceWhite);
  mesh.quad([x - span, 0, 0.15], [x + span, 0, 0.15], [x + span, 0, 0.95], [x - span, 0, 0.95], [0, -1, 0]);
  return mesh;
};
const partition = new Mesh("partition", [0.25, 0.25, 0.25]);
partition.box([1.97, -0.48, 0], [2.03, 0.35, 1.12]);
const meshes = [panel("movable-receiver", -3, 0.46), panel("missing-probes", -1, 0.4),
  panel("dark-room", 1, 0.4), panel("bright-room", 3, 0.4), partition];

function lighting(document, addBufferView) {
  function region(minX, maxX, firstX, samples, interior = true) {
    const words = new Uint16Array(samples.length * 6 * 8);
    for (let lobe = 0; lobe < 6; lobe++) for (const [index, sample] of samples.entries()) {
      const { sky, bounce, clearance } = sample;
      const values = [...sky, 0, ...bounce, clearance[lobe]];
      words.set(values.map(DataUtils.toHalfFloat), (lobe * samples.length + index) * 8);
    }
    return { min: [minX, -0.79, 0.05], max: [maxX, 0.19, 1.05], priority: 0, blend: 0, interior,
      volume: { version: 1, encoding: "sky-bounce-rgba16f", origin: [firstX, -0.30, 0.55],
        dimensions: [samples.length, 1, 1], spacing: 1, bufferView: addBufferView(words) } };
  }
  const full = Array(6).fill(1);
  const dark = { sky: [0, 0, 0], bounce: [0, 0, 0], clearance: full };
  const bright = { sky: [0, 1.5, 1.5], bounce: [0.12, 0.8, 0.4], clearance: full };
  const local = { sky: bright.sky, bounce: [0.85, 0.15, 0.06] };
  const left = { ...local, clearance: [0.155, ...full.slice(1)] };
  // The right probe lies inside a join. Its valid but dark lobe should not swamp the room bounce.
  const right = { ...dark, clearance: [1, 0.2, 1, 0.01, 1, 1] };
  const invalid = { ...bright, clearance: Array(6).fill(-1) };
  const probeRegions = [region(-3.48, -2.52, -3.5, [left, right]), region(-1.49, -0.51, -1, [invalid]),
    region(0.5, 1.97, 1, [dark, dark]), region(2.03, 3.49, 2, [bright, bright]),
    region(-3.6, 3.6, -3.5, Array(8).fill(bright), false)];
  document.scenes[0].extras = { worldSpec: true, superspec: { lighting: { version: 1, probeRegions } } };
  document.extras = { superspec: { lighting: { version: 1, lights: [], ambient: { intensity: 0 },
    environment: { intensity: 0 }, sky: { kind: "gradient", intensity: 0 } } } };
}

await Promise.all([writeFile(views, JSON.stringify([camera])),
  writeFile(scene, writeGlb(meshes, "Interior probe coverage", lighting))]);

const pixelsPerMetre = height / (2 * cameraDistance * Math.tan(fov * Math.PI / 360));
const ui = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
for (const backend of ["webgl", "webgpu"]) {
  const screenshot = join(out, `${backend}.png`);
  await run(process.execPath, ["tools/capture-still.mjs", scene, views, camera.id, screenshot,
    "--renderer", backend, "--ui", ui, "--width", String(width), "--height", String(height),
    "--supersample", "1", "--ao", "off", "--aa", "none", "--timeout", "30000"], { windowsHide: true });
  const png = PNG.sync.read(await readFile(screenshot));
  const pixel = x => {
    const i = 4 * (Math.floor(height / 2) * width + x);
    return [...png.data.subarray(i, i + 3)];
  };
  const sample = x => pixel(Math.floor(width / 2 + x * pixelsPerMetre));
  const recovered = sample(-3), covered = sample(-3.41), absent = sample(-1), dark = sample(1), bright = sample(3);
  assert.ok(recovered[0] > 90 && recovered[0] > recovered[1] + 40, `${backend} recovery should use only room bounce (${recovered}).`);
  const besideJoin = sample(-2.75);
  assert.ok(Math.abs(besideJoin[0] - recovered[0]) < 10, `${backend} the probe inside the join darkened the recovery (${besideJoin}).`);
  assert.ok(covered[1] > 130 && covered[1] > recovered[1] + 60, `${backend} covered probes should retain their directional sky (${covered}).`);
  assert.ok(Math.max(...absent, ...dark) < 10, `${backend} bright neighbors reached the dark room or the empty grid (${dark}, ${absent}).`);
  assert.ok(bright[1] > 130, `${backend} the other side of the divider should remain bright (${bright}).`);
  // A receiver passing the clearance boundary keeps some light throughout the transition.
  const first = Math.floor(width / 2 - 3.40 * pixelsPerMetre);
  const last = Math.floor(width / 2 - 3.29 * pixelsPerMetre);
  const transition = Array.from({ length: last - first + 1 }, (_, index) => pixel(first + index));
  assert.ok(transition.every(([red]) => red > 90), `${backend} the receiver darkened to a band (${transition}).`);
  assert.ok(transition.slice(1).every((value, index) => Math.abs(value[1] - transition[index][1]) < 105),
    `${backend} the receiver jumped at the clearance boundary (${transition}).`);
}
console.log(`Regional probe recovery passed on WebGL and WebGPU. Captures are in ${out}`);
