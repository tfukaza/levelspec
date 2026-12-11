import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "roughness": 1,
  "metalness": 0,
  "emissive": "#000000",
  "texture": "@standard/images/foliage-undergrowth.pigment.png",
  "normalTexture": "@standard/images/foliage-undergrowth.normal.png",
  "normalScale": 0.56,
  "opacity": 1,
  "alphaMode": "BLEND",
  "doubleSided": false,
  "baseColorFactor": [1, 1, 1],
  "emissiveFactor": [0, 0, 0],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:foliage-undergrowth/lod1",
        "color": "#ffffff",
        "roughness": 1,
        "metalness": 0,
        "emissive": "#000000",
        "texture": "@standard/images/foliage-undergrowth.pigment-lod128.png",
        "opacity": 1,
        "alphaMode": "BLEND",
        "doubleSided": false,
        "baseColorFactor": [
          1,
          1,
          1
        ],
        "emissiveFactor": [
          0,
          0,
          0
        ]
      }
    }
  ]
});
