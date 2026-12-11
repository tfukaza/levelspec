import { defineMaterial, param, vec3 } from "@superspec/material/v1";

const tint = param.vec3({ default: vec3(0.72, 0.73, 0.75), range: [0, 1], label: "Tint (linear RGB)" });
const roughness = param.scalar({ default: 0.48, range: [0, 1], label: "Roughness" });
const metalness = param.scalar({ default: 0, range: [0, 1], label: "Metalness" });

export default defineMaterial({
  name: "Garage diagram finish",
  base: { baseColor: tint, roughness, metalness },
});
