import * as THREE from "three/webgpu";
import { installSharedInstancing } from "../../../adapters/three/src/webgpu/sharedInstancing.ts";

declare global { interface Window { sharedInstancing: { run(): Promise<unknown> } } }

// Shader builds, counted where three makes them.
let builds = 0;
const builder = THREE.NodeBuilder.prototype as unknown as { build(...args: unknown[]): unknown };
const build = builder.build;
builder.build = function (...args: unknown[]) { builds++; return build.apply(this, args); };

const WIDTH = 96, HEIGHT = 32;
/** Instances sit on one row, a unit apart, from x = -2 to 2; each draws a quad half a unit wide. */
const column = (x: number) => Math.round((x + 3) / 6 * WIDTH);

function instanced(geometry: THREE.BufferGeometry, material: THREE.Material, xs: number[], colors?: THREE.Color[]) {
  const mesh = new THREE.InstancedMesh(geometry, material, xs.length);
  xs.forEach((x, i) => mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, 0, 0)));
  colors?.forEach((color, i) => mesh.setColorAt(i, color));
  return mesh;
}

window.sharedInstancing = {
  async run() {
    const renderer = new THREE.WebGPURenderer({ antialias: false });
    await renderer.init();
    installSharedInstancing(renderer);
    const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
    const errors: string[] = [];
    device?.addEventListener("uncapturederror", event => errors.push((event as GPUUncapturedErrorEvent).error.message));
    const target = new THREE.RenderTarget(WIDTH, HEIGHT);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0, 0, 0);
    const camera = new THREE.OrthographicCamera(-3, 3, 1, -1, 0, 2);
    camera.position.z = 1;
    const geometry = new THREE.PlaneGeometry(0.5, 0.5);
    const material = new THREE.MeshBasicNodeMaterial({ color: 0xffffff });
    const red = new THREE.Color(1, 0, 0), green = new THREE.Color(0, 1, 0), blue = new THREE.Color(0, 0, 1);
    const draw = async () => {
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT) as Uint8Array;
      const at = (x: number) => [...pixels.subarray(((HEIGHT >> 1) * WIDTH + column(x)) * 4, ((HEIGHT >> 1) * WIDTH + column(x)) * 4 + 3)];
      return Object.fromEntries([-2, -1, 0, 1, 2].map(x => [x, at(x)]));
    };

    const first = instanced(geometry, material, [-2, -1], [red, green]);
    scene.add(first);
    const before = builds;
    const one = await draw();
    const firstBuilds = builds - before;
    // A second instanced mesh of the same shape and material, with its own matrices and colours.
    const second = instanced(geometry, material, [0], [blue]);
    scene.add(second);
    let mark = builds;
    const two = await draw();
    const secondBuilds = builds - mark;
    // Matrices written in place move the instance.
    second.setMatrixAt(0, new THREE.Matrix4().makeTranslation(2, 0, 0));
    second.instanceMatrix.needsUpdate = true;
    const moved = await draw();
    // A mesh given new matrix and colour attributes draws from them.
    second.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(16), 16);
    second.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(3), 3);
    second.setMatrixAt(0, new THREE.Matrix4().makeTranslation(1, 0, 0));
    second.setColorAt(0, green);
    mark = builds;
    const replaced = await draw();
    const replacedBuilds = builds - mark;
    renderer.dispose();
    return { one, two, moved, replaced, firstBuilds, secondBuilds, replacedBuilds, errors };
  },
};
