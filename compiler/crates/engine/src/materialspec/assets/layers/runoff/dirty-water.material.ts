import {
  abs, add, clamp, defineLayer, div, exp, floor, footprint, gt, hash, length, max, min, mix, mul, param, pow, seed, select,
  smoothstep, sub, valueNoise, vec2, vec3, zoneCoord, zoneExtent,
} from "@superspec/material/v1";
import type { Scalar, ScalarInput } from "@superspec/material/v1";

const amount = param.scalar({ default: 0.86, range: [0, 1], label: "Runoff opacity" });
const color = param.vec3({ default: vec3(0.27, 0.23, 0.19), range: [0, 1], label: "Base tint multiplier" });
const colorVariation = param.scalar({ default: 0.90, range: [0, 1], label: "Color variation" });
const pigmentGrain = param.scalar({ default: 0.67, range: [0, 1], label: "Fine color variation" });
const pigmentStretch = param.scalar({ default: 5.5, range: [1, 14], label: "Vertical color stretch" });
const olive = param.vec3({ default: vec3(0.48, 0.53, 0.14), range: [0, 1], label: "Olive tint multiplier" });
const earth = param.vec3({ default: vec3(0.50, 0.28, 0.13), range: [0, 1], label: "Earth tint multiplier" });
const charcoal = param.vec3({ default: vec3(0.13, 0.14, 0.115), range: [0, 1], label: "Charcoal tint multiplier" });
const reach = param.scalar({ default: 1, range: [0.08, 6], unit: "m", label: "Maximum streak length" });
const spread = param.scalar({ default: 0.115, range: [0.01, 0.34], label: "Streak spread" });
const taperStrength = param.scalar({ default: 0.73, range: [0, 1], label: "Downhill taper" });
const softness = param.scalar({ default: 0.60, range: [0, 1], label: "Streak edge softness" });
const spacing = param.scalar({ default: 0.63, range: [0.25, 3], unit: "m", label: "Drip source spacing" });
const sourceWidth = param.scalar({ default: 0.24, range: [0.018, 1.2], unit: "m", label: "Source stain width" });
const splitStart = param.scalar({ default: 0.18, range: [0.03, 0.5], label: "Where the streaks split" });
const branchStrength = param.scalar({ default: 0.80, range: [0, 1], label: "Sub-streak strength" });
const lipAmount = param.scalar({ default: 1, range: [0, 1], label: "Buildup under the lip" });
const filamentAmount = param.scalar({ default: 0.30, range: [0, 1], label: "Fine streak strength" });
const sway = param.scalar({ default: 0.040, range: [0, 0.065], unit: "m", label: "Lateral drift range" });
const edgeBreakup = param.scalar({ default: 0.38, range: [0, 1], label: "Streak edge breakup" });
const residueVariation = param.scalar({ default: 0.28, range: [0, 1], label: "Residue opacity variation" });
const patternOffset = param.scalar({ default: 0, range: [0, 24], unit: "m", label: "Pattern offset" });

// The item supplies downhill zones below the selected sills, coping or ledges.
const zone = zoneCoord("zone");
const extent = zoneExtent("zone");
const down = max(0, zone.y);
const depth = div(down, reach);
const taper = mul(taperStrength, smoothstep(0.04, 0.92, depth));
const along = add(zone.x, patternOffset);
const across = div(along, spacing);
const row = mul(zone.z, 257);

// The source stays fixed where water leaves the lip. A shallow, bounded drift
// picks out small irregularities in the surface as the water travels downhill.
const slowDrift = valueNoise(vec2(add(mul(along, 6), row), mul(down, 4.2)), seed("runoff-drift"));
const fineDrift = valueNoise(vec2(add(mul(along, 19), row), mul(down, 11)), seed("runoff-fine-drift"));
const drift = mul(mul(sway, smoothstep(0.008, 0.19, down)), sub(mix(slowDrift, fineDrift, 0.25), 0.5));
const course = div(add(along, drift), spacing);

const broad = valueNoise(vec2(across, row), seed("runoff-band"));
const runLength = valueNoise(vec2(mul(course, 2.85), row), seed("runoff-length"));
const streak = valueNoise(vec2(mul(course, 8.7), row), seed("runoff-streaks"));
const band = mul(lipAmount, mul(mix(0.16, 0.65, broad),
  exp(div(sub(0, depth), mix(0.045, 0.17, broad)))));

// Widening lowers the cutoff around the same streaks. Softness controls
// the falloff across their width, independently of the downhill fade.
const edgeCutoff = mix(0.74, 0.31, smoothstep(0.01, 0.34, spread));
const feather = mix(0.04, 0.43, softness);
const crust = valueNoise(vec2(add(mul(along, 62), row), mul(down, 13)), seed("runoff-streak-contour"));
const grains = valueNoise(vec2(mul(along, 132), add(mul(down, 59), row)), seed("runoff-contour-grains"));
const breakUp = mul(edgeBreakup, mul(0.48, sub(mix(crust, grains, 0.31), 0.5)));
const brokenEdge = add(streak, breakUp);
const streakProfile = smoothstep(sub(edgeCutoff, mul(feather, 0.5)),
  add(edgeCutoff, mul(feather, 0.5)), brokenEdge);
const thread = valueNoise(vec2(mul(course, 24), row), seed("runoff-fine-streaks"));
const threadProfile = smoothstep(sub(0.71, mul(feather, 0.38)), add(0.71, mul(feather, 0.30)),
  add(thread, mul(breakUp, 1.25)));
const filaments = mul(mul(filamentAmount, threadProfile), smoothstep(0.24, 0.76, streak));
const streakStrength = add(mul(0.34, mul(streakProfile, pow(streak, 1.7))), filaments);
const runs = mul(streakStrength, exp(div(sub(0, depth), mix(0.12, 0.68, runLength))));

const cornerStyle = sub(1, smoothstep(0.08, 0.18, sourceWidth));
const facadeStyle = smoothstep(0.36, 0.57, sourceWidth);

// A small joint leaves a compact mark and at most one faint parallel drip.
const outlet = (cell: Scalar, channel: ScalarInput): Scalar =>
  hash(vec3(cell, floor(mul(zone.z, 65536)), channel), seed("runoff-outlet"));
const split = smoothstep(mul(0.40, splitStart), add(splitStart, 0.23), depth);
const profile = (x: Scalar, width: Scalar): Scalar =>
  sub(1, smoothstep(mul(width, mix(0.83, 0.34, softness)),
    mul(width, add(1, mul(0.27, softness))), abs(x)));
const sheet = (x: Scalar, width: Scalar): Scalar =>
  mul(profile(x, mul(width, add(mix(1, 0.75, split), breakUp))),
    sub(1, smoothstep(mul(splitStart, 0.36), add(splitStart, 0.26), depth)));
const ribbon = (x: Scalar, width: Scalar, end: Scalar): Scalar =>
  mul(profile(x, mul(width, add(mix(1, 0.60, clamp(depth, 0, 1)), sub(breakUp, mul(taper, 0.32))))),
    mul(split, sub(1, smoothstep(mul(end, 0.43), end, depth))));

const pinDrips = (cell: Scalar, x: Scalar, width: Scalar): Scalar =>
  max(ribbon(x, mul(width, 0.48), mix(0.54, 0.96, outlet(cell, 5))),
    mul(smoothstep(0.5, 0.82, outlet(cell, 6)),
      ribbon(add(x, mul(width, 0.59)), mul(width, 0.21), mix(0.29, 0.66, outlet(cell, 7)))));

const deposited = (cell: Scalar, x: Scalar, width: Scalar): Scalar =>
  mul(max(mul(0.89, sheet(x, width)), mul(branchStrength, pinDrips(cell, x, width))),
    mix(0.38, 1, smoothstep(0.07, 0.89, outlet(cell, 2))));

const source = (cell: Scalar): Scalar =>
  deposited(cell, mul(sub(course, add(cell, mix(0.21, 0.79, outlet(cell, 0)))), spacing),
    min(mul(sourceWidth, mix(0.34, 0.69, outlet(cell, 1))), mul(spacing, 0.40)));

const sourceCell = floor(course);
const grouped = max(source(sub(sourceCell, 1)), max(source(sourceCell), source(add(sourceCell, 1))));
const cornerCoverage = add(mul(0.29, add(band, runs)), grouped);

// Ordinary walls and façades share the wet areas and feeder streams. The
// streams stay in world meters, so a narrower wet area contains fewer tracks.
const facadeX = add(along, mul(drift, 0.72));
const largePools = valueNoise(vec2(div(facadeX, sourceWidth), row), seed("runoff-catchments"));
const seamPools = valueNoise(vec2(mul(across, 2.4), row), seed("runoff-seam-catchments"));
const catchment = mix(largePools, seamPools, 0.39);
const feeder = valueNoise(vec2(add(mul(facadeX, 9.1), row), 6.7), seed("runoff-feeders"));
const rivulet = valueNoise(vec2(mul(facadeX, 33), row), seed("runoff-rivulets"));
const dryGaps = valueNoise(vec2(add(mul(facadeX, 5.7), row), mul(down, 2.9)), seed("runoff-dry-gaps"));
const runout = valueNoise(vec2(mul(facadeX, 13.3), row), seed("runoff-facade-runout"));
// Keep the same paths at every height. Raising the cutoffs with depth
// shrinks each wet area inward, with its darkest channels lasting longest.
const wetCutoff = add(mix(0.39, 0.25, smoothstep(0.01, 0.34, spread)), mix(0.07, 0, facadeStyle));
const wetArea = smoothstep(add(wetCutoff, mul(taper, 0.36)), add(0.69, mul(taper, 0.23)), catchment);
const feederShape = smoothstep(sub(mix(0.60, 0.56, facadeStyle), mul(feather, 0.24)),
  add(0.72, mul(feather, 0.16)), sub(add(feeder, mul(breakUp, 1.4)), mul(taper, 0.20)));
const channel = smoothstep(sub(mix(0.68, 0.64, facadeStyle), mul(feather, 0.12)),
  0.79, sub(add(rivulet, mul(breakUp, 1.65)), mul(taper, 0.17)));
const feeding = mul(wetArea, mix(0.38, 1, smoothstep(0.17, 0.80, dryGaps)));
const dampLength = mix(0.38, 1, runout);
const washFade = sub(1, smoothstep(mul(splitStart, 0.26), dampLength, depth));
const lipReach = mul(mix(0.59, 1, facadeStyle), mix(0.065, 0.28, catchment));
const veil = mul(mul(lipAmount, wetArea),
  mul(add(0.49, mul(0.46, feederShape)), exp(div(sub(0, down), lipReach))));
const tongues = mul(mul(branchStrength, feeding), mul(add(0.26, mul(0.53, feederShape)), washFade));
const persistent = sub(1, smoothstep(mul(splitStart, 0.86), mix(0.51, 1, runout), depth));
const channelArea = smoothstep(mix(0.32, 0.24, facadeStyle), mix(0.66, 0.58, facadeStyle),
  sub(catchment, mul(taper, 0.18)));
const darkChannels = mul(mul(branchStrength, channelArea),
  mul(max(mul(channel, add(0.34, filamentAmount)), mul(0.47, pow(feederShape, 1.6))), persistent));
const wallCoverage = add(add(veil, tongues), darkChannels);
const residue = mix(sub(1, residueVariation), 1,
  valueNoise(vec2(add(mul(along, 35), row), mul(down, 48)), seed("runoff-residue")));
// Give each exposed spot a physical size and a feathered rim. Fade out
// spots that no longer cover enough texels to retain their shape.
const crustCellSize = 0.029;
const crustPoint = div(vec2(along, down), crustCellSize);
const crustCell = floor(crustPoint);
const crustKey = seed("runoff-crust-grain");
const crustX = hash(vec3(crustCell, row), crustKey);
const crustY = hash(vec3(crustCell, add(row, 1)), crustKey);
const crustShape = hash(vec3(crustCell, add(row, 2)), crustKey);
const crustPresence = hash(vec3(crustCell, add(row, 3)), crustKey);
const crustCenter = mix(vec2(0.35), vec2(0.65), vec2(crustX, crustY));
const crustAspect = vec2(mix(0.90, 1.16, crustY), mix(0.87, 1.12, crustX));
const crustOffset = mul(sub(sub(crustPoint, crustCell), crustCenter), crustCellSize);
const crustDistance = length(mul(crustOffset, crustAspect));
const crustRadius = mul(mix(0.0036, 0.0058, crustShape), mix(0.82, 1.17, grains));
const crustFeather = mul(0.5, clamp(mul(footprint, 1.65), 0.0031, 0.004));
const resolvedCrust = sub(1, smoothstep(0.16, 0.29, div(footprint, mul(crustRadius, 2))));
const crustProfile = sub(1, smoothstep(sub(crustRadius, crustFeather), add(crustRadius, crustFeather), crustDistance));
const crustGaps = mul(mul(crustProfile, resolvedCrust), smoothstep(0.60, 0.85, crustPresence));
const exposedSpecks = mul(mul(sub(1, cornerStyle), mul(residueVariation, 0.58)),
  mul(smoothstep(0.18, 0.56, add(darkChannels, mul(0.46, veil))), crustGaps));

// The photos show olive buildup near some sources and earthier wash between
// darker tracks. Tint changes independently from the coverage of the deposit.
const pigment = valueNoise(vec2(add(mul(course, 3.1), row), mul(depth, 2.1)), seed("runoff-pigment"));
const pigmentPoint = vec2(mul(facadeX, 14), div(mul(down, 14), pigmentStretch));
const pigmentCoarse = valueNoise(add(pigmentPoint, vec2(row, 11.8)), seed("runoff-pigment-coarse"));
const pigmentMiddle = valueNoise(add(mul(pigmentPoint, 2.1), vec2(row, 24.3)), seed("runoff-pigment-middle"));
const pigmentFine = valueNoise(add(mul(pigmentPoint, 4.7), vec2(row, 44.6)), seed("runoff-pigment-fine"));
const pigmentFractal = add(mul(pigmentCoarse, 0.52), add(mul(pigmentMiddle, 0.30), mul(pigmentFine, 0.18)));
const grainTint = smoothstep(0.24, 0.77, pigmentFractal);
const mottledPigment = mix(pigment, grainTint, pigmentGrain);
const mossTint = mul(smoothstep(0.31, 0.73, mottledPigment), sub(1, smoothstep(0.17, 0.83, depth)));
const darkTint = mul(smoothstep(0.51, 0.98, add(streak, mul(thread, 0.16))),
  mix(0.28, 0.78, smoothstep(0.27, 0.77, runLength)));
const facadeDarkTint = max(darkTint, smoothstep(0.12, 0.68, add(darkChannels, mul(0.55, veil))));
const darkGrain = mix(1, mix(0.70, 1.26, sub(1, grainTint)), pigmentGrain);
const runoffTint = mix(color, mix(mix(earth, olive, mossTint), charcoal,
  clamp(mul(mix(facadeDarkTint, darkTint, cornerStyle), darkGrain), 0, 1)), colorVariation);

const reachFade = sub(1, smoothstep(0.72, 1, depth));
const zoneFade = sub(1, smoothstep(0.80, 1, div(down, max(0.01, extent.y))));
const stain = pow(clamp(mul(mix(wallCoverage, cornerCoverage, cornerStyle), residue), 0, 1), 0.78);
const coverage = mul(mul(amount, stain), mul(sub(1, exposedSpecks), mul(reachFade, zoneFade)));

export default defineLayer({
  name: "Dirty-water runoff",
  coverage: select(gt(extent.x, 0), coverage, 0),
  baseColor: runoffTint,
  blend: { baseColor: "multiply" },
});
