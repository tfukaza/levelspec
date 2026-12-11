import * as THREE from "three/webgpu";
import { int, texture, uniform, uv } from "three/tsl";
import { stackTextures } from "../../../adapters/three/src/webgpu/textureStacks.ts";

declare global { interface Window { textureStacks: { run(): Promise<unknown> } } }

/** An 8×8 BC1 texture whose level `i` is the solid RGB565 colour `colors[i]`. */
function bc1(colors: number[]): THREE.CompressedTexture {
  const mipmaps = colors.map((color, level) => {
    const size = Math.max(1, 8 >> level), blocks = Math.max(1, Math.ceil(size / 4)) ** 2;
    const data = new Uint8Array(blocks * 8);
    for (let b = 0; b < blocks; b++) { data[b * 8] = data[b * 8 + 2] = color & 0xff; data[b * 8 + 1] = data[b * 8 + 3] = color >> 8; }
    return { data, width: size, height: size };
  });
  const result = new THREE.CompressedTexture(mipmaps as never, 8, 8, THREE.RGBA_S3TC_DXT1_Format);
  result.minFilter = THREE.NearestMipmapNearestFilter; result.magFilter = THREE.NearestFilter; result.generateMipmaps = false;
  result.needsUpdate = true;
  return result;
}

function rgba(value: [number, number, number]): THREE.DataTexture {
  const data = new Uint8Array(4 * 4);
  for (let i = 0; i < 4; i++) data.set([...value, 255], i * 4);
  const result = new THREE.DataTexture(data, 2, 2);
  result.minFilter = result.magFilter = THREE.NearestFilter;
  result.needsUpdate = true;
  return result;
}

/** Each probe draws one layer of a stack at one level over the whole target and reads its centre. */
async function sample(renderer: THREE.WebGPURenderer, stacked: THREE.Texture, layer: number, level: number): Promise<number[]> {
  const target = new THREE.RenderTarget(4, 4);
  const layerNode = uniform(layer), levelNode = uniform(level);
  const material = new THREE.MeshBasicNodeMaterial();
  material.colorNode = texture(stacked, uv()).depth(int(layerNode)).level(levelNode);
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  camera.position.z = 1;
  renderer.setRenderTarget(target);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  const pixels = await renderer.readRenderTargetPixelsAsync(target, 2, 2, 1, 1) as Uint8Array;
  target.dispose(); material.dispose();
  return [...pixels.subarray(0, 3)];
}

window.textureStacks = {
  async run() {
    const renderer = new THREE.WebGPURenderer({ antialias: false });
    await renderer.init();
    const device = (renderer.backend as unknown as { device?: GPUDevice }).device;
    if (!device) throw Error(`The renderer has no WebGPU device (${renderer.backend.constructor.name}).`);
    const limits = { maxTextureArrayLayers: device.limits.maxTextureArrayLayers };
    const errors: string[] = [];
    device.addEventListener("uncapturederror", event => errors.push((event as GPUUncapturedErrorEvent).error.message));
    const data = stackTextures([rgba([255, 0, 0]), rgba([0, 0, 255])], limits)!;
    const result: Record<string, unknown> = {
      dataLayers: [await sample(renderer, data.texture, 0, 0), await sample(renderer, data.texture, 1, 0)],
    };
    if (device.features.has("texture-compression-bc")) {
      // Layer 0 is red then green, layer 1 blue then yellow: level 1 shows each layer's own second level.
      const compressed = stackTextures([bc1([0xf800, 0x07e0, 0xf800, 0xf800]), bc1([0x001f, 0xffe0, 0x001f, 0x001f])], limits)!;
      result.compressedLayers = [await sample(renderer, compressed.texture, 0, 0), await sample(renderer, compressed.texture, 1, 0)];
      result.compressedLevels = [await sample(renderer, compressed.texture, 0, 1), await sample(renderer, compressed.texture, 1, 1)];
    }
    renderer.dispose();
    return { ...result, errors };
  },
};
