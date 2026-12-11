import {
  add, clamp, defineMaterial, div, footprint, mix, mul, param, seed, smoothstep, sub, surface, valueNoise, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Procedural cast concrete","version":1,"starter":true,"tags":["concrete","cast","texture-free"]};

const tint = param.vec3({ default: vec3(0.42, 0.40, 0.365), range: [0, 1], label: "Cement tint (linear RGB)" });
const mottleSize = param.scalar({ default: 0.44, range: [0.08, 3], unit: "m", label: "Pour variation size" });
const aggregateSize = param.scalar({ default: 0.032, range: [0.008, 0.12], unit: "m", label: "Aggregate size" });
const poreSize = param.scalar({ default: 0.009, range: [0.002, 0.025], unit: "m", label: "Pore spacing" });
const poreDepth = param.scalar({ default: 0.00064, range: [0, 0.002], unit: "m", label: "Pore depth" });
const roughness = param.scalar({ default: 0.74, range: [0.3, 0.94], label: "Cement roughness" });

// As one screen pixel spans a field's features, turn the detail down toward its mean.
const mottleCoverage = sub(1, smoothstep(0.25, 0.9, div(footprint, mottleSize)));
const aggregateCoverage = sub(1, smoothstep(0.22, 0.75, div(footprint, aggregateSize)));
const poreCoverage = sub(1, smoothstep(0.16, 0.6, div(footprint, poreSize)));
const mottle = mul(mottleCoverage, sub(valueNoise(div(surface, mottleSize), seed("pour")), 0.5));
const aggregate = mul(aggregateCoverage, sub(valueNoise(div(surface, aggregateSize), seed("aggregate")), 0.5));
const pores = mul(poreCoverage, smoothstep(0.72, 0.9, valueNoise(div(surface, poreSize), seed("pores"))));
const shade = sub(add(1, add(mul(mottle, 0.28), mul(aggregate, 0.26))), mul(pores, 0.26));

export default defineMaterial({
  name: "Procedural cast concrete",
  delivery: "procedural",
  base: {
    baseColor: clamp(mul(tint, shade), 0, 1),
    roughness: clamp(add(roughness, add(mul(aggregate, 0.16), mul(pores, 0.08))), 0, 1),
    metalness: 0,
    height: sub(mul(aggregate, mix(0.0003, 0.0009, roughness)), mul(pores, poreDepth)),
  },
});
