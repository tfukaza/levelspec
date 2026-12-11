import {
  add, clamp, creaseDistance, defineMaterial, edgeGlint, filterEnvironment, footprint, min, mix, mul, object,
  param, pigmentLod, reflectionProbe, seed, smoothstep, specularBands, sub, valueNoise, vec3, virtualSky,
} from "@superspec/material/v1";
import { filteredEdgeBand, glintDistance } from "@standard/modules/screen-edge-width.material";

export const meta = {"label":"Tokyo office · Clear painterly storefront glass","version":1,"starter":true,"tags":["tokyo-office","glass","storefront"],"draftBlend":true};

const tint = param.vec3({ default: vec3(0.16, 0.26, 0.29), range: [0, 1], label: "Glazing tint (linear RGB)" });
const clarity = param.scalar({ default: 0.77, range: [0, 1], label: "See-through" });
const cleanRoughness = param.scalar({ default: 0.08, range: [0.03, 0.6], label: "Clean roughness" });
const residue = param.scalar({ default: 0, range: [0, 1], label: "Optional glazing residue" });
const waviness = param.scalar({ default: 0.0009, range: [0, 0.004], unit: "m", label: "Broad glazing waviness" });
const probeBrightness = param.scalar({ default: 0.95, range: [0, 4], label: "Probe reflection brightness" });
const probeFilterStrength = param.scalar({ default: 1.15, range: [0, 2], label: "Probe filter strength" });
const probeVerticalScale = param.scalar({ default: 1, range: [0.5, 2], label: "Probe vertical scale" });
const reflectionCoating = param.scalar({ default: 0.36, range: [0, 1], label: "Reflective dielectric coating" });
const skyPaint = param.scalar({ default: 0.82, range: [0, 1], label: "Painted panorama blend" });
const reflectionSpread = param.scalar({ default: 0.105, range: [0, 0.28], unit: "rad", label: "Reflection Kuwahara spread" });
const reflectionBands = param.scalar({ default: 0.58, range: [0, 1], label: "Reflection color bands" });

const distance = min(creaseDistance("boundary", 0, 0.12), creaseDistance("convex", 28, 0.12));
const rim = sub(1, smoothstep(0.002, 0.033, distance));
const rimWidth = 0.012;
const edgeCoverage = 0.68;
const polished = mul(edgeCoverage, filteredEdgeBand(distance, rimWidth, footprint));
const residueNoise = valueNoise(mul(object, vec3(19, 19, 1.5)), seed("glazing wash"));
const film = mul(residue, add(mul(residueNoise, 0.13), mul(rim, 0.34)));
const sheet = valueNoise(mul(object, vec3(0.65, 0.65, 0.36)), seed("broad glass sheet"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Tokyo clear painterly storefront glass",
  doubleSided: true,
  normalMapScale: 0.125,
  base: {
    baseColor: mix(tint, vec3(0.47, 0.49, 0.46), add(film, mul(polished, 0.11))),
    roughness: mix(cleanRoughness, 0.56, film),
    metalness: 0,
    height: mul(waviness, sub(sheet, 0.5)),
    opacity: clamp(add(sub(1, clarity), film), 0, 1),
  },
  live: [
    edgeGlint({
      mask: polished, specular: 2.3, pull: 0.14, diffuse: 0, directDiffuse: 0.085, bounce: 0.82,
      distance: glintDistance(distance, rimWidth, footprint), coverage: edgeCoverage, screenWidth: 1.75,
    }),
    filterEnvironment({ roughness: cleanRoughness, spread: reflectionSpread }),
    reflectionProbe({
      brightness: clamp(mul(probeBrightness, 1.82), 0, 4),
      filterStrength: clamp(add(probeFilterStrength, 0.57), 0, 1.94),
      verticalScale: probeVerticalScale,
    }),
    virtualSky({ intensity: mul(probeBrightness, 1.5), painted: skyPaint, verticals: 0.14, coating: reflectionCoating,
      red: 0.99, green: 1.02, blue: 1.06 }),
    specularBands({ amount: reflectionBands }),
    pigmentLod({ red: tint.x, green: tint.y, blue: tint.z,
      transition: 0.023, middleSize: 1.6, farSize: 5.8, middleContrast: 0.014, farContrast: 0.02, edgeStrength: 0 }),
  ],
});
