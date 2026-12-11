import { defineMaterial, mul, param, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Warm opal light diffuser","version":1,"starter":true,"tags":["tokyo-y2k","sculpted-white","opal","lighting"]};

const tint = param.vec3({default: vec3(0.91, 0.87, 0.74), range: [0, 1], label: "Opal tint (linear RGB)"});
const output = param.scalar({default: 0.58, range: [0, 1], label: "Diffuser emission"});

export default defineMaterial({
  name: "Sculpted white opal diffuser",
  base: {
    baseColor: tint,
    roughness: 0.38,
    metalness: 0,
    emissive: mul(tint, output),
  },
});
