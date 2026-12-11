import {
  add, clamp, defineMaterial, div, gt, lt, mix, mul, param, pow, sampleColor, sampleData, seed, select, smoothstep,
  sub, surface, textureTiling, valueNoise, vec3, voronoiColor, type Scalar,
} from "@superspec/material/v1";
import { blurConcreteHue, concreteHueBlurMask, concreteHueFractal, concreteHueOffset } from "@standard/modules/concrete-hue.material";

export const meta = {"label":"Photographic cast concrete","version":1,"starter":true,"tags":["concrete"]};
const tint = param.vec3({ default: vec3(0.42, 0.41, 0.38), range: [0, 1], label: "Cast color" });
const textureScale = param.scalar({ default: 4, range: [0.1, 10], unit: "m", label: "Base texture scale" });
const baseContrastReduction = param.scalar({ default: 0.60, range: [0, 1], label: "Base contrast reduction" });
const hueAmount = param.scalar({ default: 0.11, range: [0, 0.35], label: "Hue variation strength" });
const hueScale = param.scalar({ default: 1, range: [0.1, 5], unit: "m", label: "Hue pattern scale" });
const hueBlur = param.scalar({ default: 0.10, range: [0, 0.5], unit: "m", label: "Maximum hue blur radius" });
const hueEdgeDetail = param.scalar({ default: 0.70, range: [0, 1], label: "Hue edge detail" });
const randomizeTiles = param.bool({ default: true, label: "Randomized tiling" });
const edgeBlend = param.scalar({ default: 0.10, range: [0.005, 0.18], label: "Tile edge blend" });
const edgeWarp = param.scalar({ default: 0.16, range: [0, 0.2], label: "Tile edge irregularity" });
const tileRotation = param.scalar({ default: 30, range: [0, 360], unit: "deg", label: "Tile rotation range" });
const mirrorTiles = param.bool({ default: true, label: "Random crop mirroring" });
const tileContrast = param.scalar({ default: 0, range: [0, 1], label: "Tile blend contrast" });
const patchSize = param.scalar({ default: 0.85, range: [0.08, 10], unit: "m", label: "Tile patch spacing" });
const weathering = param.scalar({ default: 0.23, range: [0, 1], label: "Weathering speck strength" });
const weatherThreshold = param.scalar({ default: 0.75, range: [0, 1], label: "Weathering coverage threshold" });
// Keep the parameter key used by existing floor bindings.
const mottleScale = param.scalar({ default: 0.25, range: [0.05, 2], unit: "m", label: "Weathering texture repeat" });
const pores = param.scalar({ default: 0.0003, range: [0, 0.001], unit: "m", label: "Weathering depth" });
const roughness = param.scalar({ default: 0.72, range: [0.3, 1], label: "Roughness" });
const tiles = textureTiling({
  tileSize: textureScale, patchSize, rotation: tileRotation, randomize: randomizeTiles, contrast: tileContrast,
  edgeBlend, edgeWarp,
});
const texture = select(tiles.randomized,
  voronoiColor("@standard/textures/concrete-photographic-4m.png", tiles.uv, seed("base-color"),
    tiles.rotationRadians, tiles.contrastGain, tiles.patchSpan, 0, tiles.voronoiEdges, mirrorTiles),
  sampleColor("@standard/textures/concrete-photographic-4m.png", tiles.uv));
// Reduce contrast around the source image's mean linear RGB.
const baseTexture = mix(texture, vec3(0.30128795, 0.29524099, 0.29013740), baseContrastReduction);
const castColor = mul(baseTexture, div(tint, vec3(0.42, 0.41, 0.38)));
const hueKey = seed("concrete-hue");
const hueCoordinates = div(surface, hueScale);
const hueFracture = concreteHueFractal(hueCoordinates, hueEdgeDetail, hueKey);
const hueBlurMask = concreteHueBlurMask(surface, mul(hueScale, 5.5), seed("concrete-hue-blur"));
const hueBlurRadius = mul(hueBlur, hueBlurMask);
const hueNoise = select(gt(hueBlurRadius, 0),
  blurConcreteHue(hueCoordinates, hueFracture, div(hueBlurRadius, hueScale), hueEdgeDetail, hueKey),
  hueFracture);
const hueDelta = concreteHueOffset(castColor, hueNoise, hueAmount);
function srgbLevel(linear: Scalar): Scalar {
  return select(lt(linear, 0.0031308), mul(linear, 12.92), sub(mul(1.055, pow(linear, 0.4166666666666667)), 0.055));
}
function speckCoverage(value: Scalar, threshold: Scalar): Scalar {
  return sub(1, smoothstep(sub(threshold, 0.10), threshold, value));
}
// Scale the sampling coordinates and patch span together so both pitches retain the diffuse cells.
const weatherFrequency = div(textureScale, mottleScale);
const secondaryFrequency = div(weatherFrequency, 0.78);
const weatherUv = mul(tiles.uv, weatherFrequency);
const weatherPrimary = voronoiColor("@standard/textures/weathering-flecks.jpg", weatherUv, seed("base-color"),
  tiles.rotationRadians, 1, mul(tiles.patchSpan, weatherFrequency), 0, tiles.voronoiEdges, mirrorTiles).x;
const weatherSecondary = voronoiColor("@standard/textures/weathering-flecks.jpg", mul(tiles.uv, secondaryFrequency), seed("base-color"),
  tiles.rotationRadians, 1, mul(tiles.patchSpan, secondaryFrequency), 0, tiles.voronoiEdges, mirrorTiles).x;
// Crossfade coverage between the two pitches using a surface field independent of the crop grid.
const weatherMix = smoothstep(0.38, 0.62, valueNoise(div(surface, 0.095), seed("weathering-pitch")));
const weatherMask = select(tiles.randomized,
  mix(speckCoverage(srgbLevel(weatherPrimary), weatherThreshold), speckCoverage(srgbLevel(weatherSecondary), weatherThreshold), weatherMix),
  speckCoverage(sampleData("@standard/textures/weathering-flecks.jpg", weatherUv).x, weatherThreshold));
const specks = mul(weatherMask, weathering);
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Photographic cast concrete",
  base: {
    baseColor: clamp(mul(add(castColor, hueDelta), sub(1, specks)), 0, 1),
    height: mul(specks, mul(pores, -1)),
    roughness: clamp(add(roughness, mul(specks, 0.14)), 0, 1),
    metalness: 0,
  },
});
