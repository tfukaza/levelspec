import { PNG } from "pngjs";

export function compareScreenshot(reference, current, region) {
  const before = PNG.sync.read(reference), after = PNG.sync.read(current);
  if (before.width !== after.width || before.height !== after.height) throw Error("Comparison screenshots have different dimensions.");
  const [x, y, width, height] = region ?? [0, 0, before.width, before.height];
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1
    || x + width > before.width || y + height > before.height) throw Error("Comparison region must be inside both screenshots.");
  let absolute = 0, changed = 0, over8 = 0, over32 = 0, largest = 0;
  for (let row = y; row < y + height; row++) for (let col = x; col < x + width; col++) {
    const at = (row * before.width + col) * 4;
    const red = Math.abs(before.data[at] - after.data[at]);
    const green = Math.abs(before.data[at + 1] - after.data[at + 1]);
    const blue = Math.abs(before.data[at + 2] - after.data[at + 2]);
    const max = Math.max(red, green, blue);
    absolute += red + green + blue;
    if (max > 0) changed++;
    if (max > 8) over8++;
    if (max > 32) over32++;
    largest = Math.max(largest, max);
  }
  const pixels = width * height;
  return { pixels, identicalPixels: pixels - changed, pixelsOver8: over8, pixelsOver32: over32,
    meanAbsoluteRgb: absolute / (pixels * 3), maxChannelDelta: largest };
}
