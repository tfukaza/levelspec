import * as THREE from "three";
import { loadRenderKtx2, programTexture } from "#render-engine";
import { GLTF_FILTER, GLTF_WRAP, type TextureMinFilter, type TextureSampler, type TextureWrap } from "../model/texture-samplers.ts";
import { sha256Hex } from "../runtime/content-hash.ts";
import { PreviewTextureLevel } from "./preview-texture-level.ts";

/**
 * Anisotropic filtering of material maps in the viewer, for a build's textures and a GPU preview's alike, so a preview
 * does not change sharpness when the build replaces it.
 */
export const MAP_ANISOTROPY = 1;

interface Entry {
  texture: Promise<THREE.Texture>;
  source: Source;
  leases: Set<Set<string>>;
}

interface Source {
  key: string;
  texture: Promise<THREE.Texture>;
  views: number;
  preview: PreviewTextureLevel;
}

const minFilters: Record<TextureMinFilter, THREE.MinificationTextureFilter> = {
  [GLTF_FILTER.nearest]: THREE.NearestFilter,
  [GLTF_FILTER.linear]: THREE.LinearFilter,
  [GLTF_FILTER.nearestMipmapNearest]: THREE.NearestMipmapNearestFilter,
  [GLTF_FILTER.linearMipmapNearest]: THREE.LinearMipmapNearestFilter,
  [GLTF_FILTER.nearestMipmapLinear]: THREE.NearestMipmapLinearFilter,
  [GLTF_FILTER.linearMipmapLinear]: THREE.LinearMipmapLinearFilter,
};

const wrapping: Record<TextureWrap, THREE.Wrapping> = {
  [GLTF_WRAP.clampToEdge]: THREE.ClampToEdgeWrapping,
  [GLTF_WRAP.repeat]: THREE.RepeatWrapping,
  [GLTF_WRAP.mirroredRepeat]: THREE.MirroredRepeatWrapping,
};

/** The same pixels can have separate color and sampling views. */
export function textureViewKey(id: string, color: boolean, sampler?: TextureSampler, exact = false): string {
  const key = `${id}:${color}${exact ? ":exact" : ""}`;
  if (!sampler) return key;
  const fields = [sampler.magFilter, sampler.minFilter, sampler.wrapS, sampler.wrapT];
  return fields.every(value => value === undefined) ? key : `${key}:${fields.join(":")}`;
}

/**
 * Disposes a texture for good. three.js uploads a disposed texture again, into a new GPU texture that nothing frees,
 * whenever a program is still handed it, and its renderer does hand stale textures on: the depth material its shadow
 * pass shares between meshes keeps the last `map` it was given in the uniform when the next mesh has none
 * (`WebGLShadowMap`'s `getDepthMaterial`; `refreshUniformsCommon` sets the uniform only for a map), so the next shadow
 * map drawn after a textured scene was replaced uploaded that scene's last image once more, for good. A texture at
 * version 0 is never uploaded (`WebGLTextures.setTexture2D`): a stale reference then binds nothing.
 */
function retire(texture: THREE.Texture): void {
  texture.dispose();
  texture.version = 0;
}

/** Shares immutable decoded images across active scenes and unpublished replacements. */
export class TexturePool {
  private readonly entries = new Map<string, Entry>();
  private readonly sources = new Map<string, Source>();
  private closed = false;
  private anisotropy = MAP_ANISOTROPY;
  private density = 1;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly invalidate?: () => void) {}

  /** Only material sampler views participate. Exact shader lookup tables and
   * canonical images share the same decode while retaining their native grid. */
  async setDensity(density = 1): Promise<void> {
    if (density === this.density) return;
    this.density = density;
    for (const source of this.sources.values()) {
      if (this.density !== density || this.closed) return;
      await source.preview.set(density);
    }
  }

  /** Runtime filtering of decoded maps, independent of the authored texture or bake resolution. */
  setAnisotropy(requested = MAP_ANISOTROPY): void {
    const samples = Math.max(MAP_ANISOTROPY, Math.min(requested, this.renderer.capabilities.getMaxAnisotropy()));
    if (samples === this.anisotropy) return;
    this.anisotropy = samples;
    for (const [key, entry] of this.entries) {
      void entry.texture.then(texture => {
        if (this.entries.get(key) === entry && this.filter(texture)) texture.needsUpdate = true;
      }, () => {});
    }
  }

  private filter(texture: THREE.Texture): boolean {
    const samples = texture.magFilter === THREE.LinearFilter && texture.minFilter === THREE.LinearMipmapLinearFilter
      ? this.anisotropy : MAP_ANISOTROPY;
    if (texture.anisotropy === samples) return false;
    texture.anisotropy = samples;
    return true;
  }

  /** Retains one reference per scene lease, including while an image is still loading. */
  acquire(id: string, bytes: Uint8Array<ArrayBuffer>, mime: string, color: boolean, leases: Set<string>, sampler?: TextureSampler, exact = false): Promise<THREE.Texture> {
    if (this.closed) return Promise.reject(new Error("Texture pool is closed."));
    const sourceKey = mime + ":" + id;
    const key = textureViewKey(sourceKey, color, sampler, exact);
    let entry = this.entries.get(key);
    if (!entry) {
      let source = this.sources.get(sourceKey);
      if (!source) {
        const texture = this.decode(bytes, mime);
        source = { key: sourceKey, texture, views: 0, preview: new PreviewTextureLevel(texture, this.invalidate) };
        this.sources.set(sourceKey, source);
        const loading = source;
        void source.texture.catch(() => {
          if (this.sources.get(sourceKey) === loading) this.sources.delete(sourceKey);
        });
      }
      source.views++;
      const texture = source.texture.then(decoded => {
        const value = decoded.clone();
        value.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        value.wrapS = wrapping[sampler?.wrapS ?? GLTF_WRAP.repeat];
        value.wrapT = wrapping[sampler?.wrapT ?? GLTF_WRAP.repeat];
        if (sampler?.magFilter !== undefined)
          value.magFilter = sampler.magFilter === GLTF_FILTER.nearest ? THREE.NearestFilter : THREE.LinearFilter;
        if (sampler?.minFilter !== undefined) {
          value.minFilter = minFilters[sampler.minFilter];
          value.generateMipmaps = !("isCompressedTexture" in value && value.isCompressedTexture)
            && value.minFilter !== THREE.NearestFilter && value.minFilter !== THREE.LinearFilter;
        }
        this.filter(value);
        return exact ? value : source!.preview.add(value, this.density).then(() => value);
      });
      entry = { texture, source, leases: new Set() };
      this.entries.set(key, entry);
      const created = entry;
      void texture.catch(() => {
        if (this.entries.get(key) === created) this.discard(key, created);
      });
    }
    leases.add(key);
    entry.leases.add(leases);
    return entry.texture;
  }

  private decode(bytes: Uint8Array<ArrayBuffer>, mime: string): Promise<THREE.Texture> {
    if (mime === "image/ktx2") {
      // Compressed textures cannot flip on upload. Their texture transform samples the same rows.
      return loadRenderKtx2(this.renderer, bytes).then(value => {
        value.repeat.set(1, -1);
        value.offset.set(0, 1);
        return value;
      });
    }
    // The shared bitmap is already in upload row order with unpremultiplied channel values.
    return createImageBitmap(new Blob([bytes], { type: mime }), { imageOrientation: "flipY", premultiplyAlpha: "none", colorSpaceConversion: "none" }).then(bitmap => {
      const texture = new THREE.Texture(bitmap);
      texture.flipY = false;
      texture.addEventListener("dispose", () => bitmap.close());
      return texture;
    });
  }

  private discard(key: string, entry: Entry): void {
    this.entries.delete(key);
    for (const leases of entry.leases) leases.delete(key);
    entry.leases.clear();
    const { source } = entry;
    void entry.texture.then(view => { retire(view); source.preview.remove(view); }, () => {}).then(() => {
      if (--source.views !== 0) return;
      if (this.sources.get(source.key) === source) this.sources.delete(source.key);
      void source.texture.then(texture => texture.dispose(), () => {});
    });
  }

  /** Drops this scene's references, releasing textures after their final consumer leaves. */
  release(leases: Set<string>): void {
    for (const key of leases) {
      const entry = this.entries.get(key);
      if (entry?.leases.delete(leases) && entry.leases.size === 0) this.discard(key, entry);
    }
    leases.clear();
  }

  /** Cancels ownership of all pending and decoded images when the viewer closes. */
  dispose(): void {
    this.closed = true;
    for (const [key, entry] of this.entries) this.discard(key, entry);
  }
}

/** Cryptographic content identity lets renamed material assets retain their decoded image. */
export const imageIdentity = sha256Hex;

interface ProgramTextureView {
  pending: Promise<THREE.Texture>;
  texture?: THREE.Texture;
}

function retireProgramTexture(texture: THREE.Texture): void {
  retire(texture);
  (texture.image as ImageBitmap).close();
}

/** Program maps keep their identity across reopened projects for the lifetime of a scene's bake graph. */
export class ProgramTextureCache {
  private readonly identities = new WeakMap<Uint8Array, Promise<string>>();
  private readonly views = new Map<string, ProgramTextureView>();
  private closed = false;

  async acquire(bytes: Uint8Array, linear: boolean): Promise<THREE.Texture> {
    let identity = this.identities.get(bytes);
    if (!identity) {
      identity = imageIdentity(bytes.buffer instanceof ArrayBuffer ? bytes as Uint8Array<ArrayBuffer> : bytes.slice());
      this.identities.set(bytes, identity);
    }
    const key = textureViewKey(await identity, !linear);
    if (this.closed) throw new DOMException("Material images are closed.", "AbortError");
    let view = this.views.get(key);
    if (!view) {
      const created: ProgramTextureView = {
        pending: programTexture(bytes, linear).then(texture => {
          if (this.closed) {
            retireProgramTexture(texture);
            throw new DOMException("Material images are closed.", "AbortError");
          }
          created.texture = texture;
          return texture;
        }).catch(error => {
          this.views.delete(key);
          throw error;
        }),
      };
      this.views.set(key, created);
      view = created;
    }
    const texture = await view.pending;
    if (this.closed) throw new DOMException("Material images are closed.", "AbortError");
    return texture;
  }

  dispose(): void {
    this.closed = true;
    // Already uploaded views must be retired before the renderer clears its texture bookkeeping.
    for (const { texture } of this.views.values()) if (texture) retireProgramTexture(texture);
    this.views.clear();
  }
}
