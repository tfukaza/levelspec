// Kowloon concrete, ported from the LevelSpec concrete study (concrete_sampling.glsl,
// concrete_map.glsl, concrete_roughness.glsl and concrete_normal.glsl). Defaults are the study's
// editable art defaults. Coordinates are face-centered meters derived from the receiver's
// bounds, two meters per study UV unit. Seams, cutouts, holes, grime and ground weathering apply
// to walls; `ground` switches to the study's slab relief.
import {
  defineMaterial, param, chippedShoulder, vec2, vec3, add, sub, mul, div, mix, abs, max, min, floor, smoothstep,
  softThreshold, select, and, not, ge, lt, gt, length, pow, valueNoise, variedColor,
  sampleColor, seed, creaseDistance, creaseNormal, dot, world, object, normal, footprint,
  boundsMin, boundsMax, neg, grazingFalloff, scaleSpecular,
} from "@superspec/material/v1";
import type { Scalar, Vec2, Vec3 } from "@superspec/material/v1";
import {
  fractal, fracture, mottledContour, shoulder, pigment, cellRandom, boxDistance, topGrime, domainWarp, modulo, illustrateWithBreakup,
} from "@standard/modules/noise.material";

// Study controls.
const variation = param.bool({ default: true, label: "Texture variation" });
const darknessA = param.scalar({ default: 0.06, range: [0, 0.8], label: "Concrete A darkness" });
const hueAmount = param.scalar({ default: 0.03, range: [0, 0.3], label: "Hue variation" });
const hueAngle = param.scalar({ default: 60, range: [0, 360], unit: "deg", label: "Hue direction" });
const darknessB = param.scalar({ default: 0.075, range: [0, 0.8], label: "Concrete B darkness" });
const blendScale = param.scalar({ default: 9, range: [0.2, 16], label: "Blend frequency" });
const blendContrast = param.scalar({ default: 1, range: [1, 8], label: "Blend contrast" });
const jaggedness = param.scalar({ default: 0.8, range: [0, 2], label: "Edge jaggedness" });
const mottlingBreakup = param.scalar({ default: 0, range: [0, 1], label: "Mottling edge breakup" });
const aggregateFinish = param.scalar({ default: 0, range: [0, 1], label: "Fine aggregate relief" });
const chipScale = param.scalar({ default: 0.24, range: [0.04, 0.8], unit: "m", label: "Chip pattern scale" });
const chipAmount = param.scalar({ default: 0.22, range: [0, 1], label: "Chip amount" });
const intactRoughness = param.scalar({ default: 0.3, range: [0, 1], label: "Intact roughness" });
const chippedRoughness = param.scalar({ default: 0.92, range: [0, 1], label: "Chipped roughness" });
const pastePolish = param.scalar({ default: 0, range: [0, 0.3], label: "Troweled paste polish" });
const chipRelief = param.scalar({ default: 0.0035, range: [0, 0.006], unit: "m", label: "Chip relief" });
const creaseWear = param.bool({ default: true, label: "Edge wear" });
const edgeWidth = param.scalar({ default: 0.014, range: [0.002, 0.05], unit: "m", label: "Edge width" });
const bakedPolishWidth = param.scalar({ default: 1, range: [0.1, 1], label: "Baked edge polish width scale" });
const edgeAngle = param.scalar({ default: 35, range: [1, 179], unit: "deg", label: "Sharpest flat angle" });
const edgeChipping = param.scalar({ default: 0.5, range: [0, 1], label: "Edge chipping" });
const edgeContrast = param.scalar({ default: 1, range: [0, 3], label: "Edge wear contrast" });
const edgeRelief = param.scalar({ default: 1, range: [0, 1], label: "Edge relief" });
const edgeSpecular = param.scalar({ default: 0.18, range: [0, 1], label: "Exposed arris specular" });
const brokenArrises = param.bool({ default: false, label: "Broken arris profile" });
const exportScreenArris = param.bool({ default: false, label: "Export screen-space arris data" });
const cutouts = param.bool({ default: true, label: "Repair cutouts" });
const holes = param.bool({ default: true, label: "Form-tie holes" });
const formworkRelief = param.scalar({ default: 1, range: [0, 1], label: "Formwork relief" });
const grime = param.bool({ default: true, label: "Top grime" });
const groundContact = param.bool({ default: true, label: "Ground weathering" });
const dampness = param.scalar({ default: 0.5, range: [0, 1], label: "Ground dampness" });
const plaster = param.bool({ default: false, label: "Plaster coat" });
const plasterChips = param.bool({ default: true, label: "Plaster loss" });
const ground = param.bool({ default: false, label: "Ground slab" });
// Illustrated finish: photographic grain flattened toward the source means, so the darkness and
// blend fields read as flat painted patches, then warm and cool torn patches and brush dabs.
const flatten = param.scalar({ default: 0, range: [0, 1], label: "Flatten photo grain" });
const illustration = param.scalar({ default: 0, range: [0, 1], label: "Illustrated patches" });
const patchScale = param.scalar({ default: 1.4, range: [0.2, 6], unit: "m", label: "Patch size" });
const warmTint = param.vec3({ default: vec3(1.055, 0.985, 0.93), range: [0, 2], label: "Warm patch tint" });
const coolTint = param.vec3({ default: vec3(0.96, 0.975, 1.03), range: [0, 2], label: "Cool patch tint" });
const brushStrokes = param.scalar({ default: 0.5, range: [0, 1], label: "Brush dabs" });

// The study's recorded linear means of its two source images.
const meanA = vec3(0.37286770477657405, 0.3662141145046476, 0.3582086447939772);
const meanB = vec3(0.20798059217157364, 0.20320214220777086, 0.18970546072187944);
// The linear mean of the plaster image (building-plaster-plain.png).
const plasterMean = vec3(0.7364711472602083, 0.6666688006220737, 0.5692678345895021);

// Face-centered coordinates on the receiver face's dominant plane, as the study maps each face.
const facing = abs(normal);
const onPlane = (v: Vec3): Vec2 =>
  select(ge(facing.z, max(facing.x, facing.y)), vec2(v.x, v.y), select(ge(facing.y, facing.x), vec2(v.x, v.z), vec2(v.y, v.z)));
const meters = onPlane(sub(world, mul(add(boundsMin, boundsMax), 0.5)));
const faceHalf = onPlane(mul(sub(boundsMax, boundsMin), 0.5));
const studyUv = div(meters, 2);
const noiseUv = mul(studyUv, vec2(0.85, 0.68));
const topDistance = sub(boundsMax.z, world.z);
const aboveBase = select(lt(normal.z, -0.5), 1, sub(world.z, boundsMin.z));
const wall = not(ground);

// Two varied source images with darkness fields, an eroded blend and pigment drift.
const sampleA = mix(select(variation, variedColor("textures/concrete-plain.png", studyUv, seed("concrete-a"), 0.32, 1), sampleColor("textures/concrete-plain.png", studyUv)), meanA, flatten);
const uvB = add(mul(studyUv, 1.13), vec2(3.7, 11.2));
const sampleB = mul(
  mix(select(variation, variedColor("textures/concrete-fine-sand.png", uvB, seed("concrete-b"), 0.32, 1), sampleColor("textures/concrete-fine-sand.png", uvB)), meanB, flatten),
  mix(vec3(1), div(meanA, meanB), 0.9),
);
const darkA = mottledContour(fracture(add(mul(noiseUv, 5.4), vec2(5.3, 17.1)), jaggedness, seed("dark-a")), meters, 0.12, mottlingBreakup, seed("dark-a"));
const darkB = mottledContour(fracture(add(mul(noiseUv, 8.28), vec2(73.4, 29.6)), jaggedness, seed("dark-b")), meters, 0.12, mottlingBreakup, seed("dark-b"));
const blend = mottledContour(fracture(add(mul(noiseUv, blendScale), vec2(113.2, 67.8)), jaggedness, seed("blend")), meters, div(0.14, blendContrast), mottlingBreakup, seed("blend"));
const layered = pigment(
  mix(mul(sampleA, sub(1, mul(darknessA, darkA))), mul(sampleB, sub(1, mul(darknessB, darkB))), blend),
  noiseUv, hueAmount, hueAngle, seed("pigment"),
);

// Filled repair rectangles inside 2 m x 1.6 m construction panels; narrow faces stay plain.
const panel = floor(div(meters, vec2(2, 1.6)));
const panelRandom = cellRandom(add(panel, vec2(81.3, 42.7)), seed("cutouts"));
const cutoutActive = and(and(cutouts, wall), and(ge(min(faceHalf.x, faceHalf.y), 0.5), ge(panelRandom.x, 0.28)));
const cutoutDistance = select(
  cutoutActive,
  boxDistance(
    sub(meters, add(mul(add(panel, 0.5), vec2(2, 1.6)), mul(sub(vec2(panelRandom.y, panelRandom.z), 0.5), vec2(0.35, 0.25)))),
    add(vec2(0.3, 0.22), mul(vec2(panelRandom.z, panelRandom.y), vec2(0.25, 0.19))),
  ),
  100,
);
const cutoutCoverage = sub(1, smoothstep(-0.003, 0.003, cutoutDistance));
const repaired = mul(layered, add(vec3(1), mul(cutoutCoverage, add(
  vec3(mul(sub(mul(panelRandom.z, 2), 1), 0.14)),
  mul(vec3(0.045, 0.02, -0.025), sub(mul(panelRandom.y, 2), 1)),
))));

// Construction joints every 2 m, the face rim and repair outlines, with chipped shoulders.
const rim = max(sub(faceHalf, abs(meters)), vec2(0));
const seamDistance = min(min(abs(sub(modulo(add(meters.x, 1), 2), 1)), min(rim.x, rim.y)), abs(cutoutDistance));
const seamGrain = valueNoise(add(mul(meters, 137), vec2(3.1, 8.7)), seed("seam-grain"));
const chippedWidth = add(add(0.009, mul(smoothstep(0.4, 0.78, fractal(mul(meters, 22), seed("seam-pockets"))), 0.037)), mul(sub(seamGrain, 0.5), 0.006));
const pixel = max(mul(footprint, 0.65), 0.0006);
const groove = sub(1, smoothstep(0.002, add(0.006, pixel), seamDistance));
const seamChip = sub(1, smoothstep(mul(chippedWidth, 0.4), add(chippedWidth, pixel), seamDistance));
const seamHeight = sub(
  mul(-0.006, sub(1, smoothstep(0.002, 0.006, seamDistance))),
  mul(mul(0.004, shoulder(seamDistance, chippedWidth)), add(0.5, mul(0.5, seamGrain))),
);

// Form-tie holes on a 1 m grid with 4 cm of face clearance: normal relief only.
const holeCenter = add(floor(meters), 0.5);
const clearance = sub(faceHalf, abs(holeCenter));
const holeRadius = add(length(sub(meters, holeCenter)), mul(sub(valueNoise(mul(meters, 190), seed("holes")), 0.5), 0.003));
const holeHeight = select(and(holes, ge(min(clearance.x, clearance.y), 0.04)), mul(-0.012, sub(1, smoothstep(0.017, 0.028, holeRadius))), 0);

// Walls carry seams and holes; the slab carries the study's fine ground relief.
const reliefHeight = select(wall, mul(add(seamHeight, holeHeight), formworkRelief), add(mul(fractal(mul(studyUv, 65), seed("slab")), 0.0006), mul(valueNoise(mul(studyUv, 420), seed("slab-grain")), 0.00018)));
const reliefDarkness = select(wall, mul(add(mul(groove, 0.24), mul(seamChip, 0.055)), mix(0.55, 1, formworkRelief)), 0);
const reliefExposed = select(wall, mul(seamChip, sub(1, groove)), 0);

// Optional plaster coat: eroded exposure of the substrate, mottled plaster color, a thin lip.
const plasterP = add(mul(studyUv, vec2(2.4, 2)), vec2(28.1, 4.7));
const plasterBroad = fractal(add(plasterP, mul(domainWarp(plasterP, seed("plaster")), mul(0.18, jaggedness))), seed("plaster"));
const plasterField = add(plasterBroad, mul(mul(plasterDetail(plasterP), jaggedness), sub(1, smoothstep(0.025, 0.08, abs(sub(plasterBroad, 0.6))))));
const exposedHeight = select(plaster, select(plasterChips, smoothstep(0.598, 0.602, plasterField), 0), 1);
const exposedColor = select(plaster, select(plasterChips, softThreshold(plasterField, 0.6, 0.004), 0), 1);
const plasterColor = pigment(
  mul(mix(variedColor("@standard/images/building-plaster-plain.png", studyUv, seed("plaster-image"), 0.32, 1), plasterMean, flatten), sub(1, mul(darknessA, fractal(add(mul(studyUv, vec2(3.7, 2.8)), 19.2), seed("plaster-mottling"))))),
  noiseUv, hueAmount, hueAngle, seed("pigment"),
);
const plasterHeight = mul(add(add(0.004, mul(valueNoise(mul(studyUv, 480), seed("plaster-grain")), 0.00016)), mul(fractal(mul(studyUv, 65), seed("plaster-fine")), 0.00035)), sub(1, exposedHeight));

// Chips: an eroded fracture field at its own threshold, crisp for relief, filtered for shading.
const chipP = add(mul(studyUv, div(2, chipScale)), vec2(18.7, 42.3));
const chipThreshold = mix(0.93, 0.53, chipAmount);
const chipBroad = fracture(chipP, jaggedness, seed("chips"));
const chipGrit = add(add(
  mul(sub(valueNoise(add(mul(chipP, 9), 11.3), seed("chips")), 0.5), 0.15),
  mul(sub(valueNoise(add(mul(chipP, 24), 37.1), seed("chips")), 0.5), 0.11)),
  mul(sub(valueNoise(add(mul(chipP, 61), 72.4), seed("chips")), 0.5), 0.07));
const chipField = add(chipBroad, mul(mul(chipGrit, sub(1, smoothstep(0.025, 0.11, abs(sub(chipBroad, chipThreshold))))), jaggedness));
const chipsOn = gt(chipAmount, 0);
const chipRelieved = mul(select(chipsOn, smoothstep(sub(chipThreshold, 0.012), add(chipThreshold, 0.012), chipField), 0), exposedHeight);
const chipShaded = mul(select(chipsOn, softThreshold(chipField, chipThreshold, 0.044), 0), exposedColor);
const chipGrain = add(mul(valueNoise(mul(studyUv, 420), seed("chip-grain")), 0.45), mul(valueNoise(mul(studyUv, 127), seed("chip-grain-b")), 0.55));
const chipHeight = mul(mul(neg(chipRelieved), chipRelief), sub(1.35, mul(chipGrain, 0.7)));

// Ground contact on walls: dark stain bands and moss islands near the base.
const weathering = and(groundContact, wall);
const damp = smoothstep(0.5, 1, dampness);
const clumps = fractal(add(mul(vec2(meters.x, 0), 3.8), vec2(9.2, 22)), seed("ground-clumps"));
const groundGrain = valueNoise(add(mul(studyUv, 280), 7.1), seed("ground-grain"));
const stainLimit = add(add(add(0.06, mul(mul(clumps, clumps), 0.3)), mul(damp, 0.12)), mul(groundGrain, 0.025));
const stain = select(weathering, mul(sub(1, smoothstep(mul(stainLimit, 0.18), stainLimit, aboveBase)), smoothstep(0.2, 0.64, add(clumps, mul(damp, 0.15)))), 0);
const islands = fractal(add(mul(vec2(meters.x, mul(aboveBase, 2.2)), 8), vec2(31.1, 14.6)), seed("ground-islands"));
const moss = select(weathering, mul(mul(
  smoothstep(0.64, 0.79, add(add(islands, mul(damp, 0.12)), mul(groundGrain, 0.09))),
  sub(1, smoothstep(0.015, add(0.11, mul(damp, 0.09)), aboveBase))),
  smoothstep(0.08, 0.4, stain)), 0);
const mossHeight = mul(moss, add(0.0005, mul(groundGrain, 0.0016)));

// 14 mm crease treatment: broken grooves and chipped shoulders, and a shading round-over.
const creaseLimit = add(mul(edgeWidth, 2.5), footprint);
const creaseNearest = creaseDistance("convex", edgeAngle, creaseLimit);
const edgePockets = fractal(add(add(mul(vec2(object.x, object.y), 13), mul(vec2(7.9, 15.3), object.z)), 37.2), seed("edge-pockets"));
const rawEdgeGrit = valueNoise(add(mul(vec2(object.x, object.y), 170), mul(vec2(99, 211), object.z)), seed("edge-grit"));
// Average sub-texel grit before it perturbs the height-derived normal.
const edgeGrit = mix(rawEdgeGrit, 0.5, smoothstep(0.002, 0.006, footprint));
const edgeField = add(edgePockets, mul(sub(edgeGrit, 0.5), 0.08));
// A corner wears in short runs. Width follows the coarse profile and the
// remaining cement paste sets the relief and polish between chipped pockets.
const edgeRun = fractal(mul(vec2(add(object.x, mul(object.y, 0.73)), object.z), 3.4), seed("edge-runs"));
const edgeContinuity = smoothstep(0.29, 0.76, add(mul(edgeRun, 0.74), mul(edgeField, 0.26)));
const shapedWidth = select(brokenArrises, mul(edgeWidth, mix(0.34, 1.18, edgeContinuity)), edgeWidth);
// The chipped share of an arris: 0.5 is the study's, 1 chips nearly all of it.
const chipShoulder = chippedShoulder({ distance: creaseNearest, width: shapedWidth, amount: edgeChipping,
  field: edgeField, grit: edgeGrit, depth: select(brokenArrises, 0.0029, 0.006) });
const edgeShoulder = select(creaseWear, chipShoulder.coverage, 0);
const edgeGroove = select(creaseWear, mul(shoulder(creaseNearest, mul(shapedWidth, 0.34)), smoothstep(0.4, 0.66, edgeField)), 0);
const edgeDarkness = mul(add(mul(0.16, edgeGroove), mul(0.2, edgeShoulder)), edgeContrast);
const edgeHeight = select(creaseWear, mul(chipShoulder.height, edgeRelief), 0);
const roundOver = select(creaseWear, sub(1, smoothstep(0, shapedWidth, creaseNearest)), 0);
// Intact stretches of an exposed corner burnish under contact. Broken pockets
// stay matte. This variation survives a bake into ordinary glTF roughness.
const burnish = mix(1, mix(0.22, 1, smoothstep(0.32, 0.66, edgeField)), aggregateFinish);
const intactArris = mul(edgeContinuity, sub(1, mul(edgeShoulder, 0.88)));
const tipPolish = select(brokenArrises, mul(burnish, intactArris), burnish);
const creaseBend = select(brokenArrises, mul(roundOver, mix(0.23, 0.63, intactArris)), roundOver);
// Less detailed deliveries retain the surface relief but bake a narrower catch into the paste.
const polishRoundOver = select(ge(bakedPolishWidth, 1), roundOver,
  select(creaseWear, sub(1, smoothstep(0, mul(shapedWidth, bakedPolishWidth), creaseNearest)), 0));
const arrisStrength = mul(mul(edgeSpecular, tipPolish), sub(1, moss));
const arris = mul(mul(edgeSpecular, tipPolish), mul(polishRoundOver, sub(1, moss)));
const creaseMiddle = creaseNormal("convex", edgeAngle, add(shapedWidth, footprint));
// The adjacent face's normal: the receiver normal reflected across the crease's middle normal.
const creaseAdjacent = sub(mul(creaseMiddle, mul(2, dot(creaseMiddle, normal))), normal);

// Color composition, in the study's order.
const relieved = add(mul(repaired, sub(1, min(reliefDarkness, 0.85))), mul(vec3(0.012, 0.011, 0.009), reliefExposed));
const coated = illustrateWithBreakup(select(plaster, mix(plasterColor, relieved, exposedColor), relieved),
  meters, illustration, patchScale, warmTint, coolTint, brushStrokes, jaggedness, seed("illustration"), mottlingBreakup);
// Top-edge runoff follows upright faces. A slab cap or soffit has no downhill path in its plane.
const runoffSlope = sub(1, smoothstep(0.5, 0.95, facing.z));
const grimed = mul(coated, sub(vec3(1), mul(vec3(0.68, 0.72, 0.76), select(and(grime, wall),
  mul(runoffSlope, mul(pow(topGrime(div(meters.x, 8), topDistance), 0.75), sub(1, smoothstep(0.85, 1, topDistance)))), 0))));
const chipped = mul(grimed, mix(1, add(0.59, mul(chipGrain, 0.29)), chipShaded));
const stained = mix(mul(chipped, mix(vec3(1), vec3(0.19, 0.16, 0.13), stain)), vec3(0.073, 0.091, 0.022), moss);
const finished = mul(stained, sub(1, min(edgeDarkness, 0.85)));

// Sparse cavities and exposed sand in the paste, sampled in metres. Ease out
// sub-texel relief on distant charts before differentiating height for normals.
const sand = valueNoise(mul(meters, 220), seed("cement-sand"));
const poreNoise = valueNoise(mul(meters, 92), seed("cement-pores"));
const pore = smoothstep(0.72, 0.87, add(poreNoise, mul(sub(sand, 0.5), 0.2)));
const resolvedAggregate = mul(aggregateFinish, sub(1, smoothstep(0.002, 0.009, footprint)));
const aggregateHeight = mul(resolvedAggregate, sub(mul(sub(sand, 0.5), 0.00018), mul(pore, 0.00072)));
const aggregatePigment = mul(resolvedAggregate, sub(mul(sub(sand, 0.5), 0.034), mul(pore, 0.055)));
const surfaceHeight = add(add(add(
  select(plaster, add(mul(reliefHeight, exposedHeight), plasterHeight), reliefHeight),
  chipHeight), mossHeight), edgeHeight);
// Broad trowel patches keep a dry concrete face from reflecting uniformly.
const trowel = select(gt(pastePolish, 0), mul(pastePolish, smoothstep(0.25, 0.76,
  fracture(mul(meters, 2.4), 0.55, seed("paste-polish")))), 0);
const intact = mix(max(0, sub(intactRoughness, trowel)), 0.96, select(plaster, sub(1, exposedColor), 0));
const pasteRoughness = mix(mix(intact, chippedRoughness, chipShaded), 0.95, moss);
const poreCoverage = mul(0.22, mul(pore, resolvedAggregate));
const matteRoughness = mix(pasteRoughness, 0.94, poreCoverage);
// Keep the original roughness ratio even where mineral pores dilute the polish.
const screenArrisAmount = select(creaseWear, div(
  mul(mul(0.45, arrisStrength), mul(pasteRoughness, sub(1, poreCoverage))), max(0.0001, matteRoughness)), 0);

export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Kowloon concrete",
  base: {
    baseColor: clamp01(mul(finished, add(1, aggregatePigment))),
    roughness: select(exportScreenArris, matteRoughness,
      mix(mul(pasteRoughness, sub(1, mul(0.45, arris))), 0.94, poreCoverage)),
    // Arena authoring reads this linear attachment into existing data channels.
    emissive: select(exportScreenArris,
      vec3(min(1, div(creaseNearest, mul(2, shapedWidth))), 0, screenArrisAmount), vec3(0)),
    metalness: 0,
    height: add(surfaceHeight, aggregateHeight),
    // The study's post-relief round-over: the bumped normal plus the adjacent face's normal,
    // weighted by distance to the crease, renormalized (concrete_normal.glsl).
    normalOffset: mul(creaseAdjacent, mul(creaseBend, edgeRelief)),
  },
  live: [
    grazingFalloff({ from: 0.3, to: 0.06, mask: arris }),
    scaleSpecular({ factor: add(1, arris) }),
  ],
});

function plasterDetail(p: Vec2): Scalar {
  return add(add(add(add(
    mul(sub(valueNoise(mul(p, 13), seed("plaster-detail")), 0.5), 0.055),
    mul(sub(valueNoise(add(mul(p, 31), 17.3), seed("plaster-detail")), 0.5), 0.015)),
    mul(sub(valueNoise(add(mul(p, 83), 39.1), seed("plaster-detail")), 0.5), 0.028)),
    mul(sub(valueNoise(add(mul(p, 173), 81.7), seed("plaster-detail")), 0.5), 0.012)),
    mul(sub(valueNoise(add(mul(p, 347), 13.9), seed("plaster-detail")), 0.5), 0.004));
}

function clamp01(color: Vec3): Vec3 {
  return min(max(color, vec3(0)), vec3(1));
}

