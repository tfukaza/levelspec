import { add, clamp, defineMaterial, edgeWear, mix, mul, param, pigmentLod, roundedEdges, seed, select, smoothstep, surface, vec2, vec3 } from "@superspec/material/v1";
import { grain, strokes, tintVariation } from "@standard/modules/industrial-surface.material";

export const meta = {"label":"Painterly oiled timber","version":1,"starter":true,"tags":["wood"]};
const tint = param.vec3({ default: vec3(0.41, 0.25, 0.13), range: [0, 1], label: "Timber tint" });
const width = param.scalar({ default: 0.022, range: [0.003, 0.08], unit: "m", label: "Grain width" });
const fiberLength = param.scalar({ default: 0.71, range: [0.06, 1.5], unit: "m", label: "Grain length" });
const fiberContrast = param.scalar({ default: 0.36, range: [0, 0.6], label: "Grain contrast" });
const finish = param.scalar({ default: 0.48, range: [0.16, 0.84], label: "Finish roughness" });
const wearWidth = param.scalar({ default: 0.012, range: [0.001, 0.05], unit: "m", label: "Edge wear width" });
const wearAmount = param.scalar({ default: 0.7, range: [0, 1], label: "Edge wear strength" });
const wearDepth = param.scalar({ default: 0.0008, range: [0, 0.003], unit: "m", label: "Edge wear depth" });
const edgeRadius = param.scalar({ default: 0.006, range: [0, 0.03], unit: "m", label: "Edge round-over" });
const coarseAtDistance = param.bool({ default: false, label: "Coarser pigment at distance" });
const bands = smoothstep(0.29, 0.71, strokes(vec2(surface.y, surface.x), width, fiberLength, seed("fibers")));
const boards = grain(surface, 0.25, seed("timber"));
const wood = mix(mul(tint, vec3(0.87, 0.90, 1.02)), mul(tint, vec3(1.15, 1.08, 0.89)), boards);
const faceColor = tintVariation(wood, fiberContrast, bands);
const wear = edgeWear({ width: wearWidth, depth: wearDepth, breakup: 0.05, jitter: 0.7 });
const worn = mul(wear.coverage, wearAmount);
const edges = roundedEdges({ radius: edgeRadius });
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Painterly oiled timber",
  base: {
    baseColor: clamp(mul(faceColor, mix(vec3(1), vec3(1.23, 1.33, 1.37), worn)), 0, 1),
    roughness: mix(add(finish, mul(bands, 0.10)), 0.8, worn),
    height: add(mul(bands, 0.00022), mul(wear.height, wearAmount)),
    metalness: 0,
  },
  channels: { receiverNormal: edges.receiverNormal },
  live: [pigmentLod({ red: tint.x, green: tint.y, blue: tint.z, transition: 0.006,
    middleSize: select(coarseAtDistance, 0.38, 0), farSize: 1.9, middleContrast: 0.032, farContrast: 0.021, edgeStrength: 0 })],
});
