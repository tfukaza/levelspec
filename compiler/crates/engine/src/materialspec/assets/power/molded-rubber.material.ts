import { add, clamp, defineMaterial, div, fbm, mix, mul, param, seed, sub, surface, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Industrial molded rubber","version":1,"starter":true,"tags":["rubber","industrial"]};

const tint = param.vec3({ default: vec3(0.034, 0.030, 0.042), range: [0, 1], label: "Rubber tint (linear RGB)" });
const roughness = param.scalar({ default: 0.42, range: [0.15, 0.9], label: "Roughness" });
const grainSize = param.scalar({ default: 0.0035, range: [0.001, 0.014], unit: "m", label: "Mold grain size" });
const relief = param.scalar({ default: 0.000035, range: [0, 0.0002], unit: "m", label: "Mold grain relief" });

const grain = fbm(div(surface, grainSize), seed("mold-grain"), 3);
const bloom = fbm(div(surface, 0.064), seed("rubber-bloom"), 2);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Industrial molded rubber",
  base: {
    baseColor: mul(tint, mul(mix(0.96, 1.04, bloom), mix(0.92, 1.08, grain))),
    roughness: clamp(add(roughness, mul(sub(grain, 0.5), 0.12)), 0, 1),
    metalness: 0,
    height: mul(sub(grain, 0.5), relief),
  },
});
