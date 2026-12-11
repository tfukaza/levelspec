import { defineMaterial, mix, mul, object, param, seed, valueNoise, vec3 } from "@superspec/material/v1";
import { glazedColor, glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Tokyo Y2K · Opaque opal screen","version":1,"starter":true,"tags":["tokyo-y2k","sculpted-white","opal","opaque"]};

const tint = param.vec3({default: vec3(0.52, 0.57, 0.54), range: [0, 1], label: "Opal tint (linear RGB)"});
const roughness = param.scalar({default: 0.42, range: [0.19, 0.75], label: "Screen roughness"});
const glow = param.scalar({default: 0.04, range: [0, 0.3], label: "Diffuse panel glow"});
const haze = valueNoise(mul(object, vec3(3.8, 3.8, 1.6)), seed("opal-screen-haze"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Sculpted white opaque opal screen",
  base: {
    baseColor: glazedColor(mul(tint, mix(0.96, 1.03, haze)), 0.40),
    roughness: glazedRoughness(roughness, 0.40),
    metalness: 0,
    emissive: mul(tint, glow),
  },
});
