import { add, clamp, div, dot, mix, mul, smoothstep, sub, vec2, vec3, voronoiColor } from "@superspec/material/v1";
import type { Scalar, ScalarInput, Vec2, Vec3 } from "@superspec/material/v1";
import { fractal, fracture } from "@standard/modules/noise.material";

const multiscale = (at: Vec2, detail: ScalarInput, key: ScalarInput): Scalar =>
  clamp(add(
    mix(fracture(at, 0.95, key), fractal(add(mul(at, 3.45), vec2(5.2, 11.7)), key), mul(detail, 0.65)),
    mul(sub(fractal(add(mul(at, 9.4), vec2(19.1, 31.4)), key), 0.5), mul(detail, 0.24)),
  ), 0, 1);

// Accent several contours while retaining the underlying shades between them.
const accentContours = (field: Scalar, detail: ScalarInput): Scalar =>
  mix(field, div(add(
    add(smoothstep(0.27, 0.30, field), smoothstep(0.465, 0.495, field)),
    smoothstep(0.64, 0.67, field),
  ), 3), mul(detail, 0.6));

export const concreteHueFractal = (at: Vec2, detail: ScalarInput, key: ScalarInput): Scalar =>
  accentContours(multiscale(at, detail, key), detail);

// Sample the existing grayscale variation texture independently of the pigment field.
export const concreteHueBlurMask = (at: Vec2, scale: ScalarInput, key: ScalarInput): Scalar =>
  smoothstep(0.13, 0.51, voronoiColor("@standard/textures/concrete-hue-blur-noise.png",
    div(at, scale), key, 1.25, 0, 0.34, 0, vec2(0.12, 0.14)).x);

const soften = (at: Vec2, center: ScalarInput, u: Vec2, v: Vec2, detail: ScalarInput, key: ScalarInput): Scalar =>
  add(mul(center, 0.4), mul(add(
    add(concreteHueFractal(add(at, u), detail, key), concreteHueFractal(sub(at, u), detail, key)),
    add(concreteHueFractal(add(at, v), detail, key), concreteHueFractal(sub(at, v), detail, key)),
  ), 0.15));

export const blurConcreteHue = (at: Vec2, center: ScalarInput, radius: ScalarInput, detail: ScalarInput, key: ScalarInput): Scalar =>
  soften(at, center, mul(vec2(0.92388, 0.38268), radius), mul(vec2(-0.38268, 0.92388), radius), detail, key);

const luminance = (color: Vec3): Scalar => dot(color, vec3(0.2126, 0.7152, 0.0722));
const chromaOnly = (direction: Vec3): Vec3 => sub(direction, vec3(luminance(direction)));

export const concreteHueOffset = (color: Vec3, field: ScalarInput, amount: ScalarInput): Vec3 =>
  mul(chromaOnly(vec3(0.8, 0.07, -0.55)), mul(luminance(color), mul(amount, sub(mul(field, 2), 1))));
