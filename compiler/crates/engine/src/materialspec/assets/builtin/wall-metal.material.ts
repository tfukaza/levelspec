// `builtin:wall-metal`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 2,
  "roughness": 0.68,
  "metalness": 0.55,
  "texture": "@standard/images/wall-metal-weathered.png",
  "normalTexture": "@standard/images/wall-metal-normal.png",
  "normalScale": 0.45,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:wall-metal/lod1",
        "color": "#ffffff",
        "repeat": 2,
        "roughness": 0.68,
        "metalness": 0.55,
        "texture": "@standard/images/wall-metal-weathered-lod128.png"
      }
    }
  ]
});
