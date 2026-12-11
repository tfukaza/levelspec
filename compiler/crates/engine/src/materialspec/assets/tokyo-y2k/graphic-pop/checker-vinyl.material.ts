import {
  abs, add, defineMaterial, div, floor, fract, max, mix, mul, param,
  seed, smoothstep, sub, surface, valueNoise, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K Graphic Pop checker vinyl","version":1,"starter":true,"tags":["tokyo-y2k","graphic-pop","floor","vinyl"]};

const red = param.vec3({ default: vec3(0.342, 0.017, 0.036), range: [0, 1], label: "Ruby tile (linear RGB)" });
const ivory = param.vec3({ default: vec3(0.855, 0.815, 0.775), range: [0, 1], label: "Ivory tile (linear RGB)" });
const pitch = param.scalar({ default: 0.5, range: [0.25, 0.75], unit: "m", label: "Tile width" });
const offsetU = param.scalar({ default: 0, range: [-12, 12], unit: "m", label: "Pattern U offset" });
const offsetV = param.scalar({ default: 0, range: [-12, 12], unit: "m", label: "Pattern V offset" });

const scaled = div(add(surface, vec2(offsetU, offsetV)), pitch);
const cell = floor(scaled);
const phase = mul(2, fract(mul(add(cell.x, cell.y), 0.5)));
const inTile = abs(sub(fract(scaled), vec2(0.5, 0.5)));
const edgeDistance = mul(sub(0.5, max(inTile.x, inTile.y)), pitch);
const seam = sub(1, smoothstep(0.0004, 0.0016, edgeDistance));
const grain = valueNoise(mul(surface, 175), seed("vinyl grain"));
const variation = valueNoise(add(cell, vec2(0.5, 0.5)), seed("vinyl dye lots"));
const pigment = mul(mix(ivory, red, phase), add(0.962, add(mul(variation, 0.034), mul(grain, 0.024))));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Graphic Pop checker vinyl",
  base: {
    baseColor: mul(pigment, sub(1, mul(seam, 0.15))),
    roughness: add(0.35, add(mul(grain, 0.06), mul(seam, 0.2))),
    height: add(mul(seam, -0.0003), mul(sub(grain, 0.5), 0.000045)),
    metalness: 0,
  },
});
