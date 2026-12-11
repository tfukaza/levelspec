import {
  add, clamp, defineMaterial, edgeGlint, filterEnvironment, metricEdgeMask, mix, mul,
  object, param, pigmentLod, reflectionProbe, seed, specularBands, sub, valueNoise, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo office · Painted satin anodized frame","version":1,"starter":false,"tags":["tokyo-office","metal","window","painterly"]};

const tint = param.vec3({ default: vec3(0.145, 0.164, 0.181), range: [0, 1], label: "Anodized color (linear RGB)" });
const roughness = param.scalar({ default: 0.36, range: [0.16, 0.77], label: "Satin roughness" });
const metalness = param.scalar({ default: 0.76, range: [0, 1], label: "Metalness" });
const brushDepth = param.scalar({ default: 0.000016, range: [0, 0.0002], unit: "m", label: "Brush depth" });
const brushFrequency = param.vec3({ default: vec3(60, 60, 8), range: [1, 1000], label: "Brush frequency by axis (per meter)" });
const probeBrightness = param.scalar({ default: 0.88, range: [0, 4], label: "Probe reflection brightness" });
const probeFilterStrength = param.scalar({ default: 1.83, range: [0, 2], label: "Probe filter strength" });
const edgeSpecular = param.scalar({ default: 2.28, range: [0, 4], label: "Edge specular gain" });
const edgeBounce = param.scalar({ default: 0.62, range: [0, 2], label: "Indirect edge lift" });

// Roll marks shift whole stretches of the reflected stripe. Fine pigment only varies the color.
const roll = valueNoise(mul(mul(object, brushFrequency), 0.16), seed("broad tooling marks"));
const pigment = valueNoise(mul(object, 7.5), seed("satin pigment"));
const tone = mix(0.978, 1.026, mix(pigment, roll, 0.38));
const edge = metricEdgeMask({ width: 0.008, minAngle: 22 });
const coverage = 0.64;
const polished = mul(coverage, edge.coverage);
const satin = clamp(add(roughness, mul(sub(roll, 0.42), 0.033)), 0.21, 0.86);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo painted satin anodized frame",
  normalMapScale: 0.32,
  base: {
    baseColor: clamp(mul(tint, mul(tone, mix(1, 1.06, polished))), 0, 1),
    roughness: mix(satin, 0.255, polished),
    metalness,
    height: mul(brushDepth, sub(roll, 0.5)),
  },
  live: [
    edgeGlint({ mask: polished, specular: edgeSpecular, pull: 0.15, diffuse: 0, brightness: 0.84, directDiffuse: 0.073, bounce: edgeBounce,
      distance: edge.profileDistance, coverage, screenWidth: 1.85 }),
    filterEnvironment({ roughness: satin, spread: 0.102 }),
    reflectionProbe({ brightness: probeBrightness, filterStrength: probeFilterStrength }),
    specularBands({ amount: 0.93 }),
    pigmentLod({ red: tint.x, green: tint.y, blue: tint.z,
      transition: 0.004, middleSize: 0.42, farSize: 2.1, middleContrast: 0.018, farContrast: 0.014, edgeStrength: 0 }),
  ],
});
