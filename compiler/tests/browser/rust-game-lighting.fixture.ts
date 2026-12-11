/**
 * A minimal three.js "game": loads a SuperSpec GLB with three's own GLTFLoader into a Y-up scene and lights it from
 * the record the file carries, through the game runtime module. `tests/browser/lighting-test-scene-browser.mjs` compares its
 * picture with the Studio's view of the same project.
 */
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { LiveArgument, LiveOperation } from "../../browser/model/packet.ts";
import { GameLighting, gltfLighting, gltfStyle } from "#render-engine/webgl";
import { applyLiveOperations, liveTextures } from "../../browser/renderer/live.ts";

interface View {
  /** Canvas size in CSS pixels. */
  width: number; height: number;
  /** The Studio's camera, in its Z-up coordinates. */
  position: [number, number, number]; target: [number, number, number]; fov: number;
  /** Session overrides in page-parameter form, as the Studio page had them. */
  overrides?: string;
  /** Render the portable PBR maps alone to exercise the glTF fallback. */
  portable?: boolean;
}

let current: { renderer: THREE.WebGLRenderer; lighting: GameLighting; scene: THREE.Scene; camera: THREE.Camera } | undefined;

/**
 * Draws a mask of the shown scene instead of its picture: white on its meshes and black on the backdrop.
 */
function mask(): void {
  if (!current) throw new Error("Nothing is shown.");
  const { renderer, scene, camera } = current;
  const kept = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const masks = new Map<THREE.Side, THREE.MeshBasicMaterial>();
  const maskMaterial = ({ side }: THREE.Material) => {
    let material = masks.get(side);
    if (!material) {
      material = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, side });
      masks.set(side, material);
    }
    return material;
  };
  scene.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    kept.set(mesh, mesh.material);
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(maskMaterial) : maskMaterial(mesh.material);
  });
  const background = scene.background;
  scene.background = new THREE.Color(0x000000);
  renderer.render(scene, camera);
  scene.background = background;
  for (const [mesh, material] of kept) mesh.material = material;
  for (const material of masks.values()) material.dispose();
}

type GltfLiveArgument = Extract<LiveArgument, { value: number }>
  | (Omit<Extract<LiveArgument, { texture: string }>, "texture"> & { texture: number });
type GltfLiveOperation = Omit<LiveOperation, "arguments"> & { arguments: Record<string, GltfLiveArgument> };

/** Resolve the exported UV0 texture indices, then run the same live operations the Studio uses. */
async function applyGltfLiveOperations(gltf: GLTF): Promise<Record<string, string[]>> {
  const surfaces = new Set<THREE.MeshStandardMaterial>();
  const meshes: THREE.Mesh[] = [];
  gltf.scene.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    meshes.push(object);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (material instanceof THREE.MeshStandardMaterial) surfaces.add(material);
    }
  });
  const definitions = [...surfaces].map(material => {
    const authored: GltfLiveOperation[] = material.userData.materialSpec?.live ?? [];
    const operations: LiveOperation[] = authored.map(operation => ({
      ...operation,
      arguments: Object.fromEntries(Object.entries(operation.arguments).map(([name, argument]) =>
        [name, "value" in argument ? argument : { ...argument, texture: String(argument.texture) }])),
    }));
    return { material, operations };
  });
  const slots = new Set(definitions.flatMap(({ operations }) => liveTextures(operations)));
  const textures = new Map<string, THREE.Texture>(await Promise.all([...slots].map(async id =>
    [id, await gltf.parser.getDependency("texture", Number(id))] as const)));
  const live = new Map(definitions.map(({ material, operations }) =>
    [material, applyLiveOperations(material, operations, id => textures.get(id))]));
  return Object.fromEntries(meshes.flatMap(mesh => {
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const operations = materials.flatMap(material => material instanceof THREE.MeshStandardMaterial ? live.get(material) ?? [] : []);
    return operations.length ? [[mesh.userData.meshId ?? mesh.userData.batchId, operations]] : [];
  }));
}

/** The domain's Z-up coordinates in the loaded scene's Y-up world, as the exporter's root node turns them. */
const yUp = ([x, y, z]: [number, number, number]): [number, number, number] => [x, z, -y];

async function show(url: string, view: View) {
  current?.lighting.dispose(); current?.renderer.dispose(); current?.renderer.domElement.remove();
  // The host's own choices, the same as the Studio viewer's: an antialiased sRGB canvas on its backdrop color.
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setSize(view.width, view.height);
  document.body.append(renderer.domElement);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#d5d7ce");
  const camera = new THREE.PerspectiveCamera(view.fov, view.width / view.height, 0.01, 1000);
  camera.position.fromArray(yUp(view.position));
  camera.lookAt(new THREE.Vector3().fromArray(yUp(view.target)));

  const gltf = await new GLTFLoader().loadAsync(url);
  scene.add(gltf.scene);
  const punctual: { type: string; intensity: number; travel: number[] }[] = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse(object => {
    const light = object as THREE.DirectionalLight;
    if (!light.isDirectionalLight) return;
    // Where the file's own light shines, as three.js reads it: from the light toward its target.
    const from = light.getWorldPosition(new THREE.Vector3()), to = light.target.getWorldPosition(new THREE.Vector3());
    punctual.push({ type: light.type, intensity: light.intensity, travel: to.sub(from).normalize().toArray() });
  });
  const stated = gltfLighting(gltf);
  // The GLB's light and its style (`extras.superspec.style`), as a game reads them.
  const style = gltfStyle(gltf);
  const lighting = new GameLighting(renderer, scene, camera, stated, { overrides: new URLSearchParams(view.overrides ?? ""), style });
  lighting.adopt(gltf.scene);
  const liveOperations = view.portable ? {} : await applyGltfLiveOperations(gltf);
  current = { renderer, lighting, scene, camera };
  // Programs compile at the first draw; the second is the picture.
  lighting.render();
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  lighting.render();
  let lights = 0, meshes = 0, styled = 0;
  scene.traverseVisible(object => {
    if ((object as THREE.Light).isLight && camera.layers.test(object.layers)) lights++;
    if ((object as THREE.Mesh).isMesh) { meshes++; if (object.castShadow && object.receiveShadow) styled++; }
  });
  return { stated, style, lighting: lighting.lighting, punctual, lights, meshes, liveOperations, shadowed: styled, ambientOcclusion: lighting.view.ambientOcclusion !== undefined,
    styledShadows: lighting.view.styledShadows };
}

Object.assign(window, { gameLighting: { show, mask } });
