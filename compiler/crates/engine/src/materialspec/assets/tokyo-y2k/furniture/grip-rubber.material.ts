import { defineMaterial, mix, mul, object, param, seed, sub, valueNoise, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Charcoal grip rubber","version":1,"starter":true,"tags":["tokyo-y2k","furniture","rubber","trim"]};

const tint = param.vec3({ default: vec3(0.028, 0.035, 0.045), range: [0, 1], label: "Rubber tint (linear RGB)" });
const grain = valueNoise(mul(object, 510), seed("fine grip grain"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo Y2K grip rubber",
  base: {
    baseColor: mul(tint, mix(0.88, 1.12, grain)),
    roughness: mix(0.69, 0.77, grain),
    height: mul(sub(grain, 0.5), 0.000043),
    metalness: 0,
  },
});
