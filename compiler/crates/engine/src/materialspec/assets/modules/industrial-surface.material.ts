import { add, div, fbm, mul, noise, sub, vec2 } from "@superspec/material/v1";
import type { Scalar, ScalarInput, Vec2, Vec3 } from "@superspec/material/v1";

// Surface coordinates and scale are in meters.
export const grain = (p: Vec2, length: ScalarInput, key: ScalarInput): Scalar =>
  fbm(div(p, length), key, 3);
export const strokes = (p: Vec2, width: ScalarInput, length: ScalarInput, key: ScalarInput): Scalar =>
  noise(vec2(div(p.x, width), div(p.y, length)), key);
export const tintVariation = (color: Vec3, amount: ScalarInput, field: ScalarInput): Vec3 =>
  mul(color, add(1, mul(amount, sub(mul(field, 2), 1))));
