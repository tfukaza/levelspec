// `builtin:ceramic`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 2.5,
  "roughness": 0.68,
  "metalness": 0,
  "texture": "@standard/images/wall-ceramic-weathered.png",
  "normalTexture": "@standard/images/wall-ceramic-normal.png",
  "normalScale": 0.55,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:ceramic/lod1",
        "color": "#ffffff",
        "repeat": 2.5,
        "roughness": 0.68,
        "metalness": 0,
        "texture": "@standard/images/wall-ceramic-weathered-lod128.png"
      }
    }
  ]
});
