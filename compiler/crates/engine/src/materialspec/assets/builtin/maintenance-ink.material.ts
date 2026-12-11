import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "metalness": 0,
  "roughness": 0.97,
  "texture": "@standard/images/maintenance-markings.png",
  "emissiveTexture": "@standard/images/maintenance-markings.png",
  "emissive": "#000000",
  "emissiveFactor": [
    0.2,
    0.205,
    0.22
  ],
  "alphaCutoff": 0.39,
  "doubleSided": false,
  "castsShadow": false,
  "outline": false
});
