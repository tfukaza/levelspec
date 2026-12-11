import {
  add, clamp, defineMaterial, mix, mul, object, param, reflectionProbe, seed, sub, valueNoise, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Anodized window frame","version":1,"starter":true,"tags":["metal","window"]};

const tint = param.vec3({ default: vec3(0.145, 0.164, 0.181), range: [0, 1], label: "Anodized color (linear RGB)" });
const roughness = param.scalar({ default: 0.36, range: [0.16, 0.77], label: "Satin roughness" });
const metalness = param.scalar({ default: 0.76, range: [0, 1], label: "Metalness" });
const brushDepth = param.scalar({ default: 0.000016, range: [0, 0.0002], unit: "m", label: "Brush depth" });
const brushFrequency = param.vec3({ default: vec3(265, 265, 45), range: [1, 1000], label: "Brush frequency by axis (per meter)" });
const probeBrightness = param.scalar({ default: 1, range: [0, 4], label: "Probe reflection brightness" });
const probeFilterStrength = param.scalar({ default: 1, range: [0, 1], label: "Probe filter strength" });

// The finish's pigment is isotropic. Only the shallow tooling relief follows
// local Z, so broad color and gloss can't smear along a thin rail or return.
const brush = valueNoise(mul(object, brushFrequency), seed("anodized-brush"));
const grain = valueNoise(mul(object, 170), seed("anodized-grain"));
const pigment = valueNoise(mul(object, 29), seed("anodized-pigment"));
const tone = mix(0.96, 1.04, mix(pigment, grain, 0.36));
const relief = mix(brush, grain, 0.48);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Industrial satin anodized aluminum",
  base: {
    baseColor: clamp(mul(tint, tone), 0, 1),
    roughness: add(roughness, mul(sub(grain, 0.5), 0.045)),
    metalness,
    height: mul(brushDepth, sub(relief, 0.5)),
  },
  live: [reflectionProbe({ brightness: probeBrightness, filterStrength: probeFilterStrength })],
});
