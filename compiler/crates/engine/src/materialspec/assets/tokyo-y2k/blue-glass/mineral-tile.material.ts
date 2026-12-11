import {
  add, defineMaterial, mix, mul, object, param, reflectionProbe, seed, smoothstep, sub, valueNoise, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Y2K Blue Glass · Honed mineral tile","version":1,"starter":true,"tags":["tokyo-y2k","blue-glass","floor","mineral"]};

const tint = param.vec3({ default: vec3(0.50, 0.55, 0.58), range: [0, 1], label: "Mineral tint (linear RGB)" });
const roughness = param.scalar({ default: 0.37, range: [0.2, 0.9], label: "Honed roughness" });

const cloud = valueNoise(mul(object, 8.1), seed("stone cloud"));
const speckle = valueNoise(mul(object, 170), seed("fine porcelain grain"));
const flake = smoothstep(0.63, 0.83, speckle);
const tileWave = valueNoise(mul(object, 4.3), seed("broad honed surface"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Y2K honed mineral tile",
  normalMapScale: 0.125,
  base: {
    baseColor: mul(tint, sub(mix(0.91, 1.075, cloud), mul(flake, 0.17))),
    roughness: add(roughness, mul(sub(cloud, 0.5), 0.025)),
    metalness: 0,
    height: mul(sub(tileWave, 0.5), 0.00024),
  },
  live: [reflectionProbe({ brightness: 0.8, filterStrength: 0.92 })],
});
