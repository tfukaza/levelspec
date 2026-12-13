import {
  BoxGeometry, DataTexture, DirectionalLight, DoubleSide, Mesh, MeshStandardMaterial, NearestFilter,
  PerspectiveCamera, PlaneGeometry, Scene, SpotLight, type Camera,
} from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { WebGPURenderer } from "three/webgpu";
import { openPublishedScene } from "#render-engine";
import { parseLighting } from "../../../adapters/three/src/lighting/record.ts";
import { parseStyle } from "../../../adapters/three/src/style.ts";

const WIDTH = 384, HEIGHT = 288;
const lighting = {
  version: 1 as const, style: parseStyle({ version: 1 }), lighting: parseLighting({
    version: 1, toneMapping: "neutral", environment: { source: "none", intensity: 0 },
    ambient: { sky: [1, 1, 1], ground: [1, 1, 1], intensity: .15 },
    lights: [
      { id: "sun", role: "sun", kind: "directional", direction: [-.48, .36, .8], color: [1, .9, .75], intensity: 2.15, castsShadow: true },
      { id: "fixture", role: "local", kind: "spot", position: [4, -3.6, 4], aim: [0, 0, -1], runtime: true,
        color: [.72, .84, 1], intensity: 36, range: 8, innerAngle: .58, outerAngle: .85, castsShadow: true },
    ],
  }),
};

type Mode = { batches: boolean; cache: boolean };
type Pose = { x: number; edit?: boolean; hideMover?: boolean; actorShadow?: boolean; cutoutShadow?: boolean };
type Draws = { all: number; originals: number; cutout: number; moving: number; actor: number };
let world: Awaited<ReturnType<typeof openFixture>> | undefined;
let bytes: Promise<ArrayBuffer> | undefined;

/** A supplied, verified device prevents default or physical WebGPU adapter selection. */
async function swiftShader() {
  const adapter = await navigator.gpu?.requestAdapter({ forceFallbackAdapter: true });
  if (!adapter) throw Error("The SwiftShader WebGPU fallback adapter is unavailable.");
  const { vendor, architecture, device, description, isFallbackAdapter } = adapter.info;
  if (!isFallbackAdapter || !/swiftshader/i.test([vendor, architecture, device, description].join(" ")))
    throw Error(`Refusing unverified WebGPU adapter ${JSON.stringify({ vendor, architecture, device, description, isFallbackAdapter })}.`);
  return { device: await adapter.requestDevice({ requiredFeatures: [...adapter.features] }), info: { vendor, architecture, device, description, isFallbackAdapter } };
}

async function makeGlb() {
  const scene = new Scene();
  scene.userData.worldSpec = true;
  const box = new BoxGeometry(1, 1, 1);
  const plane = new PlaneGeometry(1.45, 1.45);
  const floorMaterial = new MeshStandardMaterial({ color: 0x9c9a8b, roughness: .95 });
  floorMaterial.userData.materialSpec = { version: 2, castsShadow: false };
  const casterMaterials = [0xb78a63, 0x536777, 0x8a7867].map(color => new MeshStandardMaterial({ color, roughness: .7 }));
  const place = (name: string, material: MeshStandardMaterial, size: [number, number, number], pos: [number, number, number]) => {
    const mesh = new Mesh(box, material);
    mesh.name = name;
    mesh.position.set(...pos);
    mesh.scale.set(...size);
    scene.add(mesh);
    return mesh;
  };
  place("floor", floorMaterial, [7.5, .12, 7], [3.5, -.06, 3.3]);
  const officeGeometries: BoxGeometry[] = [];
  for (let i = 0; i < 16; i++) {
    const height = .42 + (i % 5) * .13;
    const caster = place(`office-${i}`, casterMaterials[i % 3], [.34, height, .30], [1.05 + i % 4 * .54, height / 2, 1.15 + Math.floor(i / 4) * .51]);
    caster.rotation.y = (i % 4) * .21;
    // Published world meshes commonly share one transform with offsets authored in vertices.
    // Retain one rotated and scaled local placement to verify its canonical fallback.
    if (i === 15) continue;
    caster.updateMatrix();
    caster.geometry = box.clone().applyMatrix4(caster.matrix);
    officeGeometries.push(caster.geometry);
    caster.position.set(0, 0, 0);
    caster.rotation.set(0, 0, 0);
    caster.scale.set(1, 1, 1);
  }
  const moving = place("map-mover", casterMaterials[1], [.34, .83, .43], [4.65, .415, 4.5]);
  moving.userData.dynamic = true;
  const cutoutPixels = new Uint8Array(8 * 8 * 4);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    cutoutPixels.set([145, 175, 132, ((x >> 1) + (y >> 1)) % 2 === 0 ? 255 : 0], (y * 8 + x) * 4);
  }
  const cutoutMap = new DataTexture(cutoutPixels, 8, 8);
  cutoutMap.magFilter = cutoutMap.minFilter = NearestFilter;
  cutoutMap.needsUpdate = true;
  const cutoutMaterial = new MeshStandardMaterial({ map: cutoutMap, side: DoubleSide, alphaTest: .5 });
  const cutout = new Mesh(plane, cutoutMaterial);
  cutout.name = "perforated-awning";
  cutout.rotation.x = -Math.PI / 2;
  cutout.position.set(4.65, 1.15, 2.25);
  scene.add(cutout);
  try {
    const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
    if (!(glb instanceof ArrayBuffer)) throw Error("The synthetic WorldSpec binary was not exported.");
    return glb;
  } finally {
    for (const resource of [box, plane, ...officeGeometries, floorMaterial, ...casterMaterials, cutoutMaterial, cutoutMap]) resource.dispose();
  }
}

async function openFixture({ batches, cache }: Mode) {
  const adapter = await swiftShader();
  const renderer = new WebGPURenderer({ alpha: false, antialias: false, device: adapter.device });
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, WIDTH / HEIGHT, .05, 32);
  camera.position.set(8.2, 6.3, 8.7);
  camera.lookAt(3.1, .15, 3.05);
  const actor = new Mesh(new BoxGeometry(.36, 1.12, .36), new MeshStandardMaterial({ color: 0x9b4026, roughness: 1 }));
  actor.name = "host-actor";
  actor.position.set(3.5, .56, 3.7);
  actor.castShadow = true;
  scene.add(actor);
  try {
    bytes ??= makeGlb();
    const options = { backend: "webgpu" as const, scene, camera, renderer, bytes: await bytes, size: [WIDTH, HEIGHT] as const,
      dynamicCasters: true, manualFrames: true, publishedShadowBatches: batches, lighting,
      graphics: { version: 1 as const, quality: "medium" as const, overrides: { gpu: { sunShadowSize: 512, fixtureShadowSize: 256 } },
        diagnostics: { lighting: { shadowCache: cache, ambientOcclusion: "off" as const, contours: "off" as const },
          effects: { antialiasing: "none" as const, displayAA: false, bloom: "off" as const, outline: "off" as const, edgeBoost: "off" as const },
          loading: { warmup: false, firstFrameShaders: false } } },
    };
    const render = await openPublishedScene(new URL("/synthetic-published-shadow.glb", location.href), options);
    const actualDevice = (renderer.backend as unknown as { device: GPUDevice }).device;
    if (actualDevice !== adapter.device) throw Error("Renderer did not use the verified SwiftShader device.");
    const lightCameras = new Map<Camera, string>();
    scene.traverse(object => {
      if (object.castShadow && (object instanceof DirectionalLight || object instanceof SpotLight))
        lightCameras.set(object.shadow.camera, object instanceof DirectionalLight ? "sun" : "fixture");
    });
    if (lightCameras.size !== 2) throw Error("Expected active sun and fixture shadow cameras.");
    const cutout = render.model.getObjectByName("perforated-awning");
    const mover = render.model.getObjectByName("map-mover");
    const edited = render.model.getObjectByName("office-0");
    if (!(cutout instanceof Mesh) || !(mover instanceof Mesh) || !(edited instanceof Mesh)
        || ![cutout, mover, edited].every(mesh => mesh.castShadow)) throw Error("Expected three ordinary published casters.");
    const observed: Record<string, Draws> = {};
    const originalRenderObject = renderer.renderObject;
    renderer.renderObject = function (...args) {
      const [object, , shadowCamera] = args;
      const light = lightCameras.get(shadowCamera);
      if (light) {
        const counts = observed[light] ??= { all: 0, originals: 0, cutout: 0, moving: 0, actor: 0 };
        counts.all++;
        if (object.name.startsWith("office-")) counts.originals++;
        if (object === cutout) counts.cutout++;
        if (object === mover) counts.moving++;
        if (object === actor) counts.actor++;
      }
      return originalRenderObject.apply(renderer, args);
    };
    renderer.info.autoReset = false;
    document.body.append(render.canvas);
    return { render, renderer, adapter, actor, cutout, mover, edited, observed, originalRenderObject };
  } catch (error) {
    actor.geometry.dispose();
    actor.material.dispose();
    if (renderer.initialized) await renderer.dispose();
    adapter.device.destroy();
    throw error;
  }
}

async function close() {
  if (!world) return;
  const { render, renderer, adapter, actor, originalRenderObject } = world;
  world = undefined;
  renderer.renderObject = originalRenderObject;
  render.canvas.remove();
  try {
    await render.dispose();
    await renderer.dispose();
  } finally {
    actor.geometry.dispose();
    actor.material.dispose();
    adapter.device.destroy();
  }
}

async function open(mode: Mode) {
  await close();
  world = await openFixture(mode);
  return world.adapter.info;
}

async function draw(pose: Pose) {
  if (!world) throw Error("Open the published shadow fixture before rendering.");
  const { render, renderer, adapter, actor, cutout, mover, edited, observed } = world;
  actor.position.x = pose.x;
  actor.castShadow = pose.actorShadow ?? true;
  mover.position.z = pose.x;
  mover.visible = !pose.hideMover;
  if (pose.edit) {
    edited.position.y += .40;
    edited.updateMatrix();
    render.invalidateShadows();
  }
  const cutoutShadow = pose.cutoutShadow ?? true;
  if (cutout.castShadow !== cutoutShadow) {
    cutout.castShadow = cutoutShadow;
    render.invalidateShadows();
  }
  for (const id of Object.keys(observed)) delete observed[id];
  renderer.info.reset();
  adapter.device.pushErrorScope("validation");
  try {
    render.render();
    await render.waitForFrame();
  } finally {
    const failure = await adapter.device.popErrorScope();
    if (failure) throw Error(failure.message);
  }
  return {
    lights: observed,
    frameDraws: renderer.info.render.drawCalls,
    visibility: { world: render.model.visible, mover: mover.visible, actor: actor.visible, edited: edited.visible },
    batches: render.shadowBatchStats?.(), cache: render.shadowCacheStats?.(),
  };
}

Object.assign(window, { publishedShadowBatchParity: { open, draw, close } });
