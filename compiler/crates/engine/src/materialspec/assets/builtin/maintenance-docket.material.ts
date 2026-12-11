import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "metalness": 0,
  "roughness": 0.89,
  "texture": "@standard/images/maintenance-markings.png",
  "emissiveTexture": "@standard/images/maintenance-markings.png",
  "emissive": "#000000",
  "emissiveFactor": [
    0.17,
    0.18,
    0.19
  ],
  "alphaCutoff": 0.45,
  "doubleSided": true,
  "castsShadow": false,
  "outline": false
});
