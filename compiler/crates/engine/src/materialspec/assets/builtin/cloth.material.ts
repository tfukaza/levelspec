// `builtin:cloth`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.95,
  "metalness": 0,
  "texture": "@standard/images/cloth.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:cloth/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 0.95,
        "metalness": 0,
        "texture": "@standard/images/cloth-lod128.png"
      }
    }
  ]
});
