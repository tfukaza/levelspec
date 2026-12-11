import {
  add, defineMaterial, mul, object, param, reflectionProbe, seed, sub, valueNoise, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K Graphic Pop lacquered panel","version":1,"starter":true,"tags":["tokyo-y2k","graphic-pop","lacquer","interior"]};

const tint = param.vec3({ default: vec3(0.342, 0.017, 0.036), range: [0, 1], label: "Lacquer tint (linear RGB)" });
const roughness = param.scalar({ default: 0.28, range: [0.17, 0.72], label: "Clear finish roughness" });
const pigment = valueNoise(mul(object, 24), seed("lacquer pigment"));
const flow = valueNoise(mul(object, 3.6), seed("broad lacquer flow"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Graphic Pop lacquered panel",
  normalMapScale: 0.125,
  base: {
    baseColor: mul(tint, add(0.97, mul(pigment, 0.06))),
    roughness: add(roughness, mul(sub(flow, 0.5), 0.022)),
    height: mul(sub(flow, 0.5), 0.0003),
    metalness: 0,
  },
  live: [reflectionProbe({ brightness: 0.72, filterStrength: 0.87 })],
});
