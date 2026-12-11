import type { FoliageAtlasInput } from "../runtime/foliage-compiler.ts";

export type PaintFoliageAtlas = (input: FoliageAtlasInput) => Promise<ArrayBuffer>;
type PackedAtlas = Promise<Uint8Array<ArrayBuffer> | undefined> | undefined;

/** Load the exact linear texture bytes without color conversion or premultiplication. */
export async function readFoliageAtlas(url: URL, byteLength: number, encoding: "gzip" | "raw" = "gzip"): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw Error("The prepared foliage atlas is unavailable.");
  const stream = encoding === "gzip" ? response.body.pipeThrough(new DecompressionStream("gzip")) : response.body;
  const reader = stream.getReader();
  const pixels = new Uint8Array(byteLength);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > pixels.byteLength) {
        await reader.cancel();
        throw Error("The prepared foliage atlas exceeds its byte allowance.");
      }
      pixels.set(value, offset);
      offset += value.byteLength;
    }
  } finally { reader.releaseLock(); }
  if (offset !== pixels.byteLength) throw Error("The prepared foliage atlas is incomplete.");
  return pixels;
}

export function prefetchFoliageAtlas(url: URL, byteLength: number): PackedAtlas {
  if (typeof DecompressionStream === "undefined") return undefined;
  return readFoliageAtlas(url, byteLength).catch(() => undefined);
}

/** Keep the prefetched bytes and pending upload shared across scene staging. */
export function foliageAtlasLoader(readPacked: () => PackedAtlas) {
  let packed: PackedAtlas;
  let loading: { paint?: PaintFoliageAtlas; done: Promise<void> } | undefined;

  function prefetch() {
    if (!loading) packed ??= readPacked();
    return packed;
  }

  async function ready(paint: PaintFoliageAtlas | undefined, load: (packed: PackedAtlas) => Promise<void>): Promise<void> {
    for (;;) {
      const pending = loading ??= { paint, done: load(prefetch()) };
      try {
        await pending.done;
        delete pending.paint;
        packed = undefined;
        return;
      }
      catch (error) {
        if (loading === pending) { loading = undefined; packed = undefined; }
        // A later scene waiting on the same asset can outlive the earlier request's owner.
        if (pending.paint === paint || !(error instanceof DOMException && error.name === "AbortError")) throw error;
      }
    }
  }

  return { prefetch, ready };
}

/** Older and compiler-free hosts can still paint locally. Cancelled scene work propagates. */
export async function paintFoliageAtlas(paint: PaintFoliageAtlas | undefined, input: FoliageAtlasInput, byteLength: number): Promise<Uint8Array<ArrayBuffer> | undefined> {
  if (!paint) return undefined;
  try {
    const pixels = await paint(input);
    if (pixels.byteLength === byteLength) return new Uint8Array(pixels);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
  }
  return undefined;
}
