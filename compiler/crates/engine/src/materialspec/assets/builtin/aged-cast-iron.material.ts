import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "doubleSided": false,
  "color": "#ffffff",
  "metalness": 1,
  "roughness": 1,
  "texture": "@standard/images/drain-base.png",
  "normalTexture": "@standard/images/drain-normal.png",
  "normalScale": 0.75,
  "metallicRoughnessTexture": "@standard/images/drain-properties.png",
  "emissiveTexture": "@standard/images/drain-base.png",
  "emissive": "#000000",
  "emissiveFactor": [0.145, 0.14, 0.13],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:aged-cast-iron/lod1",
        "doubleSided": false,
        "color": "#ffffff",
        "metalness": 1,
        "roughness": 1,
        "texture": "@standard/images/drain-base-lod128.png",
        "metallicRoughnessTexture": "@standard/images/drain-properties-lod128.png",
        "emissiveTexture": "@standard/images/drain-base-lod128.png",
        "emissive": "#000000",
        "emissiveFactor": [
          0.145,
          0.14,
          0.13
        ]
      }
    }
  ]
});
