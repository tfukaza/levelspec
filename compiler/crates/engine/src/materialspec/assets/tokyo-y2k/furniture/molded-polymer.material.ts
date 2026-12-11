import {
  defineMaterial, mix, param, reflectionProbe, smoothstep, vec3,
} from "@superspec/material/v1";
import { glazedColor, glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Tokyo Y2K · Molded polymer","version":1,"starter":true,"tags":["tokyo-y2k","furniture","plastic","satin"]};

const tint = param.vec3({ default: vec3(0.77, 0.80, 0.82), range: [0, 1], label: "Polymer tint (linear RGB)" });
const roughness = param.scalar({ default: 0.27, range: [0.16, 0.59], label: "Mold finish roughness" });
const glaze = mix(1.17, 0.17, smoothstep(0.39, 0.58, roughness));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo Y2K molded polymer",
  base: {
    baseColor: glazedColor(tint, glaze),
    roughness: glazedRoughness(roughness, glaze),
    metalness: 0,
  },
  live: [reflectionProbe({ brightness: 0.86, filterStrength: 0.88 })],
});
