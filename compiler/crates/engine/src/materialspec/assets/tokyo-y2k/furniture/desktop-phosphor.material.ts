import { abs, add, defineMaterial, fract, mix, mul, object, param, reflectionProbe, smoothstep, sub, vec3 } from "@superspec/material/v1";
import { glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Tokyo Y2K · Desktop CRT phosphor","version":1,"starter":true,"tags":["tokyo-y2k","furniture","crt","screen","phosphor"]};

const tint = param.vec3({ default: vec3(0.12, 0.23, 0.57), range: [0, 1], label: "Screen tint (linear RGB)" });
const output = param.scalar({ default: 0.54, range: [0, 1], label: "Picture brightness" });

const stripe = abs(sub(fract(mul(object.z, 104)), 0.5));
const scan = mix(0.95, 1, smoothstep(0.23, 0.42, stripe));
const gradient = mix(0.68, 1, smoothstep(0.04, 0.29, object.z));
const light = mul(tint, mul(output, mul(gradient, scan)));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Tokyo Y2K desktop CRT phosphor",
  base: {
    baseColor: add(vec3(0.012, 0.016, 0.022), mul(light, 0.45)),
    emissive: light,
    roughness: glazedRoughness(0.21, 0.31),
    metalness: 0,
  },
  live: [reflectionProbe({ brightness: 0.72, filterStrength: 0.91 })],
});
