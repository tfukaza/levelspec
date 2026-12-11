import {
  add, defineMaterial, div, footprint, fract, length, mix, mul, object, param, reflectionProbe,
  seed, sin, smoothstep, sub, valueNoise, vec2, vec3,
} from "@superspec/material/v1";
import { glazedColor, glazedRoughness } from "../glaze-variation.material";

export const meta = {"label":"Y2K Blue Glass · Opaque backed laminate","version":1,"starter":true,"tags":["tokyo-y2k","blue-glass","glass","opaque"]};

const tint = param.vec3({ default: vec3(0.075, 0.26, 0.49), range: [0, 1], label: "Glass tint (linear RGB)" });
// The catalog's older laminate bindings use this name for the finish control.
const clarity = param.scalar({ default: 0.64, range: [0.09, 0.98], label: "Backing depth and gloss" });
const etch = param.scalar({ default: 0, range: [0, 1], label: "Acid etch" });
const frit = param.scalar({ default: 0, range: [0, 1], label: "Blue ceramic dot frit" });
const waviness = param.scalar({ default: 0.00065, range: [0, 0.004], unit: "m", label: "Broad glazing waviness" });

const wave = valueNoise(mul(object, vec3(3.2, 3.2, 1.2)), seed("lamination wave"));
const panelBend = mix(sin(add(mul(object.x, 4.0), mul(object.y, 3.4))), sin(add(mul(object.z, 2.5), mul(object.x, 0.7))), 0.28);
const dotPitch = 0.032;
const cell = sub(fract(div(vec2(object.x, object.z), dotPitch)), 0.5);
const dots = sub(1, smoothstep(0.18, 0.41, length(cell)));
const ceramic = mul(frit, mix(dots, 0.264, smoothstep(0.25, 0.9, div(footprint, dotPitch))));
const backing = mul(tint, mix(mix(0.81, 0.99, wave), 1.055, etch));
const glaze = mix(0.26, 0.53, etch);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Y2K blue opaque backed laminate",
  doubleSided: true,
  normalMapScale: 0.125,
  base: {
    baseColor: mix(glazedColor(mul(backing, mix(0.99, 1.01, etch)), glaze), vec3(0.17, 0.37, 0.61), ceramic),
    roughness: glazedRoughness(mix(mix(0.14, 0.055, clarity), 0.42, etch), glaze),
    metalness: 0,
    height: mul(waviness, panelBend),
  },
  live: [reflectionProbe({ brightness: 1.14, filterStrength: mix(0.62, 1, etch) })],
});
