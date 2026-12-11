import * as THREE from "three";
import { MeshBasicNodeMaterial, WebGPURenderer, type Node } from "three/webgpu";
import { cameraProjectionMatrixInverse, getViewPosition, screenUV, select, texture, vec4 } from "three/tsl";
import { WaterDepth } from "../../../adapters/three/src/webgpu/waterDepth.ts";
import { WebGpuPost } from "../../../adapters/three/src/core/post.webgpu.ts";
import { opaqueDepthPassCounters } from "../../../adapters/three/src/core/opaqueDepth.ts";

const requireResult = (condition: boolean, message: string) => { if (!condition) throw Error(message); };

async function viewportDepth(reversedDepthBuffer: boolean) {
  const renderer = new WebGPURenderer({ reversedDepthBuffer, samples: 0 });
  await renderer.init();
  renderer.setSize(32, 32);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 20);
  camera.position.z = 5;
  const scene = new THREE.Scene();
  const bed = new THREE.Mesh(new THREE.PlaneGeometry(2, 4), new THREE.MeshBasicMaterial());
  bed.position.set(-1, 0, -2);
  scene.add(bed);
  const depth = new WaterDepth();
  requireResult(!depth.capture(renderer, scene, camera), "An opaque-only scene must not draw water depth.");
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, toneMapped: false });
  const raw = texture(depth.texture(material)).sample(screenUV).r;
  const hit = reversedDepthBuffer ? raw.greaterThan(0) : raw.lessThan(1);
  const point = getViewPosition(screenUV, raw, cameraProjectionMatrixInverse) as unknown as Node<"vec3">;
  material.fragmentNode = select(hit, vec4(point.z.add(5).negate().div(4), 1, 0, 1), vec4(0, 0, 1, 1));
  const water = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), material);
  scene.add(water);
  const graph = new WebGpuPost(renderer, scene, camera, 1);
  graph.use({ name: "view-color-and-depth", hdr: (color, view) =>
    vec4(color.rgb.mul(.999).add(view.getTextureNode("depth").r.mul(.001)), color.a) });
  const destination = () => {
    const target = new THREE.RenderTarget(64, 64, { depthBuffer: false });
    target.viewport.set(16, 16, 32, 32);
    target.scissor.set(18, 18, 28, 28);
    target.scissorTest = true;
    return target;
  };
  const first = destination(), second = destination();
  let mainViews = 0;
  scene.onBeforeRender = () => { mainViews++; };
  const render = (output: THREE.RenderTarget) => {
    renderer.setRenderTarget(output);
    renderer.setScissorTest(true);
    requireResult(depth.capture(renderer, scene, camera), "The opaque bed must be captured.");
    const counters = opaqueDepthPassCounters(renderer);
    requireResult(counters.opaqueDepthPasses === 1 && counters.opaqueDepthDraws === 1, "Water needs a single opaque draw.");
    graph.render(true);
    return counters;
  };
  const pixels = async (target: THREE.RenderTarget) => {
    const data = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 64, 64);
    const read = (x: number, y: number) => Array.from(data.slice((y * 64 + x) * 4, (y * 64 + x + 1) * 4));
    return { bed: read(24, 32), empty: read(40, 32), scissored: read(2, 2) };
  };
  try {
    const counters = render(first);
    bed.position.z = -.75;
    // The caller renders twice before yielding to another animation frame.
    render(second);
    requireResult(mainViews === 2, `Expected exactly one scene draw per render, received ${mainViews}.`);
    const far = await pixels(first), near = await pixels(second);
    const encoded = (metres: number) => Math.round(255 * (1.055 * Math.pow(metres / 4, 1 / 2.4) - .055));
    requireResult(Math.abs(far.bed[0] - encoded(2)) <= 2 && Math.abs(near.bed[0] - encoded(.75)) <= 2,
      `Expected the bed depth to follow its position on both draws. ${JSON.stringify({ far, near })}`);
    requireResult([far, near].every(({ empty, scissored }) => empty[2] === 255 && scissored.every(x => x === 0)),
      "A clear depth pixel and the scissored area must stay distinguishable.");
    water.removeFromParent();
    material.dispose();
    requireResult(!depth.capture(renderer, scene, camera) && opaqueDepthPassCounters(renderer).opaqueDepthPasses === 0,
      "Removing the last receiver must leave no depth pass.");
    return { reversedDepthBuffer, counters, far, near };
  } finally {
    graph.dispose();
    depth.dispose();
    water.geometry.dispose();
    material.dispose();
    bed.geometry.dispose();
    bed.material.dispose();
    first.dispose();
    second.dispose();
    renderer.dispose();
  }
}

export async function checkWaterDepthWebGpu() {
  return [await viewportDepth(false), await viewportDepth(true)];
}
