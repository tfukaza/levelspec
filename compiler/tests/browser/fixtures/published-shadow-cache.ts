import { BoxGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene } from "three";
import { openScene, type RenderScene } from "#render-engine";

let world: RenderScene | undefined;
let hostActor: Mesh<BoxGeometry, MeshStandardMaterial> | undefined;
let cityCaster: Mesh | undefined;
let cityDraws = 0, actorDraws = 0;
type Device = { pushErrorScope(filter: "validation"): void; popErrorScope(): Promise<{ message: string } | null> };
let validation: Device | undefined;

async function close() {
  try {
    await world?.dispose();
    if (validation) {
      const failure = await validation.popErrorScope();
      if (failure) throw Error(failure.message);
    }
  } finally {
    world?.canvas.remove();
    hostActor?.geometry.dispose();
    hostActor?.material.dispose();
    world = hostActor = cityCaster = validation = undefined;
  }
}

async function open(backend: "webgpu" | "webgl", shadowCache: boolean) {
  await close();
  const scene = new Scene(), camera = new PerspectiveCamera(52, 1.4, .05, 35);
  camera.position.set(2.65, 1.85, 1.85);
  camera.lookAt(.86, .43, -1.01);
  const actor = hostActor = new Mesh(new BoxGeometry(.22, .8, .22), new MeshStandardMaterial({ color: 0xa3231c }));
  actor.castShadow = true;
  actor.onBeforeShadow = () => { actorDraws++; };
  actor.position.set(.85, .4, -1.05);
  scene.add(actor);
  const selected = world = await openScene(new URL("/scene.glb", location.href), { backend, scene, camera, size: [420, 300],
    dynamicCasters: true, manualFrames: true, graphics: { version: 1, quality: "medium", diagnostics: { lighting: { shadowCache } } } });
  if (selected.backend === "webgpu") {
    validation = (selected.renderer.backend as unknown as { device: Device }).device;
    validation.pushErrorScope("validation");
  }
  selected.model.traverse(object => {
    if (!(object instanceof Mesh) || !object.castShadow) return;
    object.onBeforeShadow = () => { cityDraws++; };
    if (!cityCaster && !object.name.includes("floor")) cityCaster = object;
  });
  if (!cityCaster) throw Error("The fixture needs a stationary shadow caster.");
  document.body.appendChild(selected.canvas);
}

async function draw(x: number, edit: boolean) {
  if (!world || !hostActor || !cityCaster) throw Error("The viewer is closed.");
  hostActor.position.x = x;
  if (edit) {
    cityCaster.position.y += .25;
    cityCaster.updateMatrix();
    world.invalidateShadows();
  }
  cityDraws = actorDraws = 0;
  world.render();
  await world.waitForFrame();
  return { cityDraws, actorDraws };
}

Object.assign(window, { shadowCacheTest: { open, draw, close } });
