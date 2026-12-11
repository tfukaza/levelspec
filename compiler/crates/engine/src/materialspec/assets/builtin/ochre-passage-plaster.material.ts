import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "roughness": 1,
  "metalness": 0,
  "texture": "@standard/images/ochre-base.png",
  "normalTexture": "@standard/images/ochre-normal.png",
  "metallicRoughnessTexture": "@standard/images/ochre-properties.png",
  "doubleSided": false,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:ochre-passage-plaster/lod1",
        "color": "#ffffff",
        "roughness": 1,
        "metalness": 0,
        "texture": "@standard/images/ochre-base-lod128.png",
        "metallicRoughnessTexture": "@standard/images/ochre-properties-lod128.png",
        "doubleSided": false
      }
    }
  ]
});
