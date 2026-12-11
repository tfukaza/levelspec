import { buildFittedParcel, type PriorFit } from "./site-plaza-build.ts";
import type { PlazaParcelRequest } from "../tools/plaza-generator/fitted-plaza.ts";

/** Fit one authored parcel off the UI thread. */
self.onmessage = async ({ data }: MessageEvent<{request: PlazaParcelRequest; prior?: PriorFit}>) => {
  try {
    self.postMessage({ geometry: await buildFittedParcel(data.request, data.prior) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
