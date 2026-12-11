import { add, defineMaterial, mix, mul, param, seed, sub, surface, valueNoise, vec2, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K Media Lounge sound-absorbing felt","version":1,"starter":true,"tags":["tokyo-y2k","media-lounge","fabric","acoustic"]};

const tint = param.vec3({ default: vec3(0.112, 0.088, 0.185), range: [0, 1], label: "Felt dye (linear RGB)" });
const tufts = valueNoise(mul(surface, vec2(192, 124)), seed("felt tufts"));
const fiber = valueNoise(mul(surface, vec2(74, 203)), seed("pressed felt fiber"));
const chip = valueNoise(mul(surface, 12), seed("felt dye cloud"));
const texture = add(mul(tufts, 0.64), mul(fiber, 0.36));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Media Lounge sound-absorbing felt",
  base: {
    baseColor: mul(tint, mix(0.80, 1.19, add(mul(texture, 0.70), mul(chip, 0.30)))),
    roughness: 0.90,
    metalness: 0,
    height: mul(sub(texture, 0.50), 0.0005),
  },
});
