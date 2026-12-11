import {
  abs, add, boundsMin, cellular, defineLayer, div, max, mix, mul, noise, normal, param,
  rotate, seed, smoothstep, sub, valueNoise, vec2, vec3, world,
} from "@superspec/material/v1";
import { domainWarp, fractal } from "@standard/modules/noise.material";
import { centered, grimePlane, painterlyCoverage, resolvedGrain } from "@standard/modules/painterly-grime-fields.material";

const amount = param.scalar({ default: 0.85, range: [0, 1], label: "Deposit opacity" });
const patchScale = param.scalar({ default: 0.57, range: [0.08, 5], unit: "m", label: "Colony scale" });
const rarity = param.scalar({ default: 0.57, range: [0.3, 0.85], label: "Rarity threshold" });
const softness = param.scalar({ default: 0.035, range: [0.01, 0.22], label: "Edge softness" });
const baseBias = param.scalar({ default: 0.96, range: [0, 1], label: "Shelter at wall base" });
const rise = param.scalar({ default: 0.78, range: [0.05, 4], unit: "m", label: "Maximum growth above base" });
const detail = param.scalar({ default: 1, range: [0, 1], label: "Brush detail" });
const olive = param.vec3({ default: vec3(0.026, 0.042, 0.017), range: [0, 1], label: "Wet moss (linear RGB)" });
const ochre = param.vec3({ default: vec3(0.121, 0.137, 0.058), range: [0, 1], label: "Dry tips (linear RGB)" });

const patch = div(grimePlane, patchScale);
const warped = add(patch, mul(domainWarp(patch, seed("moss-outline")), 0.29));

// Moisture collects in a few pockets along the foot of an upright receiver.
// Horizontal surfaces still use the same patch field across the full plane.
const wall = sub(1, smoothstep(0.3, 0.68, abs(normal.z)));
const height = div(max(0, sub(world.z, boundsMin.z)), rise);
const rootSpacing = valueNoise(mul(div(world.xy, patchScale), 0.92), seed("moss-wet-pockets"));
const reach = mix(0.20, 1, smoothstep(0.29, 0.80, rootSpacing));
const sheltered = mul(sub(1, smoothstep(mul(reach, 0.20), reach, height)), wall);
const wetFoot = mul(wall, rootSpacing);
const footBias = mul(baseBias, wall);
const placement = mix(1, sheltered, footBias);

const colonies = fractal(mul(warped, vec2(0.83, 1.47)), seed("moss-colonies"));
const rootBand = mul(sub(1, smoothstep(0.015, 0.42, height)), smoothstep(0.27, 0.68, wetFoot));
const bareChannels = smoothstep(0.53, 0.77, noise(mul(rotate(warped, -0.25), vec2(5.6, 2.9)), seed("moss-bare-channels")));
const field = sub(add(mix(colonies, wetFoot, mul(footBias, 0.38)), mul(mul(rootBand, footBias), 0.28)),
  mul(bareChannels, mix(0.035, 0.16, detail)));
const brush = rotate(add(patch, mul(domainWarp(patch, seed("moss-nap-warp")), 0.11)), 0.58);
const clumps = noise(mul(brush, vec2(11, 18)), seed("moss-tufts"));
const curledTips = noise(mul(rotate(brush, -0.87), vec2(25, 13)), seed("moss-curled-tips"));
const bristles = mix(0.5, noise(mul(rotate(brush, 0.31), vec2(67, 36)), seed("moss-dry-brush")), resolvedGrain(patchScale, 67));
const tufts = cellular(mul(brush, vec2(38, 49)), seed("moss-tip-sites"));
const ruffledTufts = add(tufts, mul(centered(bristles), 0.92));
const tips = mix(0.5, sub(1, smoothstep(0.12, 0.53, ruffledTufts)), resolvedGrain(patchScale, 49));
const rimBreakup = add(mul(centered(clumps), 0.228),
  add(mul(centered(curledTips), 0.13), mul(centered(bristles), 0.093)));
const moss = painterlyCoverage(field, rarity, softness, rimBreakup, detail);
const damp = smoothstep(sub(rarity, 0.065), add(rarity, 0.059), field);

// Layer damp, irregular brush marks, with smaller dry tips caught in the mat.
const dryPigment = mul(smoothstep(0.32, 0.82, tips), smoothstep(0.38, 0.75, mix(curledTips, bristles, 0.52)));
const bodyTone = smoothstep(0.30, 0.74, mix(clumps, curledTips, 0.44));
const pigment = mix(mul(colonies, 0.24), add(mul(bodyTone, 0.44), mul(dryPigment, 0.55)), detail);
const nap = mix(0.81, mix(0.71, 0.98, mix(clumps, curledTips, 0.39)), detail);

export default defineLayer({
  name: "Moss bloom",
  coverage: mul(mul(amount, placement), mix(mul(damp, 0.075), nap, moss)),
  baseColor: mix(olive, ochre, pigment),
});
