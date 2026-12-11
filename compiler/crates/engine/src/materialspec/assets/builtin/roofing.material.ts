// `builtin:roofing`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 0.65,
  "roughness": 0.88,
  "metalness": 0,
  "texture": "@standard/images/roofing.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:roofing/lod1",
        "color": "#ffffff",
        "repeat": 0.65,
        "roughness": 0.88,
        "metalness": 0,
        "texture": "@standard/images/roofing-lod128.png"
      }
    }
  ]
});
