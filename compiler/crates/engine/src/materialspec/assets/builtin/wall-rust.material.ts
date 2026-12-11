// `builtin:wall-rust`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#bcb0a0",
  "repeat": 2,
  "roughness": 0.88,
  "metalness": 0.25,
  "texture": "@standard/images/wall-metal-weathered.png",
  "normalTexture": "@standard/images/wall-metal-normal.png",
  "normalScale": 0.65,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:wall-rust/lod1",
        "color": "#bcb0a0",
        "repeat": 2,
        "roughness": 0.88,
        "metalness": 0.25,
        "texture": "@standard/images/wall-metal-weathered-lod128.png"
      }
    }
  ]
});
