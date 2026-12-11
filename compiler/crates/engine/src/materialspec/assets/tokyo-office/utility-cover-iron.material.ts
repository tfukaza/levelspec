import {
  abs, add, clamp, defineMaterial, div, floor, fract, length, max, mix, mul,
  object, param, seed, smoothstep, sub, surface, valueNoise, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo office · Treaded utility-cover cast iron","version":1,"starter":false,"tags":["tokyo-office","street","cast-iron","utility-cover"]};

const tint = param.vec3({ default: vec3(0.124, 0.109, 0.093), range: [0, 1], label: "Cast iron tint" });
const radius = length(vec2(surface.x, surface.y));

// Alternate the row origins to cast a staggered field of blunt diamond lugs.
const row = add(div(surface.y, 0.042), 0.5);
const stagger = fract(mul(floor(row), 0.5));
const across = abs(sub(fract(add(div(surface.x, 0.049), stagger)), 0.5));
const along = abs(sub(fract(row), 0.5));
const lug = sub(1, smoothstep(0.34, 0.53, add(across, along)));
const keySpace = sub(1, smoothstep(0.027, 0.044, length(vec2(surface.x, add(surface.y, 0.2525)))));
const treadField = mul(
  mul(smoothstep(0.052, 0.063, radius), sub(1, smoothstep(0.267, 0.279, radius))),
  sub(1, keySpace),
);
const rim = sub(1, smoothstep(0.002, 0.006, abs(sub(radius, 0.288))));
const badge = sub(1, smoothstep(0.0015, 0.005, abs(sub(radius, 0.047))));
const relief = max(mul(lug, treadField), max(rim, badge));

const casting = valueNoise(mul(object, 246), seed("cast-iron grain"));
const deposits = valueNoise(mul(object, 19), seed("settled oxide"));
const oxidation = mul(smoothstep(0.48, 0.8, deposits), sub(1, mul(relief, 0.6)));
const wornIron = mul(tint, mix(0.81, 1.16, casting));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Treaded utility-cover cast iron",
  normalMapScale: 0.8,
  base: {
    baseColor: clamp(mix(mul(wornIron, mix(0.8, 1.25, relief)), vec3(0.155, 0.089, 0.045), mul(oxidation, 0.37)), 0, 1),
    height: add(mul(relief, 0.0017), mul(sub(casting, 0.5), 0.00019)),
    roughness: mix(mix(0.7, 0.77, oxidation), 0.47, relief),
    metalness: mix(0.71, 0.34, oxidation),
  },
});
