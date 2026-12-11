import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "metalness": 0,
  "roughness": 0.95,
  "texture": "@standard/images/passage-left.png",
  "emissiveTexture": "@standard/images/passage-left.png",
  "emissive": "#000000",
  "emissiveFactor": [0.12, 0.12, 0.11],
  "alphaCutoff": 0.34,
  "doubleSided": false,
  "castsShadow": false,
  "outline": false
});
