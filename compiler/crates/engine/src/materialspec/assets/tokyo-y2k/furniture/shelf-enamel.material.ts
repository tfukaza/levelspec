import { defineMaterial, param, vec3 } from "@superspec/material/v1";
import { glazedColor, glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Tokyo Y2K · Smooth shelf enamel","version":1,"starter":true,"tags":["tokyo-y2k","furniture","shelves","smooth","enamel"]};

const tint = param.vec3({ default: vec3(0.55, 0.60, 0.66), range: [0, 1], label: "Enamel tint (linear RGB)" });
const roughness = param.scalar({ default: 0.37, range: [0.24, 0.62], label: "Enamel roughness" });

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo Y2K smooth shelf enamel",
  base: { baseColor: glazedColor(tint, 0.43), roughness: glazedRoughness(roughness, 0.43), metalness: 0 },
});
