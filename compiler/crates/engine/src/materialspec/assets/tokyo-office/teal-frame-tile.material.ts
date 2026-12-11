import {
  add, cos, defineMaterial, mul, repeat, sin, surface, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo office · Teal Tower satin pressure caps","version":1,"starter":true,"tags":["tokyo-office","painted","metal","tileable"]};

const tile = repeat(surface, vec2(0.24, 0.24));
const phase = mul(tile, 26.179938779914945);
const pigment = mul(sin(phase.x), cos(phase.y));
const softGrain = mul(cos(mul(phase.x, 2)), sin(mul(phase.y, 3)));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Teal Tower satin pressure-cap metal",
  delivery: "baked",
  normalMapScale: 0.32,
  base: {
    baseColor: mul(vec3(0.057, 0.093, 0.104), add(1, mul(pigment, 0.021))),
    roughness: add(0.51, mul(pigment, 0.015)),
    metalness: 0.42,
    height: mul(softGrain, 0.000006),
  },
});
