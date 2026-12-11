import {
  abs, add, clamp, defineMaterial, div, floor, footprint, fract, max, mix, mul,
  object, param, seed, select, smoothstep, sub, surface, vec3,
} from "@superspec/material/v1";
import { grain, strokes } from "@standard/modules/industrial-surface.material";

export const meta = {"label":"Embossed steel tread plate","version":1,"starter":true,"tags":["metal","industrial","floor","nonslip"]};

const tint = param.vec3({ default: vec3(0.28, 0.30, 0.29), range: [0, 1], label: "Steel tint" });
const pitch = param.scalar({ default: 0.036, range: [0.025, 0.06], unit: "m", label: "Tread spacing" });
const relief = param.scalar({ default: 0.00125, range: [0, 0.003], unit: "m", label: "Raised tread height" });
const marked = param.bool({ default: false, label: "Amber threshold stripes" });

// Embossed floor plate alternates the direction of the raised diamonds.
const cell = div(surface, pitch);
const centered = sub(fract(cell), 0.5);
const parity = fract(mul(add(floor(cell.x), floor(cell.y)), 0.5));
const reflected = mul(centered.y, sub(1, mul(parity, 4)));
const diagonal = mul(add(centered.x, reflected), 0.7071067812);
const across = mul(sub(centered.x, reflected), 0.7071067812);
const diamond = add(div(abs(diagonal), 0.42), div(abs(across), 0.113));
const tread = sub(1, smoothstep(0.57, 1.02, diamond));
const resolved = sub(1, smoothstep(0.006, 0.018, footprint));
const emboss = mul(tread, resolved);

// The mark is measured in the deck panel's local Y, from the approach edge.
const stripeOne = mul(smoothstep(0.11, 0.114, object.y), sub(1, smoothstep(0.167, 0.171, object.y)));
const stripeTwo = mul(smoothstep(0.22, 0.224, object.y), sub(1, smoothstep(0.277, 0.281, object.y)));
const paint = select(marked, mul(max(stripeOne, stripeTwo), sub(0.96, mul(tread, 0.24))), 0);
const brushed = strokes(surface, 0.016, 0.21, seed("long-scuffs"));
const mottled = grain(surface, 0.19, seed("mill-finish"));
const steel = mul(tint, add(0.90, add(mul(mottled, 0.18), mul(emboss, 0.17))));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Embossed steel tread plate",
  base: {
    baseColor: clamp(mix(steel, vec3(0.52, 0.31, 0.065), paint), 0, 1),
    roughness: mix(sub(add(0.58, mul(brushed, 0.08)), mul(emboss, 0.11)), 0.67, paint),
    metalness: mix(0.79, 0.12, paint),
    height: add(mul(emboss, relief), mul(brushed, 0.000055)),
  },
});
