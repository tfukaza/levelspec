// `builtin:wall-cable`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#292721",
  "repeat": 4,
  "roughness": 0.87,
  "metalness": 0,
  "texture": "@standard/images/wall-metal-weathered.png",
  "normalTexture": "@standard/images/wall-metal-normal.png",
  "normalScale": 0.18,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:wall-cable/lod1",
        "color": "#292721",
        "repeat": 4,
        "roughness": 0.87,
        "metalness": 0,
        "texture": "@standard/images/wall-metal-weathered-lod128.png"
      }
    }
  ]
});
