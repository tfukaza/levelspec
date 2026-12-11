import { defineMaterial, param, reflectionProbe, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Distance furniture","version":1,"starter":true,"tags":["tokyo-y2k","furniture","opaque","distance"]};

const tint = param.vec3({ default: vec3(0.73, 0.74, 0.69), range: [0, 1], label: "Finish tint (linear RGB)" });
const roughness = param.scalar({ default: 0.29, range: [0.10, 1], label: "Finish roughness" });
const metalness = param.scalar({ default: 0, range: [0, 1], label: "Metallic fraction" });
const brightness = param.scalar({ default: 0.86, range: [0, 2], label: "Reflection brightness" });
const filterStrength = param.scalar({ default: 0.88, range: [0, 1], label: "Reflection filter strength" });

export default defineMaterial({
  name: "Tokyo Y2K distance furniture",
  base: { baseColor: tint, roughness, metalness },
  live: [reflectionProbe({ brightness, filterStrength })],
});
