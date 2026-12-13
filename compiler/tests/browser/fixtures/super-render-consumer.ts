import { BoxGeometry, Color, Group, Mesh, MeshStandardMaterial, Object3D, PerspectiveCamera, Scene, Vector2, WebGLRenderer } from "three";
import { disposeRenderGltfLoader, openScene } from "@superspec/render";
import { createRenderRuntimeProfile, openScene as openRuntimeScene } from "@superspec/render/runtime";
import type { PublishedScene } from "@superspec/render";
import type { GameLightingOptions } from "@superspec/render/webgl";
import type { PublishedWebGpuSceneOptions } from "@superspec/render/webgpu";

type Backend = PublishedScene["backend"];
function assert(condition: unknown, message = "Assertion failed."): asserts condition {
  if (!condition) throw Error(message);
}

const asset = (path: string) => new URL(`./fixtures/${path}`, document.baseURI);
const roomCamera = () => {
  const camera = new PerspectiveCamera(52, 1.5, 0.05, 50);
  camera.position.set(2.65, 1.85, 1.85);
  camera.lookAt(0.86, 0.43, -1.01);
  return camera;
};

let world: PublishedScene | undefined;
let releaseTestMesh: (() => void) | undefined;
async function close() {
  const previous = world;
  world = undefined;
  try { await previous?.dispose(); }
  finally {
    previous?.canvas.remove();
    releaseTestMesh?.();
    releaseTestMesh = undefined;
  }
}

async function draw() {
  assert(world);
  world.render();
  await world.waitForFrame();
}

async function show(next: PublishedScene) {
  world = next;
  document.body.append(next.canvas);
  await next.prepare?.();
  await next.settle();
  await draw();
}

async function room(backend: Backend, name: string, graded: boolean) {
  await close();
  await show(await openScene(asset(`${name}/scene.glb`), { backend, scene: new Scene(), camera: roomCamera(), size: [192, 128],
    graphics: { version: 1, quality: "medium" }, postProcessing: graded ? asset("grade.json") : { version: 1, antialiasing: "none" } }));
}

async function material(backend: Backend, light: "day" | "night", applyMaterial: boolean, addModels = false) {
  await close();
  const scene = new Scene();
  const camera = new PerspectiveCamera(44, 1.5, 0.05, 50);
  camera.position.set(2.1, 1.6, 3.1);
  camera.lookAt(0, 0.5, 0);
  const geometry = new BoxGeometry(1, 1, 1);
  const original = new MeshStandardMaterial({ color: 0xbc6044, roughness: 0.8 });
  const mesh = new Mesh(geometry, original);
  mesh.position.y = 0.50;
  scene.add(mesh);
  releaseTestMesh = () => { mesh.removeFromParent(); geometry.dispose(); original.dispose(); };
  const graphics = createRenderRuntimeProfile({
    renderScale: 1, geometryLodBias: 1, materialLodBias: 1, lodBandMergeTriangles: 0,
    meshLevelOffset: 1, materialLevelOffset: 2, maxTextureDensity: 0.625,
    lodPolicy: { mode: "distance", distances: [0, 5, 12] },
  }, { textureBudgetMiB: 24, geometryBudgetMiB: 32 });
  const view = await openRuntimeScene(null, { backend, scene, camera, graphics, size: [192, 128],
    lighting: asset(`${light}.json`), postProcessing: { version: 1, antialiasing: "none" } });
  await show(view);
  let binding;
  if (applyMaterial) {
    const finish = await view.loadMaterial(asset("material.glb"), { selector: 0 });
    binding = await finish.bind(mesh);
    assert(mesh.material !== original, "MaterialSpec did not replace the target material.");
    // WebGL draws plain PBR; the live operations bind on WebGPU.
    if (backend === "webgl") assert(binding.mode === "pbr", `WebGL bound ${binding.mode} instead of plain PBR.`);
    else assert(binding.mode !== "pbr", "The UV-based live operations did not bind to the host mesh.");
    await draw();
    if (addModels) {
      const [item, tree] = await Promise.all([view.loadAsset(asset("item.glb")), view.loadAsset(asset("tree.glb"))]);
      assert(item.model.parent === scene && tree.model.parent === scene, "Standalone ItemSpec or TreeSpec assets were unattached.");
      item.model.position.set(-1.05, 0, -0.2);
      tree.model.position.set(1.1, 0, 0.05);
      tree.model.scale.setScalar(0.52);
      // Declared LOD levels past the first stay detached and join the asset only while a frame draws
      // them, so count any mesh drawn under either asset rather than the meshes it holds now.
      const drawn = new Set<string>();
      const roots = new Map<Object3D, string>([[item.model, "item"], [tree.model, "tree"]]);
      const onAfterRender = Object3D.prototype.onAfterRender;
      Object3D.prototype.onAfterRender = function (this: Object3D, _renderer, _scene, drawCamera) {
        if (drawCamera !== camera || !(this instanceof Mesh)) return;
        for (let node: Object3D | null = this; node; node = node.parent) {
          const kind = roots.get(node);
          if (kind) { drawn.add(kind); break; }
        }
      };
      try { await draw(); }
      finally { Object3D.prototype.onAfterRender = onAfterRender; }
      assert(drawn.size === 2, `Drawn standalone assets: ${[...drawn].join(", ")}.`);
      item.dispose();
      tree.dispose();
      assert(!item.model.parent && !tree.model.parent, "Disposed asset geometry remained in the host scene.");
      binding.dispose();
      assert(mesh.material === original, "Disposing the binding did not restore the host material.");
      finish.dispose();
      await draw();
    }
  }
  return binding?.mode;
}

async function failures(backend: Backend) {
  await close();
  const camera = roomCamera(), scene = new Scene();
  const webgpu = backend === "webgpu" ? new (await import("three/webgpu")).WebGPURenderer() : undefined;
  const webgl = backend === "webgl" ? new WebGLRenderer() : undefined;
  const renderer = webgpu ?? webgl;
  assert(renderer);
  const actor = new Group();
  const background = scene.background = new Color(0x586274);
  scene.add(actor);
  renderer.setPixelRatio(1.25);
  renderer.setSize(160, 96);
  const checkHost = () => {
    assert(scene.children.length === 1 && scene.children[0] === actor, "A failed or disposed load changed the host objects.");
    assert(scene.background === background, "A failed or disposed load changed the host background.");
    const size = renderer.getSize(new Vector2());
    assert(size.x === 160 && size.y === 96 && renderer.getPixelRatio() === 1.25, "Super Render did not restore the host renderer's size.");
  };
  const options = { scene, camera, size: [192, 128] as const, postProcessing: { version: 1, antialiasing: "none" } as const };
  const open = (source: URL | string, signal?: AbortSignal) => webgpu
    ? openScene(source, { ...options, backend: "webgpu", renderer: webgpu, signal })
    : openScene(source, { ...options, backend: "webgl", renderer: webgl, signal });
  const rejects = async (operation: Promise<unknown>, pattern: RegExp) => {
    try { await operation; }
    catch (error) { assert(pattern.test(String(error)), String(error)); return; }
    throw Error(`Expected a rejection matching ${pattern}.`);
  };
  try {
    const abort = new AbortController();
    abort.abort(new DOMException("Cancelled by test", "AbortError"));
    await rejects(open(asset("legacy/scene.glb"), abort.signal), /cancelled by test/i);
    await rejects(open(asset("missing/drain.gltf")), /404|drain\.bin/);
    checkHost();
    const view = await open(asset("drain.gltf").href);
    assert(view.renderer === (webgpu ?? webgl), "The host renderer was not reused.");
    await rejects(open(asset("drain.gltf")), /dispose/i);
    await show(view);
    await close();
    checkHost();
  } finally {
    await close();
    disposeRenderGltfLoader(renderer);
    await renderer.dispose();
  }
  const incompatible = { scene: new Scene(), camera: roomCamera(), lighting: asset("night.json") };
  await rejects(openScene(asset("legacy/scene.glb"), { ...incompatible, backend }), /bake/i);
}

// Declaration consumers can use either backend's public types from the installed package.
export type PublicBackendOptions = GameLightingOptions | PublishedWebGpuSceneOptions;
Object.assign(window, { renderAcceptance: { close, failures, material, room } });
