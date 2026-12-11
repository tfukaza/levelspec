import { defineMaterial, fract, length, mix, mul, smoothstep, sub, surface, vec2, vec3 } from "@superspec/material/v1";

const cell = sub(fract(mul(surface, 37.5)), vec2(0.5, 0.5));
const hole = sub(1, smoothstep(0.095, 0.155, length(cell)));

export default defineMaterial({
  name: "Charcoal pegboard",
  base: {
    baseColor: mix(vec3(0.052, 0.062, 0.071), vec3(0.012, 0.015, 0.019), hole),
    roughness: 0.7,
  },
});
