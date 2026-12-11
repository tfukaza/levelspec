import { TextureSource, type Texture } from "three";

type Level = Pick<Texture, "source" | "mipmaps"> & { release?: () => void };

/** Sampler views of a decoded image share its preview pixels. Editable material
 * inputs and render targets retain their source resolution. */
export class PreviewTextureLevel {
  private readonly views = new Set<Texture>();
  private density = 1;
  private revision = 0;
  private pending?: Promise<void>;
  private level?: Level;

  constructor(private readonly original: Promise<Texture>, private readonly invalidate?: () => void) {}

  async add(view: Texture, density: number): Promise<void> {
    this.views.add(view);
    await this.set(density);
    if (this.level && this.views.has(view)) this.bind(view, this.level);
  }

  remove(view: Texture): void {
    this.views.delete(view);
    if (this.views.size) return;
    this.revision++;
    this.level?.release?.();
    this.level = undefined;
    this.density = 1;
    this.pending = undefined;
  }

  set(density: number): Promise<void> | undefined {
    if (!this.views.size || this.density === density) return this.pending;
    this.density = density;
    const revision = ++this.revision;
    return this.pending = this.original.then(async original => {
      if (revision !== this.revision) return;
      let level: Level;
      try { level = await this.choose(original, density); }
      catch (error) {
        if (revision === this.revision) console.warn("Could not resize this preview texture. Keeping its resident detail.", error);
        return;
      }
      if (revision !== this.revision) { level.release?.(); return; }
      for (const view of this.views) this.bind(view, level);
      this.level?.release?.();
      this.level = level;
      this.invalidate?.();
    });
  }

  private bind(view: Texture, level: Level) {
    if (view.source === level.source) return;
    view.dispose();
    view.source = level.source;
    view.mipmaps = level.mipmaps;
    view.needsUpdate = true;
  }

  private async choose(original: Texture, density: number): Promise<Level> {
    const image = original.image as { width: number; height: number };
    if (density < 1 && image?.width && image.height) {
      const width = Math.max(1, Math.floor(image.width * density)), height = Math.max(1, Math.floor(image.height * density));
      const mips = original.mipmaps;
      if (mips?.length) {
        const index = mips.findIndex(mip => mip.width <= width && mip.height <= height);
        if (index > 0) return { source: new TextureSource(mips[index]), mipmaps: mips.slice(index) };
        if (index < 0) console.warn(`Preview texture has no mip at or below the requested ${width} × ${height} ceiling.`);
      } else if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) {
        const bitmap = await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: "high",
          premultiplyAlpha: "none", colorSpaceConversion: "none" });
        return { source: new TextureSource(bitmap), mipmaps: [], release: () => bitmap.close() };
      }
    }
    return { source: original.source, mipmaps: original.mipmaps };
  }
}
