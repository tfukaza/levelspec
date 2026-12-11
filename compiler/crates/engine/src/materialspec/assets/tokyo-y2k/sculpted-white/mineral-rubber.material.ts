import { add, defineMaterial, div, fract, length, min, mix, mul, object, param, seed, smoothstep, sub, valueNoise, vec2, vec3 } from "@superspec/material/v1";

export const meta = {"label":"Tokyo Y2K · Mineral-gray rubber tile","version":1,"starter":true,"tags":["tokyo-y2k","sculpted-white","floor","rubber"]};

const tint = param.vec3({default: vec3(0.37, 0.35, 0.32), range: [0, 1], label: "Rubber tint (linear RGB)"});
const roughness = param.scalar({default: 0.55, range: [0.38, 0.9], label: "Rubber finish roughness"});
const emboss = param.scalar({default: 0.00028, range: [0, 0.0006], unit: "m", label: "Coin emboss relief"});
const seams = param.scalar({default: 0, range: [0, 1], label: "Fine tile-joint coverage"});

const batch = valueNoise(mul(object, 8), seed("rubber-batch"));
const granule = valueNoise(mul(object, 480), seed("rubber-granule"));
const cell = sub(fract(div(vec2(object.x, object.y), 0.030)), 0.5);
const coin = sub(1, smoothstep(0.34, 0.43, length(cell)));
const tile = fract(div(vec2(object.x, object.y), vec2(0.12, 0.06)));
const seamX = min(tile.x, sub(1, tile.x));
const seamY = min(tile.y, sub(1, tile.y));
const seam = mul(seams, sub(1, smoothstep(0.00055, 0.00175, min(mul(seamX, 0.12), mul(seamY, 0.06)))));

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Sculpted white mineral rubber tile",
  base: {
    baseColor: mul(tint, mul(mix(0.90, 1.05, mix(batch, granule, 0.38)), sub(1, mul(seam, 0.16)))),
    roughness: add(roughness, mul(sub(granule, 0.5), 0.055)),
    metalness: 0,
    height: sub(add(mul(sub(granule, 0.5), 0.00014), mul(coin, emboss)), mul(seam, 0.00032)),
  },
});
