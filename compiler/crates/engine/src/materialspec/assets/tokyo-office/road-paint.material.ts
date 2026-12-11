import {
  alphaCutout, defineMaterial, mix, mul, param, repeat, seed, smoothstep, sub, surface, valueNoise, vec2, vec3,
} from "@superspec/material/v1";

export const meta = {"label":"Tokyo office · Worn road paint","version":1,"starter":true,"tags":["tokyo-office","asphalt","road","marking"]};

const color = param.vec3({ default: vec3(0.68, 0.66, 0.59), range: [0, 1], label: "Paint color" });
const wear = param.scalar({ default: 0.52, range: [0, 1], label: "Exposed aggregate" });
const tile = repeat(surface, vec2(1.6, 0.8));
const traffic = valueNoise(mul(tile, vec2(5, 12.5)), seed("uneven traffic wear"));
const grit = valueNoise(mul(tile, vec2(80, 80)), seed("paint and asphalt grit"));
const worn = mul(wear, smoothstep(0.29, 0.72, traffic));
const coverage = smoothstep(mul(0.36, worn), mix(0.075, 0.53, worn), grit);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 256 }, { screenCoverage: 0.06, resolution: 64 }],
  name: "Worn thermoplastic road paint",
  base: {
    baseColor: mul(color, mix(0.78, 1.02, grit)),
    roughness: mix(0.86, 0.94, traffic),
    height: mul(sub(grit, 0.5), 0.00035),
    opacity: alphaCutout(coverage, 0.5),
  },
});
