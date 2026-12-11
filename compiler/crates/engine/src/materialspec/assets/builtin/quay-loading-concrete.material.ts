import { defineImageMaterial } from "@superspec/material/v1";

export const meta = {"label":"Freight apron exposed aggregate","version":1,"tags":["port","concrete","hardstand"]};

export default defineImageMaterial({
  "color": "#d1c6b5",
  "repeat": 0.125,
  "roughness": 0.93,
  "metalness": 0,
  "texture": "@standard/images/concrete-shared.png",
  "normalTexture": "@standard/images/concrete-shared-normal.png",
  "normalScale": 0.65,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:quay-loading-concrete/lod1",
        "color": "#d1c6b5",
        "repeat": 0.125,
        "roughness": 0.93,
        "metalness": 0,
        "texture": "@standard/images/concrete-shared-lod128.png"
      }
    }
  ]
});
