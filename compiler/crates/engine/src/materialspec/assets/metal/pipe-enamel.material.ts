import {
  add, clamp, cos, defineMaterial, mul, param, repeat, sin, sub, surface, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Brushed pipe enamel","version":1,"starter":true,"tags":["metal","enamel","industrial","painterly"]};

const tint = param.vec3({ default: vec3(0.122, 0.175, 0.188), range: [0, 1], label: "Paint tint" });
const roughness = param.scalar({ default: 0.47, range: [0.25, 0.8], label: "Roughness" });
// The pipe UV runs around the section in U and along the pipe in V. All three
// tube circumferences are multiples of this U period, including at lower LODs.
const phase = mul(repeat(surface, vec2(0.04, 0.56)), vec2(157.07963267948966, 11.21997376282069));
const roll = mul(sin(add(phase.x, phase.y)), cos(sub(mul(phase.x, 2), phase.y)));
const brush = sin(add(mul(phase.x, 3), mul(sin(add(phase.x, mul(phase.y, 2))), 0.7)));
const pigment = add(1, add(mul(roll, 0.035), mul(brush, 0.024)));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Brushed pipe enamel",
  base: {
    baseColor: clamp(mul(tint, pigment), 0, 1),
    roughness: add(roughness, mul(roll, 0.025)),
    metalness: 0.23,
    height: mul(add(brush, mul(roll, 0.35)), 0.000042),
  },
});
