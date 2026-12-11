import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "roughness": 1,
  "metalness": 0,
  "texture": "@standard/images/creeping-fig-leaf.png",
  "metallicRoughnessTexture": "@standard/images/creeping-fig-leaf-properties.png",
  "emissiveTexture": "@standard/images/creeping-fig-leaf.png",
  "emissive": "#000000",
  "emissiveFactor": [0.13, 0.14, 0.12],
  "doubleSided": true,
  "outline": false,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:creeping-fig/lod1",
        "color": "#ffffff",
        "roughness": 1,
        "metalness": 0,
        "texture": "@standard/images/creeping-fig-leaf-lod256.png",
        "metallicRoughnessTexture": "@standard/images/creeping-fig-leaf-properties-lod256.png",
        "emissiveTexture": "@standard/images/creeping-fig-leaf-lod256.png",
        "emissive": "#000000",
        "emissiveFactor": [
          0.13,
          0.14,
          0.12
        ],
        "doubleSided": true,
        "outline": false
      }
    }
  ]
});
