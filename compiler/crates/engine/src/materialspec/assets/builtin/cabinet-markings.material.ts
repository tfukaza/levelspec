// `builtin:cabinet-markings`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.82,
  "metalness": 0,
  "texture": "@standard/images/cabinet-markings.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:cabinet-markings/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 0.82,
        "metalness": 0,
        "texture": "@standard/images/cabinet-markings-lod128.png"
      }
    }
  ]
});
