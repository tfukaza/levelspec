import {
  abs, add, and, clamp, defineMaterial, div, edgeGlint, eq, footprint, gt, lt, max, mix, mul,
  normal, param, pigmentLod, sampleData, seed, select, smoothstep, sub, surface,
  surfaceDetail,
} from "@superspec/material/v1";
import {
  broadPigment, castTint, chipDarkening, chipped, edgeBounce, edgeDiffuse,
  edgeRelief, edgeScreenWidth, edgeShine, edgeSpecular, exposed,
  facePigment, farPigmentContrast, farPigmentSize, farStainWidth, grainPigment, grainRelief,
  grainSize, hueBlur, hueEdgeDetail, hueScale, middlePigmentContrast, middlePigmentSize,
  middleStainWidth, nearStainWidth, originalHue, originalTexture,
  pigmentTransition, polishedRoughness, relief, rounded, screenDistance,
  stainDistance, stainStrength,
  glintMask, weatherDepth, weatheredFace,
} from "@standard/modules/painterly-concrete-fields.material";

import { precomputedAvailable } from "@standard/modules/gallery-pigment-availability.material";

export const meta = {"label":"Gallery cast concrete","version":1,"tags":["concrete"],"precomputed":{"replaces":{"entry":"@standard/concrete/painterly.material.ts","sha256":"4450bc99ea5f8625b6c6c8ae186e4b4df2c322592167ff5858826147d11400a8"},"parameter":"sharedPigment","availability":"@standard/modules/gallery-pigment-availability.material.ts","inputs":{"@standard/modules/painterly-concrete-fields.material.ts":"81760f2a48499e9bc6ed9096bade5ab515192ce3a6413cacb1631d34a2775f9a","@standard/modules/concrete-hue.material.ts":"41af1a9ff6dfeb856f02ee2124de3c36eb83eb16cc0ef98a5291955913032272","@standard/modules/noise.material.ts":"f7652f3cde0925b508b3efab35aa80a49456d11c24f228f7e9c6ddc3ad875b38","@standard/textures/concrete-hue-blur-noise.png":"5c27970c74102c131240baa9c906e15bb73803776e1a33005c4ceda2991e9d3c","@standard/textures/concrete-painterly-pigment.png":"9b51612d535eb50a938348692352110dcd65cb38b48586be96a6bc898302bda2"}}};
const sharedPigment = param.bool({ default: false, label: "Use shared concrete pigment" });
// This named hash is bijective in the input seed. Its stock value and both
// neighboring integers are exactly representable by a shader scalar.
const stockSeed = eq(seed("source-cached"), 10547141);
const usePage = and(precomputedAvailable, sharedPigment);
// Fade back into the original nonperiodic field before the page boundary.
const sharedHue = and(and(and(usePage, stockSeed), lt(footprint, 0.03125)),
  and(eq(hueScale, 1), and(eq(hueBlur, 0.1), eq(hueEdgeDetail, 0.7))));
const pigmentRadius = max(abs(surface.x), abs(surface.y));
const pageWeight = sub(1, smoothstep(13.75, 13.95, pigmentRadius));
const pageHue = sampleData("@standard/textures/concrete-painterly-pigment.png", add(div(surface, 28), 0.5)).x;
const faceHue = select(and(sharedHue, gt(pageWeight, 0)),
  select(lt(pageWeight, 1), mix(originalHue, pageHue, pageWeight), pageHue), originalHue);
const castColor = castTint(originalTexture);
const castPigment = facePigment(castColor, faceHue);
const faceColor = weatheredFace(castColor, castPigment);
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Gallery cast concrete",
  base: {
    baseColor: clamp(mul(faceColor, sub(1, mul(chipped, chipDarkening))), 0, 1),
    height: add(mul(weatherDepth, mul(relief, -1)), edgeRelief),
    roughness: clamp(add(polishedRoughness, mul(chipped, 0.12)), 0, 1),
    normalOffset: sub(rounded, normal),
    metalness: 0,
  },
  live: [
    edgeGlint({ specular: edgeSpecular, pull: 0.12, diffuse: 0, directDiffuse: edgeDiffuse, bounce: edgeBounce, mask: glintMask,
      distance: screenDistance, coverage: mul(edgeShine, exposed), screenWidth: edgeScreenWidth }),
    surfaceDetail({ cellSize: grainSize, relief: grainRelief, pigment: grainPigment }),
    pigmentLod({ red: broadPigment.x, green: broadPigment.y, blue: broadPigment.z,
      transition: pigmentTransition, middleSize: middlePigmentSize, farSize: farPigmentSize,
      middleContrast: middlePigmentContrast, farContrast: farPigmentContrast, edgeDistance: stainDistance,
      nearWidth: nearStainWidth, middleWidth: middleStainWidth, farWidth: farStainWidth, edgeStrength: stainStrength }),
  ],
});
