import { FoliageWorker } from "./foliage-worker-client.ts";
import type { GrassTuftInput } from "../model/grass-tufts.ts";
import type { CanopyInput } from "./canopy.ts";
import type { PaintedMassInput } from "./painted-mass.ts";

export type FoliageAtlasInput = { kind: "leaf"; melt: number } | { kind: "branch" };

export type FoliageRequest = { kind: "canopy"; input: CanopyInput }
  | { kind: "canopy-stamp"; input: null }
  | { kind: "stroke-normals"; input: { clumpLeaves: number } }
  | { kind: "foliage-atlas"; input: FoliageAtlasInput }
  | { kind: "mass"; input: PaintedMassInput }
  | { kind: "grass"; input: GrassTuftInput };

export interface FoliageCompiler {
  prepare(input: FoliageRequest, signal: AbortSignal): Promise<ArrayBuffer>;
  close(): void;
}

export class BrowserFoliageCompiler extends FoliageWorker<FoliageRequest> implements FoliageCompiler {
  constructor() {
    super(() => new Worker(new URL("./foliage-worker.ts", import.meta.url), { type: "module" }));
  }
}
