import {
  abs, bandLuminance, defineMaterial, edgeGlint, kuwahara, max, metricEdgeMask,
  mul, normal, param, reflectionProbe, smoothstep, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Graphic Pop cel gloss","version":1,"starter":true,"tags":["tokyo-y2k","graphic-pop","enamel","painterly"]};

const tint = param.vec3({ default: vec3(0.049, 0.077, 0.172), range: [0, 1], label: "Enamel tint (linear RGB)" });
const roughness = param.scalar({ default: 0.32, range: [0.08, 0.65], label: "Surface roughness" });
const edgeWidth = param.scalar({ default: 0.027, range: [0.004, 0.06], unit: "m", label: "Edge gleam width" });
const curvedShoulder = param.scalar({ default: 0.82, range: [0, 1], label: "Gleam on curved shoulders" });
const gleam = param.scalar({ default: 1, range: [0, 2], label: "Edge gleam strength" });
const specularGain = param.scalar({ default: 1.48, range: [0, 3], label: "Edge specular gain" });
const probeBrightness = param.scalar({ default: 1.34, range: [0, 3], label: "Room reflection strength" });
const probeFilterStrength = param.scalar({ default: 1.42, range: [0, 2], label: "Reflection filtering" });
const bands = param.scalar({ default: 0.74, range: [0, 1], label: "Reflection band strength" });
const bandSoftness = param.scalar({ default: 0.16, range: [0.03, 0.60], label: "Reflection band softness" });

const edge = metricEdgeMask({ width: edgeWidth, minAngle: 32 });
// The shoulders of a molded shell are smooth. Give their inclined normals a
// continuous mask so the gleam can follow the curve between geometric edges.
const shoulder = mul(curvedShoulder, smoothstep(0.12, 0.64, abs(normal.z)));
const edgeGleam = max(edge.coverage, shoulder);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Graphic Pop cel gloss",
  base: {
    baseColor: tint,
    roughness,
    metalness: 0,
  },
  live: [
    reflectionProbe({ brightness: probeBrightness, filterStrength: probeFilterStrength }),
    edgeGlint({ mask: edgeGleam, brightness: gleam, threshold: 0.46, feather: 0.23,
      pull: 0.68, specular: specularGain, diffuse: 0.055, directDiffuse: 0.12, bounce: 0.22 }),
    bandLuminance({ spacing: 0.145, softness: bandSoftness, brightSoftness: 0.30, mask: bands }),
    kuwahara({}),
  ],
});
