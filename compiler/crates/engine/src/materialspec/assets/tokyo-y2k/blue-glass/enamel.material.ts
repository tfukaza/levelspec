import {
  defineMaterial, param, smoothstep, sub, vec3,
} from "@superspec/material/v1";
import { glazedColor, glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Y2K Blue Glass · Powder enamel","version":1,"starter":true,"tags":["tokyo-y2k","blue-glass","enamel","ceiling"]};

const tint = param.vec3({ default: vec3(0.79, 0.83, 0.84), range: [0, 1], label: "Enamel tint (linear RGB)" });
const roughness = param.scalar({ default: 0.58, range: [0.22, 0.9], label: "Sheen" });
const glaze = sub(1, smoothstep(0.43, 0.65, roughness));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Y2K powder enamel",
  base: {
    baseColor: glazedColor(tint, glaze),
    roughness: glazedRoughness(roughness, glaze),
    metalness: 0.04,
  },
});
