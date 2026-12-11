import { add, clamp, defineMaterial, mul, param, seed, surface, vec3 } from "@superspec/material/v1";
import { grain, strokes, tintVariation } from "@standard/modules/industrial-surface.material";

export const meta = {"label":"Photographic brushed metal","version":1,"starter":true,"tags":["metal"]};
const tint = param.vec3({ default: vec3(0.64, 0.65, 0.67), range: [0, 1], label: "Metal tint" });
const roughness = param.scalar({ default: 0.34, range: [0.08, 0.88], label: "Roughness" });
const width = param.scalar({ default: 0.0014, range: [0.0005, 0.01], unit: "m", label: "Brushing width" });
const strength = param.scalar({ default: 0.000022, range: [0, 0.0001], unit: "m", label: "Brushing relief" });
const polish = strokes(surface, width, 0.16, seed("brushing"));
const roll = grain(surface, 0.17, seed("rolled-sheet"));
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Photographic brushed metal",
  base: {
    baseColor: tintVariation(tintVariation(tint, 0.055, roll), 0.05, polish),
    roughness: clamp(add(roughness, mul(polish, 0.1)), 0, 1),
    metalness: 0.93,
    height: mul(polish, strength),
  },
});
