import {
  add, adjustNormal, clamp, creaseDistance, creaseNormal, defineMaterial, div, edgeGlint, footprint, mix, mul, normal, param, pow,
  reflectionProbe, sampleData, select, sub, surface, vec2, vec3, virtualSky,
} from "@superspec/material/v1";
import { filteredEdgeBand, glintDistance } from "@standard/modules/screen-edge-width.material";

export const meta = {"label":"Industrial metal","starter":true};

const tint = param.vec3({ default: vec3(0.59, 0.60, 0.61), range: [0, 1], label: "Metal tint (linear RGB)" });
const roughness = param.scalar({ default: 0.48, range: [0.08, 1], label: "Base roughness" });
const metalness = param.scalar({ default: 0.82, range: [0, 1], label: "Specular–diffuse balance (metalness)" });
const brushed = param.bool({ default: true, label: "Brushing" });
const brushRepeat = param.scalar({ default: 5, range: [0.25, 16], label: "Brushed texture repeats per meter" });
const brush = param.scalar({ default: 0.16, range: [0, 1], label: "Brush relief" });
const edgeWidth = param.scalar({ default: 0.004, range: [0.0005, 0.025], unit: "m", label: "Polished edge width" });
const polish = param.scalar({ default: 1, range: [0, 1], label: "Edge polish" });
const edgeRoughness = param.scalar({ default: 0.31, range: [0.08, 1], label: "Polished edge roughness" });
const edgeReflectance = param.scalar({ default: 1, range: [1, 4], label: "Polished edge reflectance" });
const glint = param.scalar({ default: 1.7, range: [0, 3], label: "Edge reflection gain" });
const edgeScreenWidth = param.scalar({ default: 1.25, range: [0, 3], unit: "px", label: "Edge gleam screen width" });
const edgeBend = param.scalar({ default: 0.56, range: [0, 1], label: "Edge normal adjustment" });
const reflection = param.scalar({ default: 1, range: [0, 2], label: "Painted reflection strength" });
const probeBrightness = param.scalar({ default: 1, range: [0, 4], label: "Probe reflection brightness" });
const probeFilterStrength = param.scalar({ default: 1, range: [0, 2], label: "Probe filter strength" });
const probeVerticalScale = param.scalar({ default: 1, range: [0.5, 2], label: "Probe vertical scale" });

// R is height recovered from the publisher's brushed normal, G its roughness map,
// and B its filtered sRGB pigment. Object mapping follows the local extrusion axis.
const brushUv = mul(vec2(surface.x, sub(0, surface.y)), brushRepeat);
const finish = select(brushed, sampleData("@standard/textures/industrial-brushed-metal-fields.png", brushUv), vec3(0.5, 1, 1));
const pigment = pow(div(add(finish.z, 0.055), 1.055), 2.4);
const height = mul(sub(finish.x, 0.5), div(mul(0.00016, brush), brushRepeat));
const edge = creaseDistance("convex", 8, 0.12);
const polished = mul(polish, filteredEdgeBand(edge, edgeWidth, footprint));
const rounded = adjustNormal(normal, creaseNormal("convex", 8, 0.12), mul(edgeBend, polished));
const faceRoughness = mul(finish.y, roughness);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Industrial metal",
  base: {
    baseColor: clamp(mul(tint, mul(pigment, mix(1, edgeReflectance, polished))), 0, 1),
    height,
    roughness: mix(faceRoughness, edgeRoughness, polished),
    normalOffset: sub(rounded, normal),
    metalness,
  },
  live: [
    virtualSky({ painted: 1, intensity: reflection }),
    reflectionProbe({ brightness: probeBrightness, filterStrength: probeFilterStrength, verticalScale: probeVerticalScale }),
    edgeGlint({ mask: polished, specular: glint, pull: 0.22, diffuse: 0,
      distance: glintDistance(edge, edgeWidth, footprint), coverage: polish, screenWidth: edgeScreenWidth }),
  ],
});
