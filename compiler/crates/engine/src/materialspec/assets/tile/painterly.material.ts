import { defineMaterial, mix, mul, param, seed, surface, surfaceDetail, tileAndGrout, vec2, vec3 } from "@superspec/material/v1";
import { strokes, tintVariation } from "@standard/modules/industrial-surface.material";

export const meta = {"label":"Painterly ceramic tile","version":1,"starter":true,"tags":["tile"]};
const tint = param.vec3({ default: vec3(0.47, 0.48, 0.45), range: [0, 1], label: "Ceramic glaze" });
const size = param.vec2({ default: vec2(0.30, 0.30), range: [0.07, 1], unit: "m", label: "Tile dimensions" });
const roughness = param.scalar({ default: 0.51, range: [0.12, 0.9], label: "Glaze roughness" });
const tile = tileAndGrout({ size, rowOffset: 0, groutWidth: 0.008, chipAmount: 0.055, missingChance: 0 });
const glazing = strokes(surface, 0.022, 0.14, seed("glaze-brush"));
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Painterly ceramic tile",
  base: {
    baseColor: mix(tintVariation(tint, 0.28, glazing), vec3(0.22, 0.20, 0.18), tile.joint),
    roughness: mix(roughness, 0.91, tile.joint),
    height: mul(tile.joint, -0.002),
    metalness: 0,
  },
  live: [surfaceDetail({ cellSize: 0.008, relief: 0.035, pigment: 0.065 })],
});
