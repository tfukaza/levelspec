import sharp from "sharp";
import { compareScreenshot } from "../perf/compare-screenshot.mjs";

export function blurLodScreenshot(bytes, sigma) {
  if (!Number.isFinite(sigma) || sigma < 0.3 || sigma > 1000) {
    throw Error("Blur sigma must be between 0.3 and 1000 pixels.");
  }
  return sharp(bytes).blur(sigma).png().toBuffer();
}

export async function compareLodScreenshot(reference, candidate, region, sigma) {
  const raw = compareScreenshot(reference, candidate, region);
  if (sigma === undefined) return raw;
  // Blur the original canvas before applying the comparison crop, so the filter
  // samples the same context at the crop edge as it does in the full view.
  const blurred = await Promise.all([reference, candidate].map(bytes => blurLodScreenshot(bytes, sigma)));
  return { raw, blurSigmaPixels: sigma, blurred: compareScreenshot(...blurred, region) };
}
