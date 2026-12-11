import { add, clamp, div, max, min, mix, mul, seed, smoothstep, sub, valueNoise, vec2 } from "@superspec/material/v1";
import type { Scalar, ScalarInput, Vec2 } from "@superspec/material/v1";
import { fractal } from "@standard/modules/noise.material";

const tailThreshold = (at: Vec2, density: ScalarInput): Scalar =>
  add(mix(0.865, 0.59, density),
    mul(sub(0.5, valueNoise(mul(at, 12), seed("concrete-pore-spacing"))), 0.07));

const freckles = (at: Vec2, size: ScalarInput, cutoff: ScalarInput): Scalar =>
  smoothstep(cutoff, add(cutoff, 0.11), fractal(div(at, size), seed("concrete-air-pores")));

export const poreFreckles = (at: Vec2, size: ScalarInput, density: ScalarInput): Scalar =>
  mul(smoothstep(0, 0.025, density), freckles(at, size, tailThreshold(at, density)));

export const poreRecess = (mask: ScalarInput, depth: ScalarInput, size: ScalarInput, sampleFootprint: ScalarInput): Scalar =>
  sub(0, mul(mul(depth, mask), sub(1, smoothstep(0.12, 0.65, div(sampleFootprint, size)))));

// Fit the original 24 cm map to a typical face. Beyond that span, keep
// sampling the continuous fractal so larger faces grow without repeating it.
const poreSpan = (length: ScalarInput): Scalar => clamp(length, 0.001, 3.2);
const mapPosition = (at: Vec2, origin: Vec2, extent: Vec2): Vec2 =>
  add(vec2(0.72, 1.66), mul(div(sub(at, origin), extent), 0.24));

export const facePoreRecess = (at: Vec2, origin: Vec2, extent: Vec2, size: ScalarInput,
  density: ScalarInput, depth: ScalarInput, sampleFootprint: ScalarInput): Scalar =>
  poreRecess(poreFreckles(mapPosition(at, origin, vec2(poreSpan(extent.x), poreSpan(extent.y))), size, density),
    depth, size, mul(sampleFootprint, div(0.24, poreSpan(min(extent.x, extent.y)))));
