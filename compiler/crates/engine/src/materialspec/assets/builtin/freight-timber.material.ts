import { defineImageMaterial } from "@superspec/material/v1";

export const meta = {"label":"Sawn freight timber","version":1,"tags":["wood","pallet","plaza"]};

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.78,
  "metalness": 0,
  "texture": "@standard/images/freight-timber.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:freight-timber/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 0.78,
        "metalness": 0,
        "texture": "@standard/images/freight-timber-lod128.png"
      }
    }
  ]
});
