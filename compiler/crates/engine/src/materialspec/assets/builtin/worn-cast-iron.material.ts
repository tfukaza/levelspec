import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "doubleSided": false,
  "color": "#ffffff",
  "metalness": 1,
  "roughness": 0.85,
  "texture": "@standard/images/drain-base.png",
  "normalTexture": "@standard/images/drain-normal.png",
  "normalScale": 0.75,
  "metallicRoughnessTexture": "@standard/images/drain-properties.png",
  "emissiveTexture": "@standard/images/drain-base.png",
  "emissive": "#000000",
  "emissiveFactor": [0.265, 0.26, 0.248],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:worn-cast-iron/lod1",
        "doubleSided": false,
        "color": "#ffffff",
        "metalness": 1,
        "roughness": 0.85,
        "texture": "@standard/images/drain-base-lod128.png",
        "metallicRoughnessTexture": "@standard/images/drain-properties-lod128.png",
        "emissiveTexture": "@standard/images/drain-base-lod128.png",
        "emissive": "#000000",
        "emissiveFactor": [
          0.265,
          0.26,
          0.248
        ]
      }
    }
  ]
});
