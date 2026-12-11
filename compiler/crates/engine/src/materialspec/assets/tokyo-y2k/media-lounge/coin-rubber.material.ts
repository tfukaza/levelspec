import { abs, add, defineMaterial, div, fract, length, max, mix, mul, param, seed, smoothstep, sub, surface, valueNoise, vec2, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K Media Lounge coin-studded rubber","version":1,"starter":true,"tags":["tokyo-y2k","media-lounge","floor","rubber"]};

const tint = param.vec3({ default: vec3(0.044, 0.047, 0.071), range: [0, 1], label: "Rubber tint (linear RGB)" });
const studPitch = param.scalar({ default: 0.025, range: [0.017, 0.05], unit: "m", label: "Stud center spacing" });
const phaseU = param.scalar({ default: 0, range: [-12, 12], unit: "m", label: "Pattern U offset" });
const phaseV = param.scalar({ default: 0, range: [-12, 12], unit: "m", label: "Pattern V offset" });

const point = add(surface, vec2(phaseU, phaseV));
const studDistance = mul(length(sub(fract(div(point, studPitch)), vec2(0.5, 0.5))), studPitch);
const stud = sub(1, smoothstep(mul(studPitch, 0.30), mul(studPitch, 0.40), studDistance));
const inPanel = abs(sub(fract(div(point, 0.5)), vec2(0.5, 0.5)));
const seam = smoothstep(0.496, 0.499, max(inPanel.x, inPanel.y));
const moldedNoise = valueNoise(mul(surface, 142), seed("rubber speckle"));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Media Lounge coin-studded rubber",
  base: {
    baseColor: mul(tint, sub(add(mix(0.90, 1.04, stud), mul(moldedNoise, 0.10)), mul(seam, 0.20))),
    roughness: mix(0.77, 0.62, stud),
    metalness: 0,
    height: sub(mul(stud, 0.00065), mul(seam, 0.00055)),
  },
});
