import {
  defineLayer, param, abs, add, sub, mul, max, mix, smoothstep, valueNoise, fbm,
  vec3, seed, object, footprint, below,
} from "@superspec/material/v1";

const grainStrength = param.scalar({ default: 1, range: [0, 1], label: "Plaster grain" });
const repairStrength = param.scalar({ default: 0.65, range: [0, 1], label: "Plaster repairs" });
const toneVariation = param.scalar({ default: 0, range: [0, 1], label: "Fractal plaster tone" });

// Keep the scale in metres, including on curved faces. The long axis of
// the trowel marks lies across the wall, with a small climb or fall.
const trowelAt = vec3(mul(object.x, 3.8), mul(object.y, 3.8),
  mul(add(object.z, add(mul(object.x, 0.13), mul(object.y, -0.08))), 16));
const trowel = valueNoise(trowelAt, seed("plaster-trowel"));
const body = valueNoise(mul(object, 2.2), seed("plaster-body"));
const sand = valueNoise(mul(object, 94), seed("plaster-sand"));
const poreField = add(valueNoise(mul(object, 38), seed("plaster-pores")), mul(sub(sand, 0.5), 0.21));
const pores = smoothstep(0.67, 0.87, poreField);
const fineGrain = mul(grainStrength, sub(1, smoothstep(0.005, 0.019, footprint)));

// Sparse hand-applied repairs have coherent interiors and ragged contours.
// The coarse field places them. Smaller noise only disturbs the margin.
const patchShift = mul(sub(valueNoise(mul(object, 5.3), seed("plaster-patch-shift")), 0.5), 0.29);
const patchAt = add(mul(object, 1.6), mul(vec3(0.8, -0.55, 1), patchShift));
const patchField = valueNoise(patchAt, seed("plaster-patches"));
const patchEdge = sub(patchField, 0.8);
const patchMargin = sub(1, smoothstep(0.018, 0.075, abs(patchEdge)));
const chips = valueNoise(mul(object, 31), seed("plaster-repair-chips"));
const jaggedEdge = add(patchEdge, mul(patchMargin,
  add(mul(sub(trowel, 0.5), 0.065), mul(sub(chips, 0.5), 0.055))));
const repairBody = mul(repairStrength, smoothstep(-0.011, 0.023, jaggedEdge));
const chippedLip = mul(mul(repairStrength, smoothstep(0.49, 0.8, chips)),
  sub(smoothstep(-0.034, -0.006, jaggedEdge), smoothstep(-0.003, 0.026, jaggedEdge)));
const pigment = add(1, add(
  mul(add(mul(sub(body, 0.5), 0.075), mul(sub(trowel, 0.5), 0.06)), grainStrength),
  mul(sub(mul(sub(sand, 0.5), 0.027), mul(pores, 0.05)), fineGrain),
));
// The raised repair is thin. Fine pores stay in the pigment and roughness.
const repairGrit = valueNoise(mul(object, 19), seed("plaster-repair-grit"));
const troweledFill = add(0.0004, mul(grainStrength,
  add(mul(sub(trowel, 0.5), 0.00038), mul(sub(repairGrit, 0.5), 0.00023))));
const relief = sub(mul(repairBody, troweledFill), mul(chippedLip, 0.0002));
const repairTone = mix(vec3(0.86, 0.88, 0.89), vec3(0.96, 0.96, 0.94), repairGrit);
const chipLipTone = mix(vec3(1), vec3(0.86, 0.85, 0.82), chippedLip);

// Pigment drifts through the intact coat in object metres, including around
// curved returns. Center both fields and leave repair and chip colors legible.
const clouds = sub(fbm(mul(object, 1.45), seed("plaster-tone"), 4), 0.5);
const freckles = sub(fbm(mul(object, 11), seed("plaster-fine-tone"), 3), 0.5);
const hue = sub(fbm(mul(object, 1.12), seed("plaster-hue"), 4), 0.5);
const resolvedFreckles = mul(freckles, sub(1, smoothstep(0.012, 0.045, footprint)));
const valueDrift = add(mul(clouds, 0.24), mul(resolvedFreckles, 0.075));
const hueDrift = mul(vec3(0.16, -0.022, -0.24), hue);
const coatStrength = mul(toneVariation, sub(1, mul(0.62, repairBody)));
const coatTone = add(vec3(1), mul(add(vec3(valueDrift), hueDrift), coatStrength));

const dryPaint = mix(0.82, mix(0.74, 0.83, trowel), grainStrength);
const fillRoughness = mix(0.85, 0.98, repairGrit);
const roughness = max(below.roughness, mix(add(dryPaint, mul(pores, mul(0.055, fineGrain))),
  fillRoughness, max(repairBody, chippedLip)));

export default defineLayer({
  name: "Kowloon plaster finish",
  coverage: 1,
  baseColor: mul(mul(mix(vec3(1), repairTone, repairBody), pigment), mul(chipLipTone, coatTone)),
  roughness,
  height: relief,
  blend: { baseColor: "multiply", height: "add" },
});
