import {
  defineMaterial, mul, object, param, reflectionProbe, seed, sub, valueNoise, vec3,
} from "@superspec/material/v1";
import { glazedColor, glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Y2K Blue Glass · Satin stainless steel","version":1,"starter":true,"tags":["tokyo-y2k","blue-glass","metal","stainless-steel"]};

const grainFrequency = param.vec3({ default: vec3(310, 310, 16), range: [1, 640], label: "Brush frequency by axis (per meter)" });
const tint = param.vec3({ default: vec3(0.42, 0.48, 0.54), range: [0, 1], label: "Steel tint (linear RGB)" });

const wave = valueNoise(mul(object, mul(grainFrequency, 0.0125)), seed("stainless sheet waviness"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Y2K satin stainless steel",
  normalMapScale: 0.125,
  base: {
    baseColor: glazedColor(tint, 0.78),
    roughness: glazedRoughness(0.2785, 0.82),
    metalness: 0.82,
    height: mul(sub(wave, 0.5), 0.00018),
  },
  live: [reflectionProbe({ brightness: 1.13, filterStrength: 0.91 })],
});
