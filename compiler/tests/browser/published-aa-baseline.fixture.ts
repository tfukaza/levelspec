import { Color, Mesh, MeshBasicMaterial, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, REVISION, Scene, Vector3, type RenderTarget } from "three";
import { WebGPUBackend, WebGPURenderer } from "three/webgpu";
import { uv, vec4 } from "three/tsl";
import { markOutlineExclusions } from "../../adapters/three/src/core/outline.ts";
import { WebGpuPost } from "../../adapters/three/src/core/post.webgpu.ts";
import { disposeRenderGltfLoader } from "../../adapters/three/src/gltfLoader.ts";
import type { GraphicsParameters } from "../../adapters/three/src/graphicsProfiles.generated.ts";
import { resolveRenderProfile } from "../../adapters/three/src/renderProfile.ts";
import { WebGpuDresser } from "../../adapters/three/src/webgpu/dresser.ts";
import { overlapOutlineStage } from "../../adapters/three/src/webgpu/overlapOutline.ts";
import { openPublishedWebGpuScene } from "../../adapters/three/src/webgpu/publishedWorld.ts";
import { validateLineFilter } from "./display-line-filter.fixture.ts";
import { validateGlintBlur } from "./glint-blur.fixture.ts";

type FrameDraw = {
  name: string;
  scene: boolean;
  samples: number;
  size: [number, number] | null;
  attachments: { name: string; format: number; type: number }[];
};

/** The existing Rustwater duct view, sampled from the same short orbit in every mode. */
const target = new Vector3(.25, 2.1, -.65);
const initialEye = new Vector3(1.7, 2.28, 2.5);
const yUp = new Vector3(0, 1, 0);
const nextFrame = () => new Promise<void>(done => requestAnimationFrame(() => done()));

async function start(mode: GraphicsParameters["gpu"]["antialiasing"] | "smooth-unfiltered" | "glint-off" | "glint-on", scale: number) {
  // The benchmark input has an explicit display-antialiasing camera request.
  const glintTest = mode === "glint-off" || mode === "glint-on";
  const antialiasing = mode === "smooth-unfiltered" || glintTest ? "smooth" : mode;
  const aa = { samples: antialiasing === "msaa" || antialiasing === "smooth" ? 4 : 1,
    display: mode !== "none" && mode !== "smooth-unfiltered" };
  const renderer = new WebGPURenderer({ alpha: false, samples: aa.samples === 4 ? 4 : 0, trackTimestamp: true });
  const scene = new Scene();
  const camera = new PerspectiveCamera(29, innerWidth / innerHeight, .01, 1000);
  camera.up.copy(yUp);
  const move = (t: number) => {
    camera.position.copy(initialEye).sub(target).applyAxisAngle(yUp, (t - .5) * .018).add(target);
    camera.lookAt(target);
    camera.updateMatrixWorld();
  };
  move(.5);
  const failures: string[] = [];
  let controller: Awaited<ReturnType<typeof openPublishedWebGpuScene>> | undefined;
  const begin = performance.now();
  const dispose = async () => {
    try { controller?.dispose(); }
    finally {
      disposeRenderGltfLoader(renderer);
      renderer.domElement.remove();
      if (renderer.initialized) await renderer.dispose();
    }
  };
  try {
    await renderer.init();
    const initializedAt = performance.now();
    const backend = renderer.backend as WebGPUBackend & { device: GPUDevice };
    if (!backend.isWebGPUBackend) throw Error("The AA baseline requires a real WebGPU backend.");
    const device = backend.device;
    const timestamp = device.features.has("timestamp-query");
    const check = () => { if (failures.length) throw Error(failures.join("\n")); };
    const graphics = resolveRenderProfile({ version: 1, quality: "medium", overrides: { gpu: { antialiasing } } },
      mode === "smooth-unfiltered" ? new URLSearchParams("aa=off") : new URLSearchParams({ aa: antialiasing }));
    const world = controller = await openPublishedWebGpuScene(new URL(glintTest ? `/asset/rustwater-${mode}.glb` : "/asset/rustwater.glb", location.href), {
      renderer, scene, camera, graphics, transcoderPath: "/basis/",
      onDeviceFailure: reason => failures.push(reason),
    });
    const loadedAt = performance.now();
    renderer.setPixelRatio(scale);
    renderer.setSize(innerWidth, innerHeight);
    document.body.append(renderer.domElement);
    const draws: FrameDraw[] = [];
    const draw = renderer.render;
    renderer.render = function (object, view) {
      const pass = this.getRenderTarget();
      draws.push({
        name: object.name,
        scene: object === scene, samples: this.currentSamples || 1,
        size: pass ? [pass.width, pass.height] : null,
        attachments: pass?.textures.map(texture => ({ name: texture.name, format: texture.format, type: texture.type })) ?? [],
      });
      return draw.call(this, object, view);
    };
    const submittedAt = performance.now();
    try {
      world.render();
      await world.waitForFrame();
    } finally { renderer.render = draw; }
    const validatedAt = performance.now();
    check();
    const primary = draws.find(pass => pass.scene && pass.attachments.some(output => output.name === "output"));
    if (!primary || primary.samples !== aa.samples)
      throw Error(`Expected ${aa.samples} samples on the submitted scene pass. Got ${JSON.stringify(draws)}`);
    await world.settle();
    for (let n = 0; n < 5; n++) {
      await nextFrame();
      world.render();
      await device.queue.onSubmittedWorkDone();
      if (timestamp) await renderer.resolveTimestampsAsync("render");
    }
    const { vendor, architecture, device: adapterDevice, description, isFallbackAdapter } = device.adapterInfo ?? {};
    const frame = async (t: number, profile = false) => {
      await nextFrame();
      move(t);
      const before = performance.now();
      world.render();
      const submitMs = performance.now() - before;
      await device.queue.onSubmittedWorkDone();
      const drainMs = performance.now() - before;
      const gpuMs = timestamp ? await renderer.resolveTimestampsAsync("render") : undefined;
      check();
      return profile ? { submitMs, drainMs, gpuMs: gpuMs && Number.isFinite(gpuMs) ? gpuMs : null } : undefined;
    };
    return {
      info: {
        mode, aa, three: REVISION, timestamp, scale, draws,
        buffer: [renderer.domElement.width, renderer.domElement.height],
        adapter: { vendor, architecture, device: adapterDevice, description, isFallbackAdapter },
        limits: { colorAttachments: device.limits.maxColorAttachments, colorBytesPerSample: device.limits.maxColorAttachmentBytesPerSample },
        cold: { initializeMs: initializedAt - begin, assetAndBindingMs: loadedAt - initializedAt,
          validateFrameMs: validatedAt - submittedAt, elapsedMs: validatedAt - begin },
      },
      frame,
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function validateGraph() {
  const renderer = new WebGPURenderer({ samples: 4 });
  const camera = new PerspectiveCamera(38, 1.5, .01, 10);
  camera.position.set(0, 0, 3);
  camera.lookAt(0, 0, 0);
  const scene = new Scene(), geometry = new PlaneGeometry(.72, .72);
  scene.background = new Color(.12, .08, .06);
  const writer = new Mesh(geometry, new MeshStandardMaterial()), ordinary = new Mesh(geometry, new MeshBasicMaterial());
  writer.position.x = .6;
  ordinary.position.x = -.6;
  writer.userData.worldSpecOutline = false;
  scene.add(writer, ordinary);
  if (!markOutlineExclusions(scene)) throw Error("Selected depth fixture did not mark its receiver.");
  const post = new WebGpuPost(renderer, scene, camera, 1);
  const dispose = async () => {
    post.dispose();
    writer.material.dispose();
    ordinary.material.dispose();
    geometry.dispose();
    renderer.domElement.remove();
    await renderer.dispose();
  };
  try {
    await renderer.init();
    const backend = renderer.backend as WebGPUBackend & { device: GPUDevice };
    if (!backend.isWebGPUBackend) throw Error("The screen effect check requires WebGPU.");
    const device = backend.device;
    new WebGpuDresser(renderer).add({ name: "test-layer", applies: (_material, mesh) => mesh === writer,
      dress({ layer }) { layer("keepSharp", vec4(.75, 0, 0, 1)); } }).dress(scene);
    renderer.setSize(96, 64);
    document.body.append(renderer.domElement);
    const before = scene.onBeforeRender;
    const capture = async () => {
      const draws: { samples: number; color: boolean; selected: boolean }[] = [];
      scene.onBeforeRender = (_renderer, object, view, target) => {
        // Three uses the same callback for WebGL objects and the WebGPU scene pass.
        const pass = target as unknown as RenderTarget | null;
        if (object === scene) draws.push({ samples: (pass?.samples ?? renderer.samples) || 1,
          color: pass?.texture.name === "output", selected: view.layers.mask !== 1 });
      };
      device.pushErrorScope("validation");
      try {
        post.render();
        await device.queue.onSubmittedWorkDone();
      } finally {
        scene.onBeforeRender = before;
        const error = await device.popErrorScope();
        if (error) throw Error(error.message);
      }
      return draws;
    };
    const borrowed = await capture();
    post.use({ name: "outline", toneMapped: overlapOutlineStage({ specular: false, exclusions: true,
      compact: true, cull: false, debug: false }) });
    const outlineOne = await capture();
    post.use({ name: "coverage", samples: 4 });
    const outlineFour = await capture();
    post.remove("outline");
    const direct = await capture();
    post.remove("coverage");
    post.use({ name: "keepSharp", layers: { keepSharp: { value: vec4(0, 0, 0, 1), format: "r16float" } },
      display(_color, _scene, _own, layer) { return vec4(layer("keepSharp").sample(uv()).r, 0, 0, 1); } });
    const layer = await capture();
    return { info: { borrowed, outlineOne, outlineFour, direct, layer, hostSamples: renderer.samples }, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

Object.assign(window, { startAaBaseline: start, validateAaGraph: validateGraph, validateLineFilter, validateGlintBlur });
