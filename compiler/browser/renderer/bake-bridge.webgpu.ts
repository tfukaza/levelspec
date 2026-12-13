import * as THREE from "three";
import type { AtlasMaps } from "./bake.ts";

/**
 * The GPU-baked maps of a scene mesh (scene-bake.ts) for the WebGPU editor. The bake draws on the editor's WebGL
 * renderer, whose textures another device cannot sample, so each map is read back once when its bake completes,
 * every mip level as the bake made it (a cutout's coverage-keeping mips included), and uploaded to WebGPU as a texture
 * with those levels. The reads go through pixel buffers and a fence, so no frame waits for them. A map that is not a
 * render target (a canonical normal texture) is shared as it is: three uploads it to each renderer. Meshes whose maps
 * share a baked texture share its copy (`BakeBridge`).
 */
export interface BridgedAtlasMaps {
  baseColor: THREE.Texture;
  properties: THREE.Texture;
  normal: THREE.Texture;
  emissive?: THREE.Texture;
  /** By the identity `AtlasProgramLayout.liveOperations` names them with, as `AtlasMaps.live`. */
  live: Record<string, THREE.Texture>;
  dispose(): void;
}

/** One level of a texture as read back: tightly packed rows, from the texture's first row. */
export interface MipLevel { data: Uint8Array | Uint16Array; width: number; height: number }

/** The sizes of a texture's levels: its whole chain when it is sampled through mips, else its first level alone. */
export function mipSizes(width: number, height: number, mipmapped: boolean): { width: number; height: number }[] {
  const sizes = [{ width, height }];
  while (mipmapped && (width > 1 || height > 1)) {
    width = Math.max(1, width >> 1); height = Math.max(1, height >> 1);
    sizes.push({ width, height });
  }
  return sizes;
}

const mipFilters = new Set<THREE.TextureFilter>([THREE.NearestMipmapNearestFilter, THREE.NearestMipmapLinearFilter,
  THREE.LinearMipmapNearestFilter, THREE.LinearMipmapLinearFilter]);

/** Whether the texture is sampled through its mips (the bake then made its whole chain). */
export function sampledThroughMips(texture: THREE.Texture): boolean { return mipFilters.has(texture.minFilter); }

/**
 * A texture holding `levels` (first level first) as `source` is sampled: its color space, type, filters, wrapping and
 * anisotropy. Its mips are the given ones, never generated again.
 */
export function bridgedTexture(source: THREE.Texture, levels: MipLevel[]): THREE.DataTexture {
  const [first] = levels;
  const type = first.data instanceof Uint16Array ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const texture = new THREE.DataTexture(first.data, first.width, first.height, THREE.RGBAFormat, type);
  texture.name = source.name;
  texture.colorSpace = source.colorSpace;
  texture.wrapS = source.wrapS; texture.wrapT = source.wrapT;
  texture.magFilter = source.magFilter; texture.anisotropy = source.anisotropy;
  texture.flipY = false;
  texture.generateMipmaps = false;
  if (levels.length > 1) {
    texture.mipmaps = levels.map(({ data, width, height }) => ({ data, width, height })) as unknown as THREE.DataTexture["mipmaps"];
    texture.minFilter = source.minFilter;
  } else texture.minFilter = sampledThroughMips(source) ? THREE.LinearFilter : source.minFilter;
  texture.needsUpdate = true;
  return texture;
}

/**
 * The WebGPU copies of baked textures, shared by every mesh whose maps hold the same texture with the same content: a
 * copy is read once for all of them and disposed with its last user. A texture drawn again (another graph key, or a
 * context generation) is another copy; the old one stays while meshes still show it.
 */
export class BakeBridge {
  private readonly copies = new Map<string, SharedCopy>();
  private unshared = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer) {}

  /** How many copies are held. */
  get size(): number { return this.copies.size; }

  /**
   * The WebGPU textures of `maps`, or null when `current()` turns false or the context is lost before their reads
   * finish. Copies another mesh already holds or is reading are shared. Runs when a bake completes, never in a frame.
   */
  async bridge(maps: AtlasMaps, current: () => boolean): Promise<BridgedAtlasMaps | null> {
    const contents = new Map<THREE.Texture, string>();
    for (const node of maps.nodes?.nodes.values() ?? []) if (node.key) contents.set(node.texture, `${node.generation}:${node.key}`);
    const textures = [...new Set(atlasTextures(maps))].filter(texture => texture.isRenderTargetTexture);
    const held: { key: string; copy: SharedCopy }[] = [];
    const missing: { texture: THREE.Texture; copy: SharedCopy }[] = [];
    for (const texture of textures) {
      // A texture without a graph node to name its content is never shared.
      const content = contents.get(texture);
      const key = `${texture.uuid}|${content ?? `unshared:${this.unshared++}`}`;
      let copy = this.copies.get(key);
      if (!copy) {
        let settle!: (texture: THREE.DataTexture | null) => void;
        copy = { users: 0, waiters: new Set(), ready: new Promise(done => settle = done), settle };
        this.copies.set(key, copy);
        missing.push({ texture, copy });
      }
      copy.users++;
      copy.waiters.add(current);
      held.push({ key, copy });
    }
    const release = () => { for (const { key, copy } of held) this.release(key, copy); };
    if (missing.length) {
      // One read for the copies this mesh is first to want, kept going while any mesh waiting for one still wants it.
      const wanted = () => missing.some(({ copy }) => [...copy.waiters].some(waiter => waiter()));
      readTextures(this.renderer, missing.map(({ texture }) => texture), wanted).then(read => {
        for (const { texture, copy } of missing) {
          copy.texture = read?.get(texture);
          copy.settle(copy.texture ?? null);
        }
      }, error => {
        for (const { copy } of missing) copy.settle(null);
        missing[0].copy.error = error;
      });
    }
    const made = new Map<THREE.Texture, THREE.DataTexture>();
    let failed = false, error: unknown;
    for (const [index, { copy }] of held.entries()) {
      const texture = await copy.ready;
      copy.waiters.delete(current);
      if (texture) made.set(textures[index], texture);
      else { failed = true; error ??= copy.error; }
    }
    if (failed) {
      // A read given up leaves nothing to share: the next mesh to want the texture reads it again.
      for (const { key, copy } of held) if (!copy.texture && this.copies.get(key) === copy) this.copies.delete(key);
      release();
      if (error !== undefined) throw error;
      const lost = (this.renderer.getContext() as WebGL2RenderingContext).isContextLost();
      // Every other mesh waiting for the read gave up before this one joined it: this one reads it itself.
      return !lost && current() ? this.bridge(maps, current) : null;
    }
    // A read another mesh still wanted went on after this one was superseded.
    if (!current()) { release(); return null; }
    const pick = (texture: THREE.Texture): THREE.Texture => made.get(texture) ?? texture;
    let released = false;
    return {
      baseColor: pick(maps.baseColor), properties: pick(maps.properties), normal: pick(maps.normal),
      ...(maps.emissive ? { emissive: pick(maps.emissive) } : {}),
      live: Object.fromEntries(Object.entries(maps.live).map(([id, texture]) => [id, pick(texture)])),
      dispose: () => { if (!released) { released = true; release(); } },
    };
  }

  private release(key: string, copy: SharedCopy): void {
    if (--copy.users > 0) return;
    copy.texture?.dispose();
    if (this.copies.get(key) === copy) this.copies.delete(key);
  }
}

interface SharedCopy {
  users: number;
  texture?: THREE.DataTexture;
  /** The `current` of each mesh waiting for the copy's read. */
  waiters: Set<() => boolean>;
  ready: Promise<THREE.DataTexture | null>;
  settle(texture: THREE.DataTexture | null): void;
  error?: unknown;
}

function atlasTextures(maps: AtlasMaps): THREE.Texture[] {
  return [maps.baseColor, maps.properties, maps.normal, ...(maps.emissive ? [maps.emissive] : []), ...Object.values(maps.live)];
}

/**
 * Reads `maps` back from `renderer` and gives their WebGPU textures, owned by the result alone, or null when `current()`
 * turns false or the context is lost before the reads finish. Runs when a bake completes, never in a frame.
 */
export function bridgeAtlasMaps(renderer: THREE.WebGLRenderer, maps: AtlasMaps, current: () => boolean): Promise<BridgedAtlasMaps | null> {
  return new BakeBridge(renderer).bridge(maps, current);
}

type Pending = { texture: THREE.Texture; levels: { buffer: WebGLBuffer; width: number; height: number; half: "half" | "float" | false }[] };

/** Reads render-target `textures` back with their levels into WebGPU textures; null as `bridgeAtlasMaps` says. */
async function readTextures(renderer: THREE.WebGLRenderer, textures: THREE.Texture[], current: () => boolean): Promise<Map<THREE.Texture, THREE.DataTexture> | null> {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const pending: Pending[] = [];
  const framebuffer = gl.createFramebuffer()!;
  const release = () => { for (const item of pending) for (const level of item.levels) gl.deleteBuffer(level.buffer); };
  renderer.state.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  try {
    for (const texture of textures) {
      if (!texture.isRenderTargetTexture || pending.some(item => item.texture === texture)) continue;
      const handle = (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture;
      const { width, height } = texture.image as { width: number; height: number };
      if (!handle) throw new Error(`The baked ${texture.name || "map"} has no WebGL texture to read.`);
      const item: Pending = { texture, levels: [] };
      pending.push(item);
      mipSizes(width, height, sampledThroughMips(texture)).forEach((size, level) => {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, handle, level);
        // Half-float maps are read as the driver offers them: as half floats where it can, else as floats.
        let half: Pending["levels"][number]["half"] = false;
        if (texture.type === THREE.HalfFloatType) {
          half = gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE) === gl.HALF_FLOAT
            && gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_FORMAT) === gl.RGBA ? "half" : "float";
        } else if (texture.type !== THREE.UnsignedByteType || texture.format !== THREE.RGBAFormat) {
          throw new Error(`The baked ${texture.name || "map"} has a format the WebGPU preview does not read.`);
        }
        const bytes = size.width * size.height * 4 * (half === "float" ? 4 : half ? 2 : 1);
        const buffer = gl.createBuffer()!;
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, bytes, gl.STREAM_READ);
        gl.readPixels(0, 0, size.width, size.height, gl.RGBA, half === "float" ? gl.FLOAT : half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        item.levels.push({ buffer, ...size, half });
      });
    }
  } catch (error) {
    release();
    throw error;
  } finally {
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    renderer.state.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
  }
  const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  try {
    for (;;) {
      if (gl.isContextLost() || !current()) return null;
      const state = sync && gl.clientWaitSync(sync, 0, 0);
      if (state !== gl.TIMEOUT_EXPIRED) break;
      await new Promise<void>(done => setTimeout(done, 4));
    }
    const made = new Map<THREE.Texture, THREE.DataTexture>();
    for (const item of pending) {
      const levels = item.levels.map(({ buffer, width, height, half }) => {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        const count = width * height * 4;
        let data: Uint8Array | Uint16Array;
        if (half === "float") {
          const floats = new Float32Array(count);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, floats);
          data = new Uint16Array(count);
          for (let index = 0; index < count; index++) data[index] = THREE.DataUtils.toHalfFloat(floats[index]);
        } else {
          data = half ? new Uint16Array(count) : new Uint8Array(count);
          gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
        }
        return { data, width, height };
      });
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      made.set(item.texture, bridgedTexture(item.texture, levels));
    }
    return made;
  } finally {
    if (sync) gl.deleteSync(sync);
    release();
  }
}
