import { add, clamp, div, gt, max, min, mix, mul, select, smoothstep, sub } from "@superspec/material/v1";
import type { Scalar, ScalarInput } from "@superspec/material/v1";

const targetPixels = (nominalArea: ScalarInput): Scalar =>
  mix(0.90, 1.55, div(nominalArea, add(nominalArea, 4)));

const brushWidth = (baseWidth: ScalarInput, pixel: ScalarInput, nominalPixels: ScalarInput): Scalar =>
  clamp(mul(targetPixels(mul(nominalPixels, nominalPixels)), pixel), mul(baseWidth, 0.2), min(0.12, mul(baseWidth, 2.5)));

const adjustedWidth = (baseWidth: ScalarInput, pixel: ScalarInput): Scalar =>
  brushWidth(baseWidth, pixel, div(baseWidth, pixel));

/**
 * Blends a physical edge band toward a narrow brush width in screen pixels.
 * A shader supplies meters per pixel. A baked caller can use zero adjustment
 * to keep a physical width independent of its bake density.
 */
export const screenEdgeWidth = (
  baseWidth: ScalarInput,
  adjustment: ScalarInput,
  metersPerPixel: ScalarInput,
): Scalar => mix(baseWidth, adjustedWidth(baseWidth, max(0.00001, metersPerPixel)), adjustment);

const unitArea = (t: Scalar): Scalar => mul(t, add(1, mul(mul(t, t), sub(mul(0.5, t), 1))));
const edgeArea = (at: Scalar, width: Scalar): Scalar => mul(width, unitArea(clamp(div(at, width), 0, 1)));
const averageEdge = (width: Scalar, from: Scalar, to: Scalar): Scalar =>
  clamp(div(sub(edgeArea(to, width), edgeArea(from, width)), max(sub(to, from), 0.0001)), 0, 1);

/** Integrate a smooth metric edge over the bake footprint so thin rims survive coarse atlases. */
export const filteredEdgeBand = (distance: Scalar, width: Scalar, metersPerTexel: Scalar): Scalar =>
  select(gt(metersPerTexel, 0.0001),
    averageEdge(width, max(0, sub(distance, mul(metersPerTexel, 0.5))), add(distance, mul(metersPerTexel, 0.5))),
    sub(1, smoothstep(0, width, distance)));

/** Distance in physical band widths, with a small allowance for chart-edge texel centers. */
export const glintDistance = (distance: Scalar, width: Scalar, metersPerTexel: Scalar): Scalar =>
  clamp(div(sub(distance, min(mul(metersPerTexel, 0.24), mul(width, 0.6))), width), -0.6, 4);
