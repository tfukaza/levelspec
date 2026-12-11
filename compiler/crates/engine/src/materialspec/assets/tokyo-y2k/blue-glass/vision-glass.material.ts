import { defineMaterial, param, reflectionProbe, sub, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Y2K Blue Glass · Clear vision glass","version":1,"starter":true,"tags":["tokyo-y2k","blue-glass","glass","curtain-wall"],"draftBlend":true};

const tint = param.vec3({
  default: vec3(0.28, 0.42, 0.52),
  range: [0, 1],
  label: "Glass tint (linear RGB)",
});
const clarity = param.scalar({ default: 0.9, range: [0.78, 0.96], label: "See-through" });

export default defineMaterial({
  name: "Y2K clear vision glass",
  doubleSided: true,
  base: {
    baseColor: tint,
    opacity: sub(1, clarity),
    roughness: 0.18,
    metalness: 0,
  },
  live: [reflectionProbe({ brightness: 0.24, filterStrength: 0.86, verticalScale: 1 })],
});
