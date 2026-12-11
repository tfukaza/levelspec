import { defineMaterial, param, reflectionProbe, vec3 } from "@superspec/material/v1";
import { glazedColor, glazedRoughness } from "./glaze-variation.material";

export const meta = {"label":"Tokyo Y2K · Hand-finished gloss","version":1,"starter":true,"tags":["tokyo-y2k","enamel","gloss","painterly"]};

const tint = param.vec3({ default: vec3(0.48, 0.61, 0.67), range: [0, 1], label: "Finish tint (linear RGB)" });
const roughness = param.scalar({ default: 0.31, range: [0.08, 0.7], label: "Base roughness" });
const metalness = param.scalar({ default: 0, range: [0, 1], label: "Metalness" });
const glaze = param.scalar({ default: 1, range: [0, 1.5], label: "Pigment and sheen variation" });
const probeBrightness = param.scalar({ default: 0.97, range: [0, 4], label: "Reflection brightness" });
const probeFilterStrength = param.scalar({ default: 0.91, range: [0, 1], label: "Reflection softness" });

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo Y2K hand-finished gloss",
  base: {
    baseColor: glazedColor(tint, glaze),
    roughness: glazedRoughness(roughness, glaze),
    metalness,
  },
  live: [reflectionProbe({ brightness: probeBrightness, filterStrength: probeFilterStrength })],
});
