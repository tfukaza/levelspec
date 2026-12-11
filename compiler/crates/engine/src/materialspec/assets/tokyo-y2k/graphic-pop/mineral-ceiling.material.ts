import {
  add, defineMaterial, mix, mul, param, seed, sub, surface, valueNoise, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K Graphic Pop acoustic ceiling tile","version":1,"starter":true,"tags":["tokyo-y2k","graphic-pop","acoustic","ceiling"]};

const tint = param.vec3({ default: vec3(0.79, 0.755, 0.71), range: [0, 1], label: "Mineral fiber tint (linear RGB)" });
const mineralGrain = valueNoise(mul(surface, 187), seed("pressed mineral grains"));
const mottle = valueNoise(mul(surface, 21), seed("surface coating"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Graphic Pop acoustic ceiling tile",
  base: {
    baseColor: mul(tint, mix(0.90, 1.02, add(mul(mineralGrain, 0.7), mul(mottle, 0.3)))),
    roughness: 0.83,
    height: mul(sub(mineralGrain, 0.5), 0.00029),
    metalness: 0,
  },
});
