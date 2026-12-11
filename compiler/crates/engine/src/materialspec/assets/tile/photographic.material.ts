import { defineMaterial, mix, mul, param, seed, surface, tileAndGrout, vec2, vec3 } from "@superspec/material/v1";
import { grain, tintVariation } from "@standard/modules/industrial-surface.material";

export const meta = {"label":"Photographic ceramic tile","version":1,"starter":true,"tags":["tile"]};
const tint = param.vec3({ default: vec3(0.45, 0.46, 0.43), range: [0, 1], label: "Ceramic glaze" });
const size = param.vec2({ default: vec2(0.30, 0.30), range: [0.07, 1], unit: "m", label: "Tile dimensions" });
const roughness = param.scalar({ default: 0.43, range: [0.12, 0.9], label: "Glaze roughness" });
const tile = tileAndGrout({ size, rowOffset: 0, groutWidth: 0.006, chipAmount: 0.018, missingChance: 0 });
const speckle = grain(surface, 0.004, seed("ceramic"));
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Photographic ceramic tile",
  base: {
    baseColor: mix(tintVariation(tint, 0.12, speckle), vec3(0.19, 0.18, 0.17), tile.joint),
    roughness: mix(roughness, 0.89, tile.joint),
    height: mul(tile.joint, -0.002),
    metalness: 0,
  },
});
