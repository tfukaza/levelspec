import { defineMaterial, mix, mul, object, param, reflectionProbe, seed, valueNoise, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Smoked monitor polymer","version":1,"starter":true,"tags":["tokyo-y2k","furniture","plastic","crt","translucent"],"draftBlend":true};

const tint = param.vec3({ default: vec3(0.072, 0.212, 0.262), range: [0, 1], label: "Molded tint (linear RGB)" });
const coverage = param.scalar({ default: 0.69, range: [0.56, 0.88], label: "Smoked polymer opacity" });
const flow = valueNoise(mul(object, 17), seed("smoked polymer flow"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo Y2K smoked monitor polymer",
  base: {
    baseColor: mul(tint, mix(0.99, 1.01, flow)),
    roughness: 0.31,
    opacity: coverage,
    metalness: 0,
  },
  live: [reflectionProbe({ brightness: 0.77, filterStrength: 0.96 })],
});
