// Mapped cast concrete. Pigment and polish are independent inputs in world meters.
import {
  abs, add, clamp, defineMaterial, div, dot, floor, ge, max, mix, mul, normal,
  param, sampleData, seed, select, smoothstep, sub, vec2, vec3, world,
} from "@superspec/material/v1";
import { fractal } from "@standard/modules/noise.material";

export const meta = {"label":"Mapped cast concrete","starter":true,"version":1};

const gray = param.vec3({ default: vec3(0.36, 0.37, 0.37), range: [0, 1], label: "Base concrete gray (linear RGB)" });
const cool = param.vec3({ default: vec3(0.345, 0.374, 0.381), range: [0, 1], label: "Cool tint (linear RGB)" });
const warm = param.vec3({ default: vec3(0.44, 0.37, 0.29), range: [0, 1], label: "Warm tint (linear RGB)" });
const hueStrength = param.scalar({ default: 0.42, range: [0, 1], label: "Hue variation strength" });
const toneStrength = param.scalar({ default: 0.10, range: [0, 0.5], label: "Brightness variation strength" });
const patternScale = param.scalar({ default: 2.7, range: [0.5, 12], unit: "m", label: "Pattern width" });

const coverage = param.scalar({ default: 0.62, range: [0, 1], label: "Shiny area threshold" });
const polishScale = param.scalar({ default: 0.64, range: [0.12, 4], unit: "m", label: "Shiny patch size" });
const polishFeather = param.scalar({ default: 0.18, range: [0.02, 0.5], label: "Shiny patch edge softness" });
const maximumShine = param.scalar({ default: 0.23, range: [0, 1], label: "Maximum shine" });

const facing = abs(normal);
const horizontal = ge(facing.z, max(facing.x, facing.y));
const acrossY = ge(facing.y, facing.x);
const plane = select(horizontal, vec2(world.x, world.y), select(acrossY, vec2(world.x, world.z), vec2(world.y, world.z)));

// Mirror over each tile edge to continue the composite across large receivers.
const coordinate = div(add(plane, vec2(0.4, 0)), vec2(patternScale, mul(patternScale, div(2.6, 2.7))));
const halfTile = mul(coordinate, 0.5);
const folded = sub(1, abs(sub(mul(sub(halfTile, floor(halfTile)), 2), 1)));
const signal = sampleData("textures/standard-concrete-v1-variation.png", folded).x;
const variation = clamp(div(sub(signal, 0.22), 0.62), 0, 1);

const weights = vec3(0.2126, 0.7152, 0.0722);
const tint = mix(cool, warm, variation);
const chroma = sub(tint, vec3(dot(tint, weights)));
const brightness = add(1, mul(toneStrength, sub(mul(variation, 2), 1)));
const concreteColor = mul(add(gray, mul(chroma, hueStrength)), brightness);

// A separate seeded field controls dielectric highlight sharpness.
const polishPattern = fractal(div(plane, polishScale), seed("concrete-polish-fractal"));
const polishField = smoothstep(0.18, 0.82, polishPattern);
const threshold = sub(1, mul(add(1, polishFeather), coverage));
const polishMask = smoothstep(0, polishFeather, sub(polishField, threshold));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Mapped cast concrete",
  base: {
    baseColor: clamp(concreteColor, 0, 1),
    roughness: mix(0.88, 0.04, mul(maximumShine, polishMask)),
    metalness: 0,
  },
});
