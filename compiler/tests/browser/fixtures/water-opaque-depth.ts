import * as THREE from "three";
import { AmbientOcclusion } from "../../../adapters/three/src/core/ambientOcclusion.webgl.ts";
import { opaqueDepthPassCounters } from "../../../adapters/three/src/core/opaqueDepth.ts";
import { WebGlOpaqueDepth, registerOpaqueDepthReceiver, type WebGlOpaqueDepthUniforms } from "../../../adapters/three/src/core/opaqueDepth.webgl.ts";
import { defaultLighting } from "../../../adapters/three/src/lighting/record.ts";
import { SceneLighting } from "../../../adapters/three/src/lighting/scene.webgl.ts";
import { resolveRenderDiagnostics } from "../../../adapters/three/src/renderDiagnostics.ts";
import { WorldSpecRenderPass } from "../../../adapters/three/src/renderPass.ts";
import { defaultStyle, withPasses } from "../../../adapters/three/src/style.ts";
import { checkWaterDepthWebGpu } from "./water-opaque-depth-webgpu.ts";

const requireResult = (condition: boolean, message: string) => { if (!condition) throw Error(message); };
const depthUniforms = (): WebGlOpaqueDepthUniforms => ({ texture: { value: null }, viewport: { value: new THREE.Vector4() },
  projectionInverse: { value: new THREE.Matrix4() }, available: { value: 0 }, reversed: { value: 0 } });

function linearColor() {
  const renderer = new THREE.WebGLRenderer({ antialias: false });
  renderer.setSize(48, 48);
  const gl = renderer.getContext();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, 1, .1, 20);
  camera.position.z = 5;
  const plane = new THREE.PlaneGeometry(4, 4);
  const bed = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: new THREE.Color(.45, .45, .45) }));
  bed.position.z = -1.35;
  const transmission = Math.pow(.35, 1.35);
  const water = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: 0x000000, opacity: 1 - transmission, transparent: true, depthWrite: false }));
  scene.add(bed, water);
  let active = true;
  registerOpaqueDepthReceiver(water.material, depthUniforms(), () => active);

  const query = new URLSearchParams("bloom=off&ao=off&outline=off&aa=off&edgeblur=off");
  const style = withPasses(defaultStyle(), { occlusion: false, contours: false, outline: false, edgeLight: false, shop: false, bloom: false });
  const ordinary = new SceneLighting(renderer, scene, camera, query);
  const lighting = defaultLighting();
  lighting.environment.source = "none";
  ordinary.set(lighting, style);
  renderer.toneMapping = THREE.NoToneMapping;
  const diagnostics = resolveRenderDiagnostics(undefined, query);
  const world = new WorldSpecRenderPass({ style, diagnostics, outlines: false });
  const red = new Uint8Array(4);
  const sample = () => { gl.readPixels(24, 24, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, red); return red[0]; };
  const expected = Math.round(255 * (1.055 * Math.pow(.45 * transmission, 1 / 2.4) - .055));
  ordinary.render(0);
  const ordinaryRed = sample();
  requireResult(opaqueDepthPassCounters(renderer).opaqueDepthPasses === 1, "ordinary linear transparency pass");
  requireResult(Math.abs(ordinaryRed - expected) <= 1, `ordinary linear color ${ordinaryRed}, expected ${expected}`);
  world.render(renderer, scene, camera, ordinary.sun, null, false);
  const publishedRed = sample();
  requireResult(opaqueDepthPassCounters(renderer).opaqueDepthPasses === 1, "published linear transparency pass");
  requireResult(Math.abs(publishedRed - expected) <= 1, `published linear color ${publishedRed}, expected ${expected}`);
  active = false;
  ordinary.render(0);
  const ordinaryDisabledRed = sample();
  requireResult(opaqueDepthPassCounters(renderer).opaqueDepthPasses === 0 && ordinaryDisabledRed < expected - 5,
    `legacy canvas route after disabling optics ${ordinaryDisabledRed}`);
  ordinary.dispose();
  world.dispose();
  bed.material.dispose();
  water.material.dispose();
  plane.dispose();
  renderer.dispose();
  return { ordinaryRed, publishedRed, ordinaryDisabledRed, expected };
}

const test = () => {
  const renderer = new THREE.WebGLRenderer({ antialias: false, stencil: true });
  renderer.setPixelRatio(2);
  renderer.setSize(48, 48);
  const output = new THREE.WebGLRenderTarget(96, 96, { stencilBuffer: true });
  output.viewport.set(13, 9, 64, 64);
  const main = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, .1, 20);
  camera.position.z = 5;
  const depth = new WebGlOpaqueDepth();
  const readPoints = [{ x: -1.4, y: 0 }, { x: -.6, y: 0 }, { x: .6, y: 0 }, { x: 1.4, y: 0 }, { x: -1.4, y: -1.2 }, { x: .6, y: -1.2 }];
  const add = (x: number, y: number, z: number, mat = new THREE.MeshBasicMaterial(), width = .68) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, .6), mat);
    mesh.position.set(x, y, z);
    main.add(mesh);
    return mesh;
  };
  const ordinary = add(-1.4, 0, -1);
  const texels = new Uint8Array([255, 255, 255, 255, 255, 255, 255, 0]);
  const cutout = new THREE.DataTexture(texels, 2, 1);
  cutout.needsUpdate = true;
  add(1, 0, -2, new THREE.MeshBasicMaterial({ map: cutout, alphaTest: .5 }), 1.5);
  add(-.6, 0, -.5, new THREE.MeshBasicMaterial({ transparent: true }));
  const shadowOnly = add(1.4, 0, -.4);
  shadowOnly.material.userData.materialSpec = { version: 2, shadowOnly: true };
  const hiddenLayer = add(-.6, 0, -.1);
  hiddenLayer.layers.set(2);

  const instances = new THREE.InstancedMesh(new THREE.PlaneGeometry(.68, .6), new THREE.MeshBasicMaterial(), 1);
  instances.setMatrixAt(0, new THREE.Matrix4().makeTranslation(-1.4, -1.2, -3));
  main.add(instances);
  const skinGeometry = new THREE.PlaneGeometry(.68, .6);
  skinGeometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(new Uint16Array(16), 4));
  skinGeometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
  const skin = new THREE.SkinnedMesh(skinGeometry, new THREE.MeshBasicMaterial());
  const bone = new THREE.Bone();
  skin.add(bone);
  skin.bind(new THREE.Skeleton([bone]));
  skin.frustumCulled = false;
  bone.position.set(.6, -1.2, -4);
  main.add(skin);

  let enabled = true;
  const makeWater = () => {
    const uniforms = depthUniforms();
    const wet = new THREE.ShaderMaterial({ uniforms: { ...uniforms, uDepth: uniforms.texture, uViewport: uniforms.viewport },
      transparent: true, depthWrite: false, toneMapped: false,
      vertexShader: `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      fragmentShader: `uniform sampler2D uDepth; uniform vec4 uViewport; uniform float available;
        void main() {
          float d = available > .5 ? texture2D(uDepth, (gl_FragCoord.xy-uViewport.xy)/uViewport.zw).r : 0.;
          gl_FragColor = vec4(d, available, 0., 1.);
        }`,
    });
    registerOpaqueDepthReceiver(wet, uniforms, () => enabled);
    return new THREE.Mesh(new THREE.PlaneGeometry(2, 4), wet);
  };
  const left = makeWater(), right = makeWater();
  left.position.x = -1;
  right.position.x = 1;
  main.add(left, right);
  const composer = new AmbientOcclusion(renderer, main, camera, null);
  composer.setSize(48, 48, 2);
  const state = () => opaqueDepthPassCounters(renderer);
  let sceneCalls = 0;
  main.onBeforeRender = () => { sceneCalls++; };
  const render = () => {
    renderer.setRenderTarget(output);
    depth.draw(renderer, main, camera, () => renderer.render(main, camera));
  };
  const read = () => readPoints.map(({ x, y }) => {
    const data = new Uint8Array(4);
    renderer.readRenderTargetPixels(output, 13 + Math.round((x + 2) * 16), 9 + Math.round((y + 2) * 16), 1, 1, data);
    return [...data];
  });
  render();
  const direct = state(), samples = read();
  const expected = [-1, null, -2, null, -3, -4].map(z => z === null ? 255 : Math.round((5 - z - .1) / 19.9 * 255));
  requireResult(direct.opaqueDepthPasses === 1 && direct.opaqueDepthDraws === 4 && direct.opaqueDepthCpuMs > 0, `direct counts ${JSON.stringify(direct)}`);
  requireResult(sceneCalls === 1, `scene callbacks during prepass, ${sceneCalls}`);
  requireResult(ordinary.material.colorWrite && renderer.getCurrentViewport(new THREE.Vector4()).equals(output.viewport), "state restore");
  requireResult(samples.every(([d, readable], index) => readable === 255 && Math.abs(d - expected[index]) <= 1), `depth ${JSON.stringify(samples)}, expected ${expected}`);

  left.visible = false;
  bone.position.z = -6;
  render();
  const oneReceiver = state(), moved = read()[5];
  const movedDepth = Math.round((5 + 6 - .1) / 19.9 * 255);
  requireResult(oneReceiver.opaqueDepthPasses === 1 && oneReceiver.opaqueDepthDraws === direct.opaqueDepthDraws, `one receiver counts ${JSON.stringify(oneReceiver)}`);
  requireResult(Math.abs(moved[0] - movedDepth) <= 1 && moved[1] === 255, `moving skin depth ${moved}, expected ${movedDepth}`);
  left.visible = true;

  renderer.setRenderTarget(null);
  composer.render(depth);
  const composited = state();
  requireResult(composited.opaqueDepthPasses === 1 && composited.opaqueDepthDraws === 4, `compositor counts ${JSON.stringify(composited)}`);
  renderer.setViewport(4, 4, 24, 24);
  depth.draw(renderer, main, camera, () => renderer.render(main, camera));
  const canvasSample = new Uint8Array(4), gl = renderer.getContext();
  gl.readPixels(15, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, canvasSample);
  requireResult(Math.abs(canvasSample[0] - expected[0]) <= 1 && canvasSample[1] === 255, `DPR ${canvasSample}`);

  enabled = false;
  render();
  const disabled = state();
  requireResult(disabled.opaqueDepthPasses === 0 && read().every(sample => sample[1] === 0), "disabled optical receiver");
  enabled = true;
  left.position.x = right.position.x = 100;
  render();
  const culled = state();
  requireResult(culled.opaqueDepthPasses === 0, "frustum culling");
  depth.dispose();
  composer.dispose();
  renderer.dispose();
  return { direct, oneReceiver, composited, disabled, culled, samples, expected, moved, canvasSample: [...canvasSample], linear: linearColor() };
};

declare global {
  interface Window {
    waterOpaqueDepth?: { result: { webgl: ReturnType<typeof test>; webgpu: Awaited<ReturnType<typeof checkWaterDepthWebGpu>> } } | { error: string };
  }
}

async function run() {
  try { window.waterOpaqueDepth = { result: { webgl: test(), webgpu: await checkWaterDepthWebGpu() } }; }
  catch (error) { window.waterOpaqueDepth = { error: error instanceof Error ? error.stack ?? error.message : String(error) }; }
}
void run();
