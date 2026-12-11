import {
  add, defineLayer, mix, mul, param, seed, smoothstep, valueNoise, vec2, vec3,
} from "@superspec/material/v1";
import { domainWarp, fractal } from "@standard/modules/noise.material";
import { brushSpace, centered, painterlyCoverage, resolvedGrain } from "@standard/modules/painterly-grime-fields.material";

const amount = param.scalar({ default: 0.76, range: [0, 1], label: "Deposit opacity" });
const patchScale = param.scalar({ default: 0.74, range: [0.08, 5], unit: "m", label: "Smudge scale" });
const slope = param.scalar({ default: 0.36, range: [-1.4, 1.4], label: "Brush slope" });
const rarity = param.scalar({ default: 0.54, range: [0.3, 0.85], label: "Rarity threshold" });
const softness = param.scalar({ default: 0.042, range: [0.01, 0.22], label: "Edge softness" });
const detail = param.scalar({ default: 1, range: [0, 1], label: "Brush detail" });
const charcoal = param.vec3({ default: vec3(0.046, 0.041, 0.046), range: [0, 1], label: "Charcoal (linear RGB)" });
const warmAsh = param.vec3({ default: vec3(0.175, 0.133, 0.098), range: [0, 1], label: "Warm ash (linear RGB)" });

const patch = brushSpace(patchScale, slope);
const warped = add(patch, mul(domainWarp(patch, seed("soot-warp")), vec2(0.33, 0.16)));
const smudge = fractal(mul(warped, vec2(1.18, 1.78)), seed("soot-cloud"));
const placement = valueNoise(mul(patch, 0.69), seed("soot-placement"));
const field = mix(smudge, placement, 0.22);
const stroke = mix(0.5, valueNoise(mul(warped, vec2(4.6, 14)), seed("soot-strokes")), resolvedGrain(patchScale, 14));
const raggedEnds = mix(0.5, valueNoise(mul(patch, vec2(17, 36)), seed("soot-fray")), resolvedGrain(patchScale, 36));
const coverage = painterlyCoverage(field, rarity, softness,
  add(mul(centered(stroke), 0.13), mul(centered(raggedEnds), 0.084)), detail);
const streakOpacity = mix(0.65, add(0.24,
  mul(smoothstep(0.24, 0.70, mix(stroke, raggedEnds, 0.33)), 0.76)), detail);
const darkCore = smoothstep(0.48, 0.78, mix(field, stroke, mul(detail, 0.24)));

export default defineLayer({
  name: "Soot scumble",
  coverage: mul(mul(amount, coverage), streakOpacity),
  baseColor: mix(warmAsh, charcoal, darkCore),
});
