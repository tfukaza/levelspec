import { leafCardAtlas } from "./leaf-cards.ts";

/** Prepares the leaf-card atlas and its normals off the page's thread. */
export interface FoliageTextureJob { grid: number; size: number; seed: number; melt: number }
export type FoliageTextureResult = { pigment: ArrayBuffer; normals: ArrayBuffer } | { error: string };

self.onmessage = (event: MessageEvent<FoliageTextureJob>) => {
  const { grid, size, seed, melt } = event.data;
  const worker = self as unknown as Worker;
  try {
    const atlas = leafCardAtlas(grid, size, seed, melt);
    const pigment = atlas.data.buffer as ArrayBuffer, normals = atlas.normals.buffer as ArrayBuffer;
    worker.postMessage({ pigment, normals } satisfies FoliageTextureResult, [pigment, normals]);
  } catch (error) {
    worker.postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies FoliageTextureResult);
  }
};
