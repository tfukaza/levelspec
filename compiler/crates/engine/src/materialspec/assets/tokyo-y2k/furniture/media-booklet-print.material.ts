import {
  type Scalar, type ScalarInput, abs, add, defineMaterial, length, max, min, mix, mul, param, sin,
  smoothstep, sub, uv, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Printed compact disc booklet","version":1,"starter":true,"tags":["tokyo-y2k","furniture","paper","media","print"]};

const paper = param.vec3({ default: vec3(0.29, 0.53, 0.49), range: [0, 1], label: "Paper color (linear RGB)" });
const ink = param.vec3({ default: vec3(0.025, 0.067, 0.083), range: [0, 1], label: "Ink color (linear RGB)" });
const alternate = param.scalar({ default: 0, range: [0, 1], label: "Waveform to orbital cover" });

const inside = (point: Scalar, start: ScalarInput, end: ScalarInput): Scalar =>
  min(sub(point, start), sub(end, point));
const rect = (left: ScalarInput, bottom: ScalarInput, right: ScalarInput, top: ScalarInput): Scalar =>
  smoothstep(0, 0.008, min(inside(uv.x, left, right), inside(uv.y, bottom, top)));
const rule = (y: Scalar, center: ScalarInput, width: ScalarInput): Scalar =>
  sub(1, smoothstep(width, add(width, 0.006), abs(sub(y, center))));

const plotWindow = rect(0.10, 0.34, 0.90, 0.76);
const wave = add(0.55, mul(sin(mul(uv.x, 17)), mul(0.11, sin(mul(uv.x, 5)))));
const waveform = mul(plotWindow, max(rule(uv.y, wave, 0.009), mul(rule(uv.y, 0.55, 0.005), 0.36)));
const ellipse = length(mul(sub(uv, vec2(0.57, 0.56)), vec2(0.84, 1.24)));
const orbits = max(rule(ellipse, 0.192, 0.009), mul(rule(ellipse, 0.146, 0.005), 0.63));
const orbital = mul(plotWindow, max(orbits, rect(0.553, 0.540, 0.583, 0.572)));

const upperImprint = max(rect(0.10, 0.205, 0.57, 0.25), rect(0.10, 0.15, 0.41, 0.173));
const footer = max(rect(0.10, 0.855, 0.90, 0.868), rect(0.76, 0.891, 0.90, 0.921));
const graphic = max(mix(waveform, orbital, alternate), max(upperImprint, mul(footer, 0.73)));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Tokyo Y2K printed compact disc booklet",
  base: {
    baseColor: mix(paper, ink, graphic),
    roughness: 0.59,
    metalness: 0,
  },
});
