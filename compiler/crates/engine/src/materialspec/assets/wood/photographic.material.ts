import { add, defineMaterial, mul, param, seed, surface, vec2, vec3 } from "@superspec/material/v1";
import { grain, strokes, tintVariation } from "@standard/modules/industrial-surface.material";

export const meta = {"label":"Photographic oiled timber","version":1,"starter":true,"tags":["wood"]};
const tint = param.vec3({ default: vec3(0.39, 0.25, 0.13), range: [0, 1], label: "Timber tint" });
const width = param.scalar({ default: 0.004, range: [0.001, 0.02], unit: "m", label: "Grain width" });
const finish = param.scalar({ default: 0.40, range: [0.16, 0.84], label: "Finish roughness" });
const fiber = strokes(vec2(surface.y, surface.x), width, 0.52, seed("fibers"));
const boards = grain(surface, 0.17, seed("timber"));
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Photographic oiled timber",
  base: {
    baseColor: tintVariation(tintVariation(tint, 0.26, fiber), 0.20, boards),
    roughness: add(finish, mul(fiber, 0.08)),
    height: mul(fiber, 0.00011),
    metalness: 0,
  },
});
