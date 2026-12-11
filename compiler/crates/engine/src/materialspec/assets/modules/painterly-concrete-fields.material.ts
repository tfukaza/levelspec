import {
  type Scalar, type ScalarInput, type Vec3, add, adjustNormal, chippedShoulder, clamp,
  creaseDistance, creaseNormal, div, dot, floor, footprint, gt, hash, lt, max, metricEdgeMask, min, mix, mul,
  normal, param, pow, sampleColor, sampleData, seed, select, smoothstep, sub, surface,
  textureScatter, textureTiling, valueNoise, variedColor, vec2, vec3, voronoiColor, world,
} from "@superspec/material/v1";
import { blurConcreteHue, concreteHueBlurMask, concreteHueFractal } from "@standard/modules/concrete-hue.material";
import { poreFreckles } from "@standard/modules/pores.material";
import { fracture } from "@standard/modules/noise.material";
import { filteredEdgeBand } from "@standard/modules/screen-edge-width.material";

const tint = param.vec3({ default: vec3(0.42, 0.41, 0.38), range: [0, 1], label: "Cast color" });
const textureScale = param.scalar({ default: 4, range: [0.1, 10], unit: "m", label: "Base texture scale" });
const baseContrastReduction = param.scalar({ default: 0.60, range: [0, 1], label: "Base contrast reduction" });
const hueAmount = param.scalar({ default: 0.23, range: [0, 0.35], label: "Blue pigment variation" });
export const hueScale = param.scalar({ default: 1, range: [0.1, 5], unit: "m", label: "Hue pattern scale" });
export const hueBlur = param.scalar({ default: 0.10, range: [0, 0.5], unit: "m", label: "Maximum hue blur radius" });
export const hueEdgeDetail = param.scalar({ default: 0.70, range: [0, 1], label: "Hue edge detail" });
export const pigmentTransition = param.scalar({ default: 0.008, range: [0.002, 0.05], unit: "m/px", label: "Close pigment transition" });
export const middlePigmentSize = param.scalar({ default: 0.75, range: [0.15, 4], unit: "m", label: "Middle pigment scale" });
export const farPigmentSize = param.scalar({ default: 3.6, range: [1, 15], unit: "m", label: "Distant pigment scale" });
export const middlePigmentContrast = param.scalar({ default: 0.11, range: [0, 0.35], label: "Middle pigment contrast" });
export const farPigmentContrast = param.scalar({ default: 0.085, range: [0, 0.35], label: "Distant pigment contrast" });
export const nearStainWidth = param.scalar({ default: 0.12, range: [0.02, 0.4], unit: "m", label: "Close edge discoloration width" });
export const middleStainWidth = param.scalar({ default: 0.55, range: [0.15, 1.5], unit: "m", label: "Middle edge discoloration width" });
export const farStainWidth = param.scalar({ default: 1.8, range: [0.5, 4], unit: "m", label: "Distant edge discoloration width" });
export const stainStrength = param.scalar({ default: 0.13, range: [0, 0.3], label: "Edge discoloration strength" });
const randomizeTiles = param.bool({ default: true, label: "Randomized tiling" });
const voronoiTiles = param.bool({ default: true, label: "Voronoi patches" });
const edgeBlend = param.scalar({ default: 0.115, range: [0.005, 0.18], label: "Tile edge blend" });
const edgeWarp = param.scalar({ default: 0.16, range: [0, 0.2], label: "Tile edge irregularity" });
const tileRotation = param.scalar({ default: 22, range: [0, 360], unit: "deg", label: "Tile rotation range" });
const mirrorTiles = param.bool({ default: true, label: "Random crop mirroring" });
const tileContrast = param.scalar({ default: 0.45, range: [0, 1], label: "Tile blend contrast" });
const patchSize = param.scalar({ default: 0.85, range: [0.08, 10], unit: "m", label: "Tile patch spacing" });
const detailSize = param.scalar({ default: 0.30, range: [0, 2], unit: "m", label: "Source detail size" });
const weathering = param.scalar({ default: 0.055, range: [0, 1], label: "Chip strength" });
const weatherThreshold = param.scalar({ default: 0.52, range: [0, 1], label: "Chip coverage threshold" });
const weatherColorVariation = param.scalar({ default: 0.40, range: [0, 1], label: "Weathering color variation" });
// Keep the parameter key used by existing floor bindings.
const mottleScale = param.scalar({ default: 0.25, range: [0.05, 2], unit: "m", label: "Chip texture repeat" });
export const relief = param.scalar({ default: 0.00027, range: [0, 0.001], unit: "m", label: "Weathering depth" });
const pinholeDensity = param.scalar({ default: 0.18, range: [0, 1], label: "Pinhole density" });
const pinholeScale = param.scalar({ default: 0.011, range: [0.003, 0.024], unit: "m", label: "Pinhole pattern scale" });
const pinholeStrength = param.scalar({ default: 0.42, range: [0, 1], label: "Pinhole strength" });
const crackDensity = param.scalar({ default: 0.16, range: [0, 1], label: "Crack patch density" });
const crackSize = param.scalar({ default: 0.105, range: [0.025, 0.24], unit: "m", label: "Crack patch size" });
const crackThreshold = param.scalar({ default: 0.69, range: [0, 1], label: "Crack coverage threshold" });
const crackStrength = param.scalar({ default: 0.43, range: [0, 1], label: "Crack strength" });
export const roughness = param.scalar({ default: 0.73, range: [0.3, 1], label: "Roughness" });
const edgeWidth = param.scalar({ default: 0.012, range: [0.005, 0.095], unit: "m", label: "Edge seam width" });
const edgeBend = param.scalar({ default: 0.38, range: [0, 1], label: "Edge normal adjustment" });
export const edgeShine = param.scalar({ default: 0.40, range: [0, 1], label: "Edge polish coverage" });
const edgeRoughness = param.scalar({ default: 0.4, range: [0.25, 1], label: "Polished edge roughness" });
export const edgeSpecular = param.scalar({ default: 0.95, range: [0, 3], label: "Edge reflection gain" });
export const edgeDiffuse = param.scalar({ default: 0.04, range: [0, 0.3], label: "Edge diffuse lift in direct light" });
export const edgeBounce = param.scalar({ default: 0.45, range: [0, 3], label: "Edge gleam from bounced light (stops)" });
export const edgeScreenWidth = param.scalar({ default: 0.65, range: [0, 3], unit: "px", label: "Edge gleam screen width" });
const edgeWidthVariation = param.scalar({ default: 0, range: [0, 0.65], label: "Edge width variation" });
export const grainSize = param.scalar({ default: 0.012, range: [0.001, 0.25], unit: "m", label: "Close grain size" });
export const grainRelief = param.scalar({ default: 0, range: [0, 0.25], label: "Close grain relief" });
export const grainPigment = param.scalar({ default: 0.045, range: [0, 0.5], label: "Close grain pigment" });
const chipSeverity = param.scalar({ default: 0.065, range: [0, 1], label: "Edge chip severity" });
export const chipDarkening = param.scalar({ default: 0.035, range: [0, 0.45], label: "Edge chip darkening" });
const chipSize = param.scalar({ default: 0.009, range: [0.004, 0.12], unit: "m", label: "Edge chip size" });
const chipCoverage = param.scalar({ default: 0.055, range: [0, 1], label: "Edge chip coverage" });
const tiles = textureTiling({
  tileSize: textureScale, patchSize, rotation: tileRotation, detailSize, randomize: randomizeTiles, contrast: tileContrast,
  voronoi: voronoiTiles, edgeBlend, edgeWarp,
});
export const originalTexture = select(tiles.randomized, select(tiles.useVoronoi,
    voronoiColor("@standard/textures/concrete-painterly-4m.png", tiles.uv, seed("base-color"),
      tiles.rotationRadians, tiles.contrastGain, tiles.patchSpan, tiles.detailFootprint, tiles.voronoiEdges, mirrorTiles),
    variedColor("@standard/textures/concrete-painterly-4m.png", tiles.uv, seed("base-color"),
      tiles.rotationRadians, tiles.contrastGain, tiles.reflectEdges, tiles.patchSpan, tiles.detailFootprint)),
  sampleColor("@standard/textures/concrete-painterly-4m.png", tiles.uv));
// Anchor the upscaled image's variations to the original approved base color.
const sourceMean = vec3(0.20978440, 0.22630698, 0.24002625);
const baseMean = vec3(0.21000983, 0.22654589, 0.24027357);
const castGain = div(tint, vec3(0.42, 0.41, 0.38));
const gray = (color: Vec3): Vec3 => vec3(dot(color, vec3(0.2126, 0.7152, 0.0722)));
const grayBlue = (color: Vec3, amount: ScalarInput): Vec3 =>
  mul(gray(color), mix(vec3(1), vec3(0.81, 1.01, 1.43), amount));
const hueKey = seed("concrete-hue");
const hueCoordinates = div(surface, hueScale);
const hueFracture = concreteHueFractal(hueCoordinates, hueEdgeDetail, hueKey);
const hueBlurMask = concreteHueBlurMask(surface, mul(hueScale, 5.5), seed("concrete-hue-blur"));
const hueBlurRadius = mul(hueBlur, hueBlurMask);
export const originalHue = select(gt(hueBlurRadius, 0),
  blurConcreteHue(hueCoordinates, hueFracture, div(hueBlurRadius, hueScale), hueEdgeDetail, hueKey),
  hueFracture);
export const broadPigment = grayBlue(mul(baseMean, castGain), hueAmount);
function srgbLevel(linear: Scalar): Scalar {
  return select(lt(linear, 0.0031308), mul(linear, 12.92), sub(mul(1.055, pow(linear, 0.4166666666666667)), 0.055));
}
function darkCoverage(value: Scalar, threshold: Scalar, feather: ScalarInput): Scalar {
  return sub(1, smoothstep(sub(threshold, feather), threshold, value));
}
// Scale the sampling coordinates and patch span together so both pitches retain the diffuse cells.
const weatherFrequency = div(textureScale, mottleScale);
const secondaryFrequency = div(weatherFrequency, 0.78);
const weatherUv = mul(tiles.uv, weatherFrequency);
const weatherPrimary = voronoiColor("@standard/textures/concrete-painterly-chips.jpg", weatherUv, seed("base-color"),
  tiles.rotationRadians, 1, mul(tiles.patchSpan, weatherFrequency), 0, tiles.voronoiEdges, mirrorTiles).x;
const weatherSecondary = voronoiColor("@standard/textures/concrete-painterly-chips.jpg", mul(tiles.uv, secondaryFrequency), seed("base-color"),
  tiles.rotationRadians, 1, mul(tiles.patchSpan, secondaryFrequency), 0, tiles.voronoiEdges, mirrorTiles).x;
// Crossfade coverage between the two pitches using a surface field independent of the crop grid.
const weatherMix = smoothstep(0.38, 0.62, valueNoise(div(surface, 0.095), seed("weathering-pitch")));
const weatherMask = select(select(tiles.randomized, tiles.useVoronoi, false),
  mix(darkCoverage(srgbLevel(weatherPrimary), weatherThreshold, 0.34),
    darkCoverage(srgbLevel(weatherSecondary), weatherThreshold, 0.34), weatherMix),
  darkCoverage(sampleData("@standard/textures/concrete-painterly-chips.jpg", weatherUv).x, weatherThreshold, 0.34));
const chips = mul(weatherMask, weathering);
const poreVisibility = sub(1, smoothstep(mul(pinholeScale, 0.19), mul(pinholeScale, 0.58), footprint));
const pinholes = select(gt(poreVisibility, 0),
  mul(mul(poreFreckles(surface, pinholeScale, pinholeDensity), pinholeStrength), poreVisibility), 0);

// Pick a different interior crop for each rotated stamp. Fade its perimeter to isolate short, broken cracks.
const crackSpacing = max(0.13, mul(crackSize, 1.3));
const crackChart = div(surface, mul(crackSpacing, 2.2));
const crackJitter = vec2(valueNoise(crackChart, seed("crack-placement-u")),
  valueNoise(crackChart, seed("crack-placement-v")));
const crackAt = add(surface, mul(sub(crackJitter, 0.5), mul(crackSpacing, 0.55)));
const crackSites = textureScatter({
  at: crackAt, spacing: crackSpacing, diameter: crackSize, density: crackDensity, feather: 0.38,
});
const crackCell = floor(div(crackAt, crackSpacing));
const crackCenter = mix(vec2(0.24), vec2(0.76), vec2(hash(crackCell, seed("crack-crop-u")),
  hash(crackCell, seed("crack-crop-v"))));
const crackUv = add(crackCenter, mul(sub(crackSites.uv, 0.5), 0.44));
const crackVisibility = sub(1, smoothstep(0.0015, 0.007, footprint));
const crackWeight = select(gt(crackVisibility, 0), mul(mul(crackSites.coverage, crackStrength), crackVisibility), 0);
const cracks = select(gt(crackWeight, 0), mul(crackWeight,
  darkCoverage(sampleData("@standard/textures/concrete-painterly-cracks.jpg", crackUv).x, crackThreshold, 0.10)), 0);
// Wear reads mainly in relief. Keep the exposed cement close to the face pigment.
const weatherDarkening = max(mul(chips, 0.25), max(mul(pinholes, 0.13), mul(cracks, 0.18)));
export const weatherDepth = add(max(chips, mul(pinholes, 0.8)), mul(cracks, 0.45));
const weatherTone = smoothstep(0.25, 0.75, valueNoise(div(surface, 0.054), seed("weathering-color")));
const edgeReach = max(0.24, mul(mul(edgeWidth, add(1, edgeWidthVariation)), 3.6));
const edgeDistance = creaseDistance("convex", 35, edgeReach);
const contactDistance = creaseDistance("contact", 0, edgeReach);
// Exclude buried joins and use a continuous field across both faces of each exposed crease.
export const exposed = smoothstep(0.001, 0.006, sub(contactDistance, edgeDistance));
const chipPlane = vec2(add(world.x, mul(world.y, 0.61)), add(world.z, mul(world.y, 0.79)));
const largeSites = mul(0.8, smoothstep(0.66, 0.82,
  valueNoise(mul(chipPlane, 4.6), seed("concrete-edge-chip-size-sites"))));
const smallChips = fracture(div(chipPlane, mul(chipSize, 0.696)), 0.42, seed("concrete-edge-chip-sites"));
const largeChips = fracture(div(chipPlane, mul(chipSize, 1.45)), 0.42, seed("concrete-edge-large-chip-sites"));
const chipField = mix(smallChips, largeChips, largeSites);
const chipResolution = sub(1, smoothstep(mul(chipSize, 0.6), mul(chipSize, 1.6), footprint));
const grit = mix(valueNoise(mul(chipPlane, 95), seed("concrete-edge-chip-grit")),
  0.5, mix(0.54, 1, smoothstep(0.001, 0.004, footprint)));
const maxChipShoulder = 0.036;
const chipWidth = min(maxChipShoulder, mul(mul(chipSize, mix(0.52, 1.12, largeSites)), mix(0.65, 1.25, chipField)));
const chipCore = chippedShoulder({
  distance: 0, amount: chipCoverage, field: smoothstep(0.42, 0.74, chipField), grit,
  depth: mix(0.0032, 0.005, largeSites),
});
// Include diagonal texel footprints so thin shoulders survive across an angled chart edge.
const shoulderWidth = mul(chipWidth, mix(0.6, 2.5, chipCore.coverage));
const chipBand = filteredEdgeBand(edgeDistance, shoulderWidth, mul(footprint, 1.4142135623730951));
// The widest shoulder reaches 2.5 times its clamped width. Outside that band even
// the nearest corner of the texel cannot see a chip. Keep the seed-dependent
// fracture work local to the exposed edge, including at coarse footprints.
const chipSupport = add(mul(maxChipShoulder, 2.5), mul(footprint, 0.7071067811865476));
export const edgeRelief = select(gt(chipCoverage, 0), select(gt(exposed, 0),
  select(lt(edgeDistance, chipSupport), select(gt(chipResolution, 0),
    mul(mul(chipCore.height, chipSeverity), mul(mul(chipBand, exposed), chipResolution)), 0), 0), 0), 0);
export const chipped = smoothstep(0, mix(0.00014, 0.00030, smoothstep(0.001, 0.006, footprint)), sub(0, edgeRelief));
const widthNoise = smoothstep(0.18, 0.82, mix(
  valueNoise(mul(world, 3.3), seed("concrete-edge-sheen-width-runs")),
  valueNoise(mul(world, 12), seed("concrete-edge-sheen-width-breakup")), 0.29));
// Crease queries measure distance in world meters, independent of the UV chart.
export const widthMultiplier = select(gt(edgeWidthVariation, 0),
  add(1, mul(edgeWidthVariation, sub(mul(widthNoise, 2), 1))), 1);
const finishWidth = mul(edgeWidth, widthMultiplier);
const polishBand = metricEdgeMask({ width: finishWidth, minAngle: 35 });
const edgeBand = mul(polishBand.coverage, exposed);
// The baked bevel needs enough texels across its width. The live gleam uses
// the continuous crease distance at coarse resolutions, independently of the relief.
const resolved = sub(1, smoothstep(mul(finishWidth, 0.65), mul(finishWidth, 1.7), footprint));
const polishedEdge = mul(edgeBand, resolved);
export const screenDistance = polishBand.profileDistance;
export const glintMask = mul(edgeBand, edgeShine);
export const sheen = mul(polishedEdge, edgeShine);
const bisector = creaseNormal("convex", 35, edgeReach);
const ridgeWidth = clamp(mul(finishWidth, 0.46), 0.004, 0.010);
const ridge = sub(1, smoothstep(mul(ridgeWidth, 0.20), ridgeWidth, edgeDistance));
const bend = mix(edgeBend, 1, mul(ridge, smoothstep(0, 0.65, edgeBend)));
export const rounded = adjustNormal(normal, bisector, mul(pow(polishedEdge, 0.65), bend));
const stainReach = mul(1.25, max(nearStainWidth, max(middleStainWidth, farStainWidth)));
export const stainDistance = creaseDistance("any", 35, stainReach);
const faceRoughness = add(roughness, mul(weatherDarkening, 0.1));
export const polishedRoughness = mix(faceRoughness, min(faceRoughness, edgeRoughness), sheen);
export const castTint = (faceTexture: Vec3): Vec3 =>
  mul(add(baseMean, mul(sub(faceTexture, sourceMean), sub(1, baseContrastReduction))), castGain);
export const facePigment = (castColor: Vec3, faceHue: Scalar): Vec3 =>
  grayBlue(castColor, mul(faceHue, hueAmount));
export const weatheredFace = (castColor: Vec3, castPigment: Vec3): Vec3 =>
  add(mul(castPigment, sub(1, weatherDarkening)),
    mul(sub(grayBlue(castColor, mul(weatherTone, weatherColorVariation)), castPigment), weatherDarkening));
