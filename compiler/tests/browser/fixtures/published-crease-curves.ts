import { DirectionalLight, PerspectiveCamera, Vector3, type Mesh, type Object3D } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { WebGPURenderer } from "three/webgpu";
import { creaseAttribute, preparePublishedMaterialOperations } from "../../../adapters/three/src/lighting/materialOperations.ts";
import { WebGpuDresser } from "../../../adapters/three/src/webgpu/dresser.ts";
import { edgeGlintPatch } from "../../../adapters/three/src/webgpu/edgeGlint.ts";

const WIDTH = 480, HEIGHT = 200, REACH = .2;

/** A supplied, verified device prevents default or physical WebGPU adapter selection. */
async function swiftShader() {
  const adapter = await navigator.gpu?.requestAdapter({ forceFallbackAdapter: true });
  if (!adapter) throw Error("The SwiftShader WebGPU fallback adapter is unavailable.");
  const { vendor, architecture, device, description, isFallbackAdapter } = adapter.info;
  if (!isFallbackAdapter || !/swiftshader/i.test([vendor, architecture, device, description].join(" ")))
    throw Error(`Refusing unverified WebGPU adapter ${JSON.stringify({ vendor, architecture, device, description, isFallbackAdapter })}.`);
  return { device: await adapter.requestDevice({ requiredFeatures: [...adapter.features] }), info: { vendor, architecture, device, description, isFallbackAdapter } };
}

const ramp = (count: number, at: (t: number) => number) => Array.from({ length: count }, (_, i) => at(i / (count - 1)));
const curve = (values: number[]) => ({ signal: "creaseDistance", reach: REACH, values });
const glint = (mask: number[], coverage: number[], distance: number[]) => ({ pbrMetallicRoughness: { baseColorFactor: [.25, .25, .25, 1], metallicFactor: 0, roughnessFactor: .6 },
  extras: { materialSpec: { version: 2, live: [{ id: "edgeGlint", version: 2, stage: "shading-normal", arguments: {
    mask: curve(mask), coverage: curve(coverage), distance: curve(distance), screenWidth: { value: 1.5 }, brightness: { value: 6 },
  } }] } } });

/** Unit squares of two triangles with their own corners. Each corner states its distance to the
 * two square edges its triangle touches; the diagonal is no crease. */
function tiledSquares() {
  const corners = [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]];
  const position = corners.flatMap(([x, y]) => [x, y, 0]);
  const normal = corners.flatMap(() => [0, 0, 1]);
  const crease = corners.flatMap(([x, y], i) => i < 3 ? [y, 1 - x, 1000] : [x, 1 - y, 1000]);
  const bytes = new Uint8Array(new Float32Array([...position, ...normal, ...crease]).buffer);
  const view = (i: number) => ({ buffer: 0, byteOffset: i * 72, byteLength: 72 });
  const vec3 = (bufferView: number, bounds = {}) => ({ bufferView, componentType: 5126, count: 6, type: "VEC3", ...bounds });
  const plain = { POSITION: 0, NORMAL: 1 }, creased = { ...plain, _CREASE: 2 };
  return {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1, 2] }],
    nodes: [{ name: "falling", mesh: 0, translation: [-1.7, -.5, 0] }, { name: "rising", mesh: 1, translation: [-.5, -.5, 0] },
      { name: "plain", mesh: 2, translation: [.7, -.5, 0] }],
    meshes: [{ primitives: [{ attributes: creased, material: 0 }] }, { primitives: [{ attributes: creased, material: 1 }] },
      { primitives: [{ attributes: plain, material: 0 }] }],
    materials: [
      // Strongest on the crease and gone at the reach, as a baked edge reads.
      glint(ramp(16, t => 1 - t), ramp(16, t => 1 - t), ramp(16, t => 40 * t)),
      // Another table length and the opposite trend: only this material's own values explain it.
      glint(ramp(9, t => t), ramp(9, () => 0), ramp(9, t => 40 * t)),
    ],
    accessors: [vec3(0, { min: [0, 0, 0], max: [1, 1, 0] }), vec3(1), vec3(2)],
    bufferViews: [view(0), view(1), view(2)],
    buffers: [{ byteLength: bytes.length, uri: "data:application/octet-stream;base64," + btoa(String.fromCharCode(...bytes)) }],
  };
}

async function run() {
  const adapter = await swiftShader();
  const gltf = await new GLTFLoader().parseAsync(JSON.stringify(tiledSquares()), "");
  const published = await preparePublishedMaterialOperations(gltf);
  const renderer = new WebGPURenderer({ alpha: false, antialias: false, device: adapter.device });
  await renderer.init();
  renderer.setPixelRatio(1);
  renderer.setSize(WIDTH, HEIGHT, false);
  document.body.append(renderer.domElement);
  const scene = gltf.scene;
  // The light arrives along the view, so the glint lobe is open across each square.
  const sun = new DirectionalLight(0xffffff, 1);
  sun.position.set(0, 0, 10);
  scene.add(sun, sun.target);
  const camera = new PerspectiveCamera(3.2, WIDTH / HEIGHT, 1, 100);
  camera.position.set(0, 0, 30);
  camera.lookAt(0, 0, 0);
  const mesh = (name: string) => scene.getObjectByName(name) as Mesh;
  const names = ["falling", "rising", "plain"];
  const sources = names.map(name => mesh(name).material);
  new WebGpuDresser(renderer).add(edgeGlintPatch(published)).dress(scene);
  scene.updateMatrixWorld(true);
  camera.updateMatrixWorld(true);
  await renderer.renderAsync(scene, camera);
  await renderer.renderAsync(scene, camera);
  const pixel = (object: Object3D, x: number, y: number) => {
    const p = object.localToWorld(new Vector3(x, y, 0)).project(camera);
    return [Math.round((p.x + 1) / 2 * WIDTH), Math.round((1 - p.y) / 2 * HEIGHT)];
  };
  return {
    adapter: adapter.info,
    attributes: Object.fromEntries(names.map(name => [name, Object.keys(mesh(name).geometry.attributes).sort()])),
    creaseAttribute,
    sourcesShared: sources[0] === sources[2],
    programs: Object.fromEntries(names.map(name => [name, (mesh(name).material as { customProgramCacheKey(): string }).customProgramCacheKey()])),
    distinctMaterials: new Set(names.map(name => mesh(name).material)).size,
    // Half way up the left edge of each square: on the crease, half the reach in, and the middle.
    samples: Object.fromEntries(names.map(name => [name, {
      edge: pixel(mesh(name), .03, .5), half: pixel(mesh(name), REACH / 2, .5), middle: pixel(mesh(name), .5, .5) }])),
  };
}

Object.assign(window, { publishedCreaseCurves: { run } });
