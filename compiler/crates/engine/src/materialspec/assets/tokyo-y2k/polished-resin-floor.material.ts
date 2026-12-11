import { add, defineMaterial, mix, mul, param, reflectionProbe, seed, sub, valueNoise, vec3, world } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Polished mineral resin floor","version":1,"starter":true,"tags":["tokyo-y2k","floor","mineral","resin","gloss"]};

const tint = param.vec3({ default: vec3(0.41, 0.43, 0.45), range: [0, 1], label: "Tint (linear RGB)" });
const roughness = param.scalar({ default: 0.21, range: [0.07, 0.46], label: "Surface roughness" });
const probeBrightness = param.scalar({ default: 0.58, range: [0, 3], label: "Room reflection strength" });
const probeFilterStrength = param.scalar({ default: 0.72, range: [0, 2], label: "Reflection filtering" });
const relief = param.scalar({ default: 0.00055, range: [0, 0.001], unit: "m", label: "Levelling variation" });

// The same metre-scale field runs across installation modules. Sub-millimetre
// levelling variation bends long highlights without adding grain to the reflection.
const levelling = sub(valueNoise(mul(world, vec3(1.3, 1.7, 1)), seed("resin levelling")), 0.5);
const pigment = valueNoise(mul(world, vec3(6.1, 6.1, 1)), seed("mineral pigment"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo Y2K polished mineral resin floor",
  base: {
    baseColor: mul(tint, mix(0.971, 1.029, pigment)),
    roughness: add(roughness, mul(levelling, 0.014)),
    metalness: 0,
    height: mul(levelling, relief),
  },
  live: [reflectionProbe({ brightness: probeBrightness, filterStrength: probeFilterStrength })],
});
