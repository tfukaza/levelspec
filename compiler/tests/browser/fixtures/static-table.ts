import * as THREE from "three";
import { availableLod, selectAuthoredLod, selectRepresentationLod } from "../../../adapters/three/src/lodSelection.ts";
import type { GatherDevice } from "../../../adapters/three/src/webgpu/indexGather.ts";
import { ChainMetric, StaticTable, type TableChain, type TableRow, type TableView } from "../../../adapters/three/src/webgpu/staticTable.ts";

declare global { interface Window { staticTable: { run(): Promise<unknown> } } }

const REFERENCE_FOCAL = 1 / Math.tan(35 * Math.PI / 180);
const coverage = Array.from({ length: 5 }, (_, i) => .25 * .4 ** i);
const distances = [0, 25, 60, 140, 320];
const defaultCoverage = Array.from({ length: 9 }, (_, i) => i === 8 ? 0 : .25 * .4 ** i);

/** The camera as the table reads it. */
function viewOf(camera: THREE.PerspectiveCamera, height: number): { view: TableView; frustum: THREE.Frustum } {
  camera.updateMatrixWorld();
  const clip = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(clip);
  const p = camera.projectionMatrix.elements, eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  return { frustum, view: { clip: clip.elements, view: camera.matrixWorldInverse.elements, eye: [eye.x, eye.y, eye.z], height,
    aspect: Math.abs(p[5] / p[0]), perspective: true, near: camera.near,
    distanceScale: height * Math.abs(p[5]) / (1080 * REFERENCE_FOCAL),
    planes: frustum.planes.map(plane => [plane.normal.x, plane.normal.y, plane.normal.z, plane.constant] as const) } };
}

async function read(device: GPUDevice, buffer: GPUBuffer, bytes: number): Promise<Uint32Array> {
  const copy = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, copy, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await copy.mapAsync(GPUMapMode.READ);
  const out = new Uint32Array(copy.getMappedRange().slice(0));
  copy.destroy();
  return out;
}

async function run() {
  const adapter = await navigator.gpu.requestAdapter() ?? await navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
  const device = await adapter!.requestDevice();
  const errors: string[] = [];
  device.addEventListener("uncapturederror", event => errors.push((event as GPUUncapturedErrorEvent).error.message));
  let seed = 7;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  // Material levels are chosen at their own height, as a host's quality bias makes them.
  const kinds = 7, height = 1080, materialHeight = 720;
  // Two pooled sources whose index i holds i, so a gathered index names where it came from.
  const sourceLength = 2 ** 16;
  const sources = [0, 1].map(() => {
    const buffer = device.createBuffer({ size: sourceLength * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, Uint32Array.from({ length: sourceLength }, (_, i) => i));
    return buffer;
  });
  const chains: TableChain[] = [], rows: TableRow[] = [], boxes: THREE.Box3[] = [];
  /** The CPU's choice for each chain, as `DeclaredLods.select` makes it: the level drawn, and the one carried on. */
  const choose: ((camera: THREE.PerspectiveCamera, previous: number) => { requested: number; drawn: number })[] = [];
  const cursor = [0, 0];
  const row = (box: THREE.Box3, chain: number, level: number, second?: number, secondLevel?: number) => {
    const source = rows.length % 2, count = 3 * (1 + Math.floor(random() * 6));
    rows.push({ box: { min: box.min.toArray(), max: box.max.toArray() }, chain, level, first: cursor[source], count,
      base: Math.floor(random() * 1000), kind: Math.floor(random() * kinds), source: sources[source] as never, second, secondLevel });
    cursor[source] += count;
  };
  const randomBox = () => {
    const centre = new THREE.Vector3((random() - .5) * 400, (random() - .5) * 400, random() * 20), size = 1 + random() * 30;
    return new THREE.Box3().setFromCenterAndSize(centre, new THREE.Vector3(size, size * (.3 + random()), size));
  };
  for (let c = 0; c < 400; c++) {
    const box = randomBox(), levels = 1 + Math.floor(random() * 5), shape = c % 3, index = chains.length;
    const range = { min: box.min.toArray(), max: box.max.toArray() };
    boxes.push(box);
    if (shape === 2) {
      // Delivered levels without an authored hint: the default coverage table over source levels the delivery kept,
      // with a quality floor, as `DeclaredLods.select` resolves them.
      const sourceLevels = [0, 2, 5, 6, 8].slice(0, levels), ceiling = c % 4 === 0 ? 2 : 0;
      chains.push({ box: range, metric: ChainMetric.Coverage, values: defaultCoverage, gap: .15,
        levelFor: defaultCoverage.map((_, request) => availableLod(request, levels, sourceLevels)), requestOf: sourceLevels,
        floor: availableLod(ceiling, levels, sourceLevels) });
      choose.push((camera, previous) => {
        const requested = selectRepresentationLod(box, camera, height, levels, previous, undefined, undefined, .15, sourceLevels);
        return { requested, drawn: Math.max(requested, availableLod(ceiling, levels, sourceLevels)) };
      });
    } else {
      const distance = shape === 0, values = (distance ? distances : coverage).slice(0, levels), identity = values.map((_, i) => i);
      chains.push({ box: range, metric: distance ? ChainMetric.CalibratedDistance : ChainMetric.Coverage,
        values, gap: .15, levelFor: identity, requestOf: identity });
      const hint = { kind: distance ? "distance" as const : "coverage" as const, values };
      choose.push((camera, previous) => { const level = selectAuthoredLod(box, camera, height, hint, previous, .15); return { requested: level, drawn: level }; });
    }
    for (let level = 0; level < levels; level++) row(box, index, level);
    if (c % 4 === 1) {
      // A mesh of the first level whose material the camera chooses: one row per material level, each drawn while
      // its node chain shows the first level and its material chain that material.
      const values = coverage.slice(0, 3), identity = [0, 1, 2], hint = { kind: "coverage" as const, values };
      const material = chains.push({ box: { min: box.min.toArray(), max: box.max.toArray() }, metric: ChainMetric.Coverage, values, gap: .15,
        levelFor: identity, requestOf: identity, material: true }) - 1;
      choose.push((camera, previous) => {
        const level = selectAuthoredLod(box, camera, materialHeight, hint, previous, .15); return { requested: level, drawn: level };
      });
      for (const level of identity) row(box, index, 0, material, level);
    }
  }
  for (let r = 0; r < 60; r++) row(randomBox(), -1, 0);
  const table = new StaticTable(device as unknown as GatherDevice, chains, rows, kinds);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, .5, 2000);
  camera.up.set(0, 0, 1);
  const previous = chains.map(() => 0);
  let levelChecks = 0, levelMismatches = 0, gatherChecks = 0;
  const gatherMismatches: string[] = [];
  for (let pose = 0; pose < 48; pose++) {
    const angle = pose / 48 * Math.PI * 2, reach = 40 + 260 * Math.abs(Math.sin(pose * .37));
    camera.position.set(Math.cos(angle) * reach, Math.sin(angle) * reach, 3 + 120 * Math.abs(Math.cos(pose * .21)));
    camera.lookAt(Math.cos(angle * 1.7) * 60, Math.sin(angle * 1.3) * 60, 0);
    const { view, frustum } = viewOf(camera, height);
    const p = camera.projectionMatrix.elements;
    table.run({ ...view, materialHeight, materialDistanceScale: materialHeight * Math.abs(p[5]) / (1080 * REFERENCE_FOCAL) });
    const shown = await read(device, table.shown as unknown as GPUBuffer, chains.length * 4);
    const args = await read(device, table.args as unknown as GPUBuffer, kinds * 20);
    const indices = await read(device, table.indices as unknown as GPUBuffer, Math.max(4, rows.reduce((sum, r) => sum + r.count, 0) * 4));
    // Levels: the CPU's choice from the same previous level. The GPU's choice is carried on, so one difference at
    // a threshold is not counted again in later poses.
    for (let c = 0; c < chains.length; c++) {
      const expected = choose[c](camera, previous[c]);
      levelChecks++;
      if (expected.drawn !== shown[c]) levelMismatches++;
      previous[c] = expected.requested;
    }
    // Gathering: each kind holds exactly the rows its chains show that pass the view, whole, offset to their base.
    const expected = Array.from({ length: kinds }, () => [] as number[]);
    for (const r of rows) {
      const box = new THREE.Box3(new THREE.Vector3(...r.box.min), new THREE.Vector3(...r.box.max));
      if ((r.chain < 0 || shown[r.chain] === r.level) && (r.second === undefined || shown[r.second] === r.secondLevel) && frustum.intersectsBox(box))
        for (let i = 0; i < r.count; i++) expected[r.kind].push(r.first + i + r.base);
    }
    for (let kind = 0; kind < kinds; kind++) {
      gatherChecks++;
      const count = args[kind * 5], base = table.bases[kind];
      const got = Array.from(indices.subarray(base, base + count)).sort((a, b) => a - b);
      const want = expected[kind].sort((a, b) => a - b);
      if (args[kind * 5 + 1] !== 1 || args[kind * 5 + 2] !== base || got.length !== want.length || got.some((v, i) => v !== want[i]))
        gatherMismatches.push(`pose ${pose} kind ${kind}: ${count} gathered, ${want.length} expected`);
    }
  }
  table.dispose();
  const materialLevels = chains.flatMap((chain, c) => chain.material ? [previous[c]] : []);
  return { errors, levelChecks, levelMismatches, gatherChecks, gatherMismatches: gatherMismatches.slice(0, 10),
    materialChains: materialLevels.length, materialLevelsShown: new Set(materialLevels).size,
    shownLevels: previous.reduce((counts, level) => { counts[level] = (counts[level] ?? 0) + 1; return counts; }, {} as Record<number, number>) };
}

window.staticTable = { run };
