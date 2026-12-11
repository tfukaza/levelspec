import * as THREE from "three";
import { openScene, openPublishedScene } from "../../adapters/three/src/publishedScene.ts";
import { openWorld, record, type WorldDelivery } from "../../studiospec/src/index.ts";
import { BoxScene } from "../../studiospec/three/box-scene.ts";
import { bindPublishedGameObjects } from "../../studiospec/three/published-objects.ts";
import source from "../../crates/engine/src/studiospec/assets/gates/garden.prefab.json";
import { hinge } from "../../plugins/gates/runtime.ts";

const gates = [{ id: "west", x: -1.98 }, { id: "east", x: 0.49 }];
const prefabKey = "@standard/gates/garden.prefab.json";

async function publishedGateYard(game: URL, tier?: URL) {
  const response = await fetch(game);
  if (!response.ok) throw Error(`Could not load ${game.href} (HTTP ${response.status}).`);
  const delivery: unknown = await response.json();
  if (!record(delivery) || typeof delivery.visual !== "string" || !record(delivery.gameObjects)) {
    throw Error("Expected a game.json with a visual scene and gameObjects.");
  }
  return { visual: tier ?? new URL(delivery.visual, game), objects: delivery.gameObjects };
}

/** Mount the same game world in the editor's Play session and in the game entry. */
export async function openGateYard(host: HTMLElement, onState: (id: string, state: string) => void, startPlaying: boolean,
  game?: URL, tier?: URL) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 50);
  camera.position.set(2.3, 2.35, 5.25);
  camera.lookAt(0, 0.65, -0.25);
  const delivery = game ? await publishedGateYard(game, tier) : undefined;
  const options = { scene, camera, graphics: { version: 1, quality: "low" },
    backend: "webgl", size: [host.clientWidth, host.clientHeight], fixedMapTransforms: false, dynamicCasters: true } as const;
  const view = delivery ? await openPublishedScene(delivery.visual, options) : await openScene(null, options);
  host.append(view.canvas);
  view.canvas.setAttribute("aria-label", "Two wooden garden gates");
  let ground: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial> | undefined;
  if (!delivery) {
    scene.background = new THREE.Color("#d9e3e3");
    ground = new THREE.Mesh(new THREE.BoxGeometry(16, 0.08, 12),
      new THREE.MeshStandardMaterial({ color: "#bdbbb2", roughness: 0.9 }));
    ground.position.y = -0.04;
    ground.receiveShadow = true;
    scene.add(ground);
  }
  const yaws = new Map<string, number>();
  function instantiate() {
    if (delivery) {
      return bindPublishedGameObjects(view.model, delivery.objects, new Map([["garden.hinge", hinge]]));
    }
    const geometry = new BoxScene(scene);
    const providers = new Map(geometry.providers).set("garden.hinge", hinge);
    const placements: WorldDelivery["placements"] = gates.map(({ id, x }) => ({ id, prefab: prefabKey,
      transform: { position: [x, 0, 0], rotation: [0, 0, yaws.get(id) ?? 0] },
    }));
    const world = openWorld({ format: "studiospec-world", version: 1, prefabs: { [prefabKey]: source }, placements }, providers);
    return { world, geometry, replacedDraws: 0, dispose() { world.dispose(); geometry.dispose(); } };
  }
  let binding: ReturnType<typeof instantiate>;
  try { binding = instantiate(); }
  catch (error) { view.dispose(); throw error; }
  if (delivery) view.invalidateShadows();
  let playing = startPlaying;
  const fit = new THREE.Box3();
  binding.geometry.sync();
  for (const { id } of gates) {
    const root = binding.world.get(id);
    if (!root) { binding.dispose(); view.dispose(); throw Error(`Gate yard is missing the ${id} placement.`); }
    for (const x of [-0.15, 1.6]) for (const z of [0, 1.45]) {
      const [px, py, pz] = binding.geometry.domainPoint(root, [x, 0, z]);
      fit.expandByPoint(new THREE.Vector3(px, pz, -py));
    }
  }
  const center = fit.getCenter(new THREE.Vector3());
  const width = fit.getSize(new THREE.Vector3()).length();
  camera.position.copy(center).addScaledVector(new THREE.Vector3(0.45, 0.39, 1), width * 1.22);
  camera.lookAt(center);
  const resize = new ResizeObserver(() => {
    const width = host.clientWidth, height = host.clientHeight;
    if (!(width && height)) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    view.resize(width, height);
  });
  resize.observe(host);
  let previous: number | undefined, handle = 0;
  function frame(now: number) {
    const { geometry, world } = binding;
    if (playing && previous !== undefined) world.advance((now - previous) / 1000);
    previous = now;
    geometry.sync();
    for (const { id } of gates) {
      const blocked = geometry.containsPoint(geometry.domainPoint(world.get(id)!, [0.72, 0, 0.7]));
      const state = world.command(id + "/leaf", "hinge", "state");
      onState(id, `${state} · passage ${blocked ? "blocked" : "clear"}`);
    }
    view.render();
    handle = requestAnimationFrame(frame);
  }
  handle = requestAnimationFrame(frame);
  return {
    setPlaying(value: boolean) {
      if (value === playing) return;
      const next = instantiate();
      binding.dispose();
      binding = next;
      playing = value;
      previous = undefined;
    },
    get playing() { return playing; },
    get replacedDraws() { return binding.replacedDraws; },
    place(id: string, yaw: number) {
      if (playing) throw Error("Stop play to edit the placement.");
      const object = binding.world.get(id);
      if (!object || !Number.isFinite(yaw)) throw Error("Invalid gate placement.");
      object.transform.rotation[2] = yaw;
      yaws.set(id, yaw);
    },
    setOpen(id: string, value: boolean) {
      if (playing) binding.world.command(id + "/leaf", "hinge", "setOpen", value);
    },
    dispose() {
      cancelAnimationFrame(handle);
      resize.disconnect();
      binding.dispose();
      ground?.removeFromParent();
      ground?.geometry.dispose();
      ground?.material.dispose();
      view.dispose();
    },
  };
}
