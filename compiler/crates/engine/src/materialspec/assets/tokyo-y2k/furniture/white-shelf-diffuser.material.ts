import { defineMaterial, mul, param, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Bright white shelf diffuser","version":1,"starter":true,"tags":["tokyo-y2k","furniture","shelves","indirect-lighting","opal","emissive"]};

const output = param.scalar({ default: 5.5, range: [0, 8], label: "White light output" });

export default defineMaterial({
  name: "Tokyo Y2K bright white shelf diffuser",
  base: {
    baseColor: vec3(0.80, 0.81, 0.80),
    roughness: 0.46,
    metalness: 0,
    emissive: mul(vec3(1), output),
  },
});
