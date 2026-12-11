import { abs, add, defineMaterial, footprint, fract, mix, mul, object, param, reflectionProbe, smoothstep, sub, vec3 } from "@superspec/material/v1";
import { glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Tokyo Y2K Media Lounge idle CRT face","version":1,"starter":true,"tags":["tokyo-y2k","media-lounge","crt","screen"]};

const tint = param.vec3({ default: vec3(0.087, 0.095, 0.36), range: [0, 1], label: "Idle picture phosphor (linear RGB)" });
const output = param.scalar({ default: 0.52, range: [0, 1], label: "Picture brightness" });
const raster = abs(sub(fract(mul(object.z, 167)), 0.5));
const resolved = sub(1, smoothstep(0.001, 0.003, footprint));
const line = mix(0.52, smoothstep(0.22, 0.47, raster), resolved);
const screen = mul(tint, mix(0.84, 1.02, line));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Media Lounge idle CRT face",
  base: { baseColor: add(vec3(0.01), mul(screen, output)), roughness: glazedRoughness(0.21, 0.31), metalness: 0, emissive: mul(screen, output) },
  live: [reflectionProbe({ brightness: 0.65, filterStrength: 0.92 })],
});
