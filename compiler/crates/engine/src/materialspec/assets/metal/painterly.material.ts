import {
  add, adjustNormal, clamp, creaseNormal, defineMaterial, edgeGlint, metricEdgeMask, mix, mul, normal, param,
  pigmentLod, seed, select, smoothstep, sub, surface, vec3,
} from "@superspec/material/v1";
import { grain, strokes, tintVariation } from "@standard/modules/industrial-surface.material";

export const meta = {"label":"Painterly brushed metal","version":1,"starter":true,"tags":["metal"]};
const tint = param.vec3({ default: vec3(0.58, 0.61, 0.64), range: [0, 1], label: "Metal tint" });
const roughness = param.scalar({ default: 0.36, range: [0.08, 0.85], label: "Roughness" });
const brushed = param.bool({ default: true, label: "Directional brushing" });
const width = param.scalar({ default: 0.019, range: [0.003, 0.07], unit: "m", label: "Brush width" });
const strength = param.scalar({ default: 0.00018, range: [0, 0.0005], unit: "m", label: "Brush relief" });
const brushContrast = param.scalar({ default: 0.15, range: [0, 0.3], label: "Brush contrast" });
const edgeWidth = param.scalar({ default: 0.004, range: [0.0005, 0.025], unit: "m", label: "Polished edge width" });
const polish = param.scalar({ default: 1, range: [0, 1], label: "Edge polish" });
const edgeRoughness = param.scalar({ default: 0.23, range: [0.08, 1], label: "Polished edge roughness" });
const edgeReflectance = param.scalar({ default: 1.08, range: [1, 4], label: "Polished edge reflectance" });
const glint = param.scalar({ default: 1.7, range: [0, 3], label: "Edge reflection gain" });
const edgeScreenWidth = param.scalar({ default: 1.25, range: [0, 3], unit: "px", label: "Edge gleam screen width" });
const edgeBend = param.scalar({ default: 0.56, range: [0, 1], label: "Edge normal adjustment" });
const coarseAtDistance = param.bool({ default: false, label: "Coarser pigment at distance" });
const marks = select(brushed, smoothstep(0.27, 0.74, strokes(surface, width, 0.24, seed("brushing"))), 0);
const roll = grain(surface, 0.28, seed("rolled-sheet"));
const metal = mix(mul(tint, vec3(0.89, 0.96, 1.04)), mul(tint, vec3(1.09, 1.02, 0.94)), roll);
const faceColor = select(brushed, tintVariation(metal, brushContrast, marks), tint);
const edge = metricEdgeMask({ width: edgeWidth, minAngle: 8 });
const polished = mul(polish, edge.coverage);
const rounded = adjustNormal(normal, creaseNormal("convex", 8, 0.12), mul(edgeBend, polished));
const faceRoughness = add(roughness, mul(marks, brushContrast));
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Painterly brushed metal",
  base: {
    baseColor: clamp(mul(faceColor, mix(1, edgeReflectance, polished)), 0, 1),
    roughness: clamp(mix(faceRoughness, edgeRoughness, polished), 0, 1),
    metalness: 0.86,
    height: mul(marks, strength),
    normalOffset: sub(rounded, normal),
  },
  live: [
    edgeGlint({ mask: polished, specular: glint, pull: 0.22, diffuse: 0,
      distance: edge.profileDistance, coverage: polish, screenWidth: edgeScreenWidth }),
    pigmentLod({ red: tint.x, green: tint.y, blue: tint.z, transition: 0.007,
      middleSize: select(coarseAtDistance, 0.55, 0), farSize: 3.2,
      middleContrast: select(brushed, 0.027, 0), farContrast: select(brushed, 0.019, 0), edgeStrength: 0 }),
  ],
});
