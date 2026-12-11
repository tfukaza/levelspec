import { defineMaterial, param, noise, seed, surface, vec2, vec3, add, mul } from "@superspec/material/v1";
const roughness = param.scalar({ default: 0.45, range: [0, 1] });
const tint = param.vec3({ default: vec3(0.12, 0.24, 0.22), range: [0, 1] });
const brushing = noise(mul(surface, vec2(180, 5)), seed("brushing"));
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  base: {
    baseColor: mul(tint, add(0.88, mul(brushing, 0.12))),
    roughness,
    metalness: 0.7,
    height: mul(brushing, 0.00002),
  },
});
