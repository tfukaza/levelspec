import * as THREE from "three";
import { WebGPURenderer } from "three/webgpu";
import { staticLightUv } from "../../../adapters/three/src/lighting/lightmapTransport.ts";
import { materialSlotAttribute } from "../../../adapters/three/src/materialTables.ts";
import type { StaticLighting, StaticLightingPage } from "../../../adapters/three/src/staticLighting.ts";
import { WebGpuDresser, WorldSun } from "../../../adapters/three/src/webgpu/dresser.ts";
import { staticLightingPatch } from "../../../adapters/three/src/webgpu/staticLighting.ts";

const WIDTH = 384, HEIGHT = 192;

/** A supplied, verified device prevents default or physical WebGPU adapter selection. */
async function swiftShader(hardware = false) {
  // Hosts without SwiftShader WebGPU (the Windows headless shell) may run on the real adapter when asked.
  const adapter = await navigator.gpu?.requestAdapter(hardware ? {} : { forceFallbackAdapter: true });
  if (adapter && hardware) return { device: await adapter.requestDevice(), info: { ...adapter.info, isFallbackAdapter: false } };
  if (!adapter) throw Error("The SwiftShader WebGPU fallback adapter is unavailable.");
  const { vendor, architecture, device, description, isFallbackAdapter } = adapter.info;
  if (!isFallbackAdapter || !/swiftshader/i.test([vendor, architecture, device, description].join(" ")))
    throw Error(`Refusing unverified WebGPU adapter ${JSON.stringify({ vendor, architecture, device, description, isFallbackAdapter })}.`);
  return { device: await adapter.requestDevice({ requiredFeatures: [...adapter.features] }), info: { vendor, architecture, device, description, isFallbackAdapter } };
}

/** A page as the loader builds it on devices without HDR blocks: luminance at half float, chroma at
 * half size, sky and shadow masks. Each page varies along its own axis, so a wrong page, layer or
 * scale shows as a different picture. */
function page(width: number, height: number, light: (u: number, v: number) => number, red: number, cubic: boolean,
  sun?: { mask: (u: number, v: number) => number; sky: number }): StaticLightingPage {
  const atlas = new Uint16Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
    atlas[y * width + x] = THREE.DataUtils.toHalfFloat(light((x + .5) / width, (y + .5) / height));
  const cw = Math.ceil(width / 2), ch = Math.ceil(height / 2);
  const chroma = new Uint8Array(cw * ch * 2);
  for (let i = 0; i < cw * ch; i++) { chroma[i * 2] = red; chroma[i * 2 + 1] = 85; }
  const texture = (data: ArrayBufferView, w: number, h: number, format: THREE.PixelFormat, type?: THREE.TextureDataType) => {
    const t = new THREE.DataTexture(data as never, w, h, format, type);
    t.colorSpace = THREE.NoColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
    return t;
  };
  return { atlas: texture(atlas, width, height, THREE.RedFormat, THREE.HalfFloatType),
    mask: texture(plane(width, height, sun?.mask ?? (() => 255)), width, height, THREE.RedFormat),
    chroma: texture(chroma, cw, ch, THREE.RGFormat), sky: texture(new Uint8Array(width * height).fill(sun?.sky ?? 0), width, height, THREE.RedFormat),
    cubic, cast: !!sun, gi: 1, pigment: undefined, complete: true, liveCasters: false,
    atlasSize: new THREE.Vector2(width, height), atlasScale: new THREE.Vector2(1, 1),
    chromaScale: new THREE.Vector2(width / (2 * cw), height / (2 * ch)), direction: new THREE.Vector3(0, 1, 0),
    materials: new Set(), dispose() {} } as unknown as StaticLightingPage;
}

/** Bytes of a plane from its value at each texel centre. */
function plane(width: number, height: number, value: (u: number, v: number) => number) {
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data[y * width + x] = value((x + .5) / width, (y + .5) / height);
  return data;
}

/** A unit quad at `x` whose light coordinates cover its page inside a gutter, as baked charts keep
 * clear of a page's edge; filtering at the edge itself differs between a page and an array layer. */
function quad(x: number, page?: number) {
  const corners = [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]];
  return {
    position: corners.flatMap(([u, v]) => [x + u, v - .5, 0]),
    normal: corners.flatMap(() => [0, 0, 1]),
    light: corners.flatMap(([u, v]) => {
      const lu = .1 + .8 * u, lv = .1 + .8 * v;
      return page === undefined ? [lu, lv] : [lu, lv, page];
    }),
  };
}

function geometry(parts: ReturnType<typeof quad>[], width: number) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(parts.flatMap(p => p.position), 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(parts.flatMap(p => p.normal), 3));
  g.setAttribute(staticLightUv, new THREE.Float32BufferAttribute(parts.flatMap(p => p.light), width));
  return g;
}

// The dresser patches portable materials; it builds their node materials itself.
const material = () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });

let renderer: WebGPURenderer | undefined, lighting: StaticLighting | undefined;

Object.assign(window, { lightmapPageArrays: {
  /** Draws pages 2 and 5 on two quads, either as a draw per page or as one draw over both. */
  /** With `sun`, a casting sun lights both quads through each page's baked mask (page 2 shades its upper
   * half, page 5 is half visible) and each page has its own sky plane. */
  /** `members` draws the paged mesh with two materials of different metalness and roughness, by group or,
   * with `table`, through one table material that reads each vertex's slot. Another mesh of the same members,
   * out of view on a page of a larger class, takes its table first. */
  async draw({ paged, cubic, hardware, sun, members, table }: { paged: boolean; cubic: boolean; hardware?: boolean; sun?: boolean;
    members?: boolean; table?: boolean }) {
    renderer?.dispose();
    document.querySelector("canvas")?.remove();
    const { device, info } = await swiftShader(hardware);
    renderer = new WebGPURenderer({ device, antialias: false });
    renderer.setPixelRatio(1);
    renderer.setSize(WIDTH, HEIGHT);
    renderer.toneMapping = THREE.NoToneMapping;
    document.body.append(renderer.domElement);
    await renderer.init();
    const pages = new Map([
      [2, page(48, 32, (u, v) => .1 + 1.6 * u * (1 - .5 * v), 140, cubic, sun ? { mask: (_u, v) => v < .5 ? 255 : 0, sky: 200 } : undefined)],
      [5, page(64, 40, (u, v) => .1 + 1.6 * v * v, 40, cubic, sun ? { mask: () => 128, sky: 60 } : undefined)],
      ...members ? [[7, page(300, 40, () => .2, 90, cubic, sun ? { mask: () => 0, sky: 0 } : undefined)] as const] : [],
    ]);
    lighting = { pages, complete: true, cast: !!sun, liveCasters: false, dispose() {} };
    // A scene without lights skips the lighting pass that takes the baked irradiance.
    const scene = new THREE.Scene().add(new THREE.AmbientLight(0xffffff, 0));
    if (sun) {
      const light = new WorldSun(0xffffff, 1.5);
      light.position.set(0, 0, 4);
      scene.add(light, light.target);
    }
    let tabled: THREE.Mesh | undefined, elsewhere: THREE.Mesh | undefined;
    if (paged && members) {
      const g = geometry([quad(-1.1, 2), quad(.1, 5)], 3);
      g.setAttribute(materialSlotAttribute, new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1], 1));
      g.addGroup(0, 6, 0);
      g.addGroup(6, 6, 1);
      g.userData.superspecLightmapPages = [2, 5];
      // A dark, slightly metallic finish beside a pale matte one, as building finishes of one table are.
      const finishes = [
        new THREE.MeshStandardMaterial({ color: 0x383a3a, roughness: .55, metalness: .25 }),
        new THREE.MeshStandardMaterial({ color: 0xc6c0b4, roughness: .79, metalness: 0 }),
      ];
      const far = geometry([quad(8, 7), quad(9.2, 7)], 3);
      far.setAttribute(materialSlotAttribute, g.getAttribute(materialSlotAttribute).clone());
      far.addGroup(0, 6, 0);
      far.addGroup(6, 6, 1);
      far.userData.superspecLightmapPages = [7];
      elsewhere = new THREE.Mesh(far, finishes);
      tabled = new THREE.Mesh(g, finishes);
      scene.add(elsewhere, tabled);
    } else if (paged) {
      const mesh = new THREE.Mesh(geometry([quad(-1.1, 2), quad(.1, 5)], 3), material());
      mesh.geometry.userData.superspecLightmapPages = [2, 5];
      scene.add(mesh);
    } else {
      for (const [x, id] of [[-1.1, 2], [.1, 5]] as const) {
        const mesh = new THREE.Mesh(geometry([quad(x)], 2), material());
        mesh.geometry.userData.superspecLightmapPage = id;
        scene.add(mesh);
      }
    }
    const dresser = new WebGpuDresser(renderer).add(staticLightingPatch(lighting, false, device.limits.maxTextureArrayLayers));
    dresser.dress(scene);
    if (tabled && table) {
      dresser.dressTables([elsewhere!, tabled]);
      if (Array.isArray(tabled.material)) throw Error(`The members did not form a table: ${JSON.stringify([...dresser.tableStats.refused])}`);
    }
    const camera = new THREE.OrthographicCamera(-1.2, 1.2, .6, -.6, .1, 10);
    camera.position.set(0, 0, 2);
    await renderer.renderAsync(scene, camera);
    return { adapter: info };
  },
} });
