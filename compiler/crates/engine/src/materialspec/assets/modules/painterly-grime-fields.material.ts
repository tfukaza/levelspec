import {
  abs, add, div, footprint, ge, max, mul, normal, select, smoothstep, sub, vec2, world,
} from "@superspec/material/v1";
import type { Scalar, ScalarInput, Vec2 } from "@superspec/material/v1";

const facing = abs(normal);
const horizontal = ge(facing.z, max(facing.x, facing.y));
const front = ge(facing.y, facing.x);
const plane = select(horizontal, vec2(world.x, world.y),
  select(front, vec2(world.x, world.z), vec2(world.y, world.z)));
const depth = select(horizontal, world.z, select(front, world.y, world.x));
export const grimePlane = add(plane, mul(vec2(0.38, 0.67), depth));

// Keep the deposits centered on the same field as detail declines. Softer
// shoulders and weaker erosion let neighboring strokes read as one mass.
const shoulder = (field: Scalar, edge: Scalar, fade: Scalar): Scalar =>
  smoothstep(edge, add(edge, fade), field);
export const painterlyCoverage = (
  field: ScalarInput, threshold: ScalarInput, softness: ScalarInput,
  erosion: ScalarInput, detail: ScalarInput,
): Scalar => shoulder(add(field, mul(detail, erosion)),
  sub(threshold, mul(sub(1, detail), 0.033)), add(softness, mul(sub(1, detail), 0.063)));

export const centered = (field: ScalarInput): Scalar => sub(field, 0.5);
export const brushSpace = (patchScale: ScalarInput, slope: ScalarInput): Vec2 =>
  div(vec2(grimePlane.x, sub(grimePlane.y, mul(slope, grimePlane.x))), patchScale);

// Let coarse bakes drop marks that no longer have several samples across them.
export const resolvedGrain = (patchScale: ScalarInput, cells: ScalarInput): Scalar =>
  sub(1, smoothstep(0.16, 0.36, div(mul(footprint, cells), patchScale)));
