import {
  add, clamp, defineMaterial, edgeGlint, mul, normal, pigmentLod, sub, surfaceDetail,
} from "@superspec/material/v1";
import {
  broadPigment, castTint, chipDarkening, chipped, edgeBounce, edgeDiffuse, edgeRelief,
  edgeScreenWidth, edgeShine, edgeSpecular, exposed, facePigment, farPigmentContrast,
  farPigmentSize, farStainWidth, grainPigment, grainRelief, grainSize, middlePigmentContrast,
  middlePigmentSize, middleStainWidth, nearStainWidth, originalHue, originalTexture,
  pigmentTransition, polishedRoughness, relief, rounded, screenDistance,
  glintMask, stainDistance, stainStrength, weatherDepth, weatheredFace,
} from "@standard/modules/painterly-concrete-fields.material";

export const meta = {"label":"Painterly cast concrete","version":1,"starter":true,"tags":["concrete"]};
const texture = originalTexture;
const hueNoise = originalHue;
const faceTexture = texture;
const faceHue = hueNoise;
const castColor = castTint(faceTexture);
const castPigment = facePigment(castColor, faceHue);
const faceColor = weatheredFace(castColor, castPigment);
export default defineMaterial({
  lods: [{ screenCoverage: 0.24, resolution: 512 }, { screenCoverage: 0.06, resolution: 128 }],
  name: "Painterly cast concrete",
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
