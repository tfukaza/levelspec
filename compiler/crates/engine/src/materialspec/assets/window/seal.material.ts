import { defineMaterial, mix, mul, object, param, pigmentLod, seed, select, valueNoise, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Window gasket","version":1,"starter":true,"tags":["rubber","window"]};

const tint = param.vec3({ default: vec3(0.018, 0.020, 0.023), range: [0, 0.8], label: "Seal color (linear RGB)" });
const roughness = param.scalar({ default: 0.54, range: [0.15, 0.88], label: "Seal roughness" });
const metalness = param.scalar({ default: 0, range: [0, 1], label: "Metalness" });
const coarseAtDistance = param.bool({ default: false, label: "Coarser pigment at distance" });
const grain = valueNoise(mul(object, 260), seed("seal-grain"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Industrial glazing seal",
  base: {
    baseColor: mul(tint, mix(0.94, 1.06, grain)),
    roughness: mul(roughness, mix(0.90, 1.10, grain)),
    metalness,
  },
  live: [pigmentLod({ red: tint.x, green: tint.y, blue: tint.z, transition: 0.0025,
    middleSize: select(coarseAtDistance, 0.11, 0), farSize: 0.52, middleContrast: 0.018, farContrast: 0.012, edgeStrength: 0 })],
});
