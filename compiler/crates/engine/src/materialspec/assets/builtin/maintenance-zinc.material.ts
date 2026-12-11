import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "metalness": 0.48,
  "roughness": 0.53,
  "texture": "@standard/images/maintenance-zinc.png",
  "doubleSided": false,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:maintenance-zinc/lod1",
        "color": "#ffffff",
        "metalness": 0.48,
        "roughness": 0.53,
        "texture": "@standard/images/maintenance-zinc-lod128.png",
        "doubleSided": false
      }
    }
  ]
});
