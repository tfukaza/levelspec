import {
  add, defineLayer, mix, mul, param, seed, smoothstep, sub, valueNoise, vec2, vec3,
} from "@superspec/material/v1";
import { domainWarp, fractal } from "@standard/modules/noise.material";
import { brushSpace, centered, painterlyCoverage, resolvedGrain } from "@standard/modules/painterly-grime-fields.material";

const amount = param.scalar({ default: 0.70, range: [0, 1], label: "Stain opacity" });
const patchScale = param.scalar({ default: 0.92, range: [0.08, 5], unit: "m", label: "Wash scale" });
const rarity = param.scalar({ default: 0.51, range: [0.3, 0.85], label: "Rarity threshold" });
const softness = param.scalar({ default: 0.064, range: [0.01, 0.24], label: "Edge softness" });
const rims = param.scalar({ default: 0.77, range: [0, 1], label: "Drying rim strength" });
const detail = param.scalar({ default: 1, range: [0, 1], label: "Brush detail" });
const umber = param.vec3({ default: vec3(0.175, 0.093, 0.052), range: [0, 1], label: "Umber wash (linear RGB)" });
const slate = param.vec3({ default: vec3(0.055, 0.060, 0.065), range: [0, 1], label: "Damp slate (linear RGB)" });

const patch = brushSpace(patchScale, 0.12);
const warped = add(patch, mul(domainWarp(mul(patch, 0.87), seed("damp-warp")), 0.79));
const stretched = mul(warped, vec2(0.88, 1.48));
const wash = fractal(stretched, seed("damp-wash"));
const upperWash = fractal(add(stretched, vec2(0, 0.16)), seed("damp-wash"));
const sediment = mix(0.5, valueNoise(mul(warped, vec2(7, 13)), seed("damp-sediment")), resolvedGrain(patchScale, 13));
const rimField = add(wash, mul(centered(sediment), 0.036));
const stain = painterlyCoverage(wash, rarity, softness, mul(centered(sediment), 0.092), detail);
const pool = smoothstep(0.012, 0.075, sub(upperWash, wash));
const rimWidth = smoothstep(sub(rarity, 0.029), add(rarity, 0.003), rimField);
const outsideCore = sub(1, smoothstep(add(rarity, 0.012), add(rarity, 0.054), rimField));
const rimBreaks = smoothstep(0.33, 0.67, mix(sediment,
  valueNoise(mul(patch, vec2(14, 10)), seed("damp-rim-gaps")), 0.53));
const rim = mul(mul(mul(rimWidth, outsideCore), pool), mul(mul(detail, rims), rimBreaks));
const pigment = smoothstep(0.25, 0.79, mix(wash,
  valueNoise(mul(warped, 2.3), seed("damp-pigment")), 0.73));

export default defineLayer({
  name: "Damp tide mark",
  coverage: mul(amount, mix(mul(stain, 0.65), 1, rim)),
  baseColor: mix(umber, slate, mix(mul(pigment, 0.72), 1, rim)),
});
