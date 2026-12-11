import { defineMaterial, mul, param, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Y2K Blue Glass · Opal fluorescent diffuser","version":1,"starter":true,"tags":["tokyo-y2k","blue-glass","lighting","ceiling"]};

const glow = param.scalar({ default: 1.6, range: [0, 3], label: "Diffuser emission" });
const tint = param.vec3({ default: vec3(0.84, 0.91, 0.96), range: [0, 1], label: "Diffuser tint (linear RGB)" });

export default defineMaterial({
  name: "Y2K opal fluorescent diffuser",
  base: { baseColor: tint, roughness: 0.4, metalness: 0, emissive: mul(tint, glow) },
});
