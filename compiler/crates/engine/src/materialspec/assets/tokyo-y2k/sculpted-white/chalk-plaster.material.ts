import { add, defineMaterial, mix, mul, param, seed, sub, valueNoise, vec3, world } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Chalk-white molded plaster","version":1,"starter":true,"tags":["tokyo-y2k","sculpted-white","plaster"]};

const tint = param.vec3({default: vec3(0.80695, 0.75294, 0.64448), range: [0, 1], label: "Plaster tint (linear RGB)"});
const roughness = param.scalar({default: 0.73, range: [0.38, 0.95], label: "Troweled finish roughness"});

// Soft variation in the skim, with submillimetre relief on every return. Both fields are
// measured in world metres, so one skim runs across a wall and the pieces joined to it.
const skim = valueNoise(mul(world, 7), seed("plaster-skim"));
const grain = valueNoise(mul(world, 340), seed("plaster-grain"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Sculpted white molded plaster",
  base: {
    baseColor: mul(tint, mix(0.965, 1.02, skim)),
    roughness: add(roughness, mul(sub(grain, 0.5), 0.06)),
    metalness: 0,
    height: mul(sub(grain, 0.5), 0.00008),
  },
});
