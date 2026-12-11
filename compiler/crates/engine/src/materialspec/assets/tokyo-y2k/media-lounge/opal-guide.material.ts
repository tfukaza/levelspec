import { defineMaterial, mul, param, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K Media Lounge colored opal diffuser","version":1,"starter":true,"tags":["tokyo-y2k","media-lounge","opal","emissive"]};

const tint = param.vec3({ default: vec3(0.26, 0.15, 0.58), range: [0, 1], label: "Diffuse opal tint (linear RGB)" });
const output = param.scalar({ default: 0.56, range: [0, 2], label: "Self-lit intensity" });

export default defineMaterial({
  name: "Media Lounge colored opal diffuser",
  base: { baseColor: tint, roughness: 0.46, metalness: 0, emissive: mul(tint, output) },
});
