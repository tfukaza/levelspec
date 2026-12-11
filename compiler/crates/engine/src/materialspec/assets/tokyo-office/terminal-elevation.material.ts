import { defineMaterial, param, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo office · Distant elevation paint","version":1,"starter":true,"tags":["tokyo-office","facade","lod"]};

const tint = param.vec3({ default: vec3(0.49, 0.54, 0.57), range: [0, 1], label: "Elevation tint (linear RGB)" });
const roughness = param.scalar({ default: 0.72, range: [0, 1], label: "Roughness" });

export default defineMaterial({
  name: "Distant elevation paint",
  base: { baseColor: tint, roughness, metalness: 0 },
});
