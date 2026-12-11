import {
  add, cos, defineMaterial, div, floor, fract, hash, min, mix, mul, param,
  repeat, seed, sin, smoothstep, sub, surface, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Honed stone pavers","version":1,"starter":true,"tags":["tile","stone","paving","painterly"]};

const tint = param.vec3({ default: vec3(0.34, 0.32, 0.29), range: [0, 1], label: "Stone tint" });
const pattern = repeat(surface, vec2(3.12, 3.12));
const row = floor(div(pattern.y, 0.39));
const shifted = add(pattern.x, mul(fract(mul(row, 0.5)), 0.52));
const x = mul(fract(div(shifted, 0.52)), 0.52);
const y = mul(fract(div(pattern.y, 0.39)), 0.39);
const distance = min(min(x, sub(0.52, x)), min(y, sub(0.39, y)));
const stone = smoothstep(0.0035, 0.012, distance);
const column = floor(mul(fract(div(shifted, 3.12)), 6));
const batch = hash(vec2(column, row), seed("stone lot"));

const phase = mul(pattern, 2.013841444608841);
const cloud = mul(sin(add(mul(phase.x, 3), mul(phase.y, 2))), cos(sub(phase.x, mul(phase.y, 7))));
const stroke = sin(add(mul(phase.x, 17), mul(phase.y, 67)));
const pigment = add(mix(0.92, 1.08, batch), add(mul(cloud, 0.024), mul(stroke, 0.012)));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Honed stone pavers",
  normalMapScale: 0.76,
  base: {
    baseColor: mix(mul(tint, 0.55), mul(tint, pigment), stone),
    roughness: mix(0.89, add(0.73, mul(cloud, 0.035)), stone),
    metalness: 0,
    height: mix(-0.0019, add(mul(cloud, 0.00011), mul(stroke, 0.00007)), stone),
  },
});
