// `builtin:tile-bed`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#aaa69a",
  "repeat": 0.125,
  "roughness": 0.96,
  "metalness": 0,
  "texture": "@standard/images/concrete-shared.png",
  "normalTexture": "@standard/images/concrete-shared-normal.png",
  "normalScale": 0.4,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:tile-bed/lod1",
        "color": "#aaa69a",
        "repeat": 0.125,
        "roughness": 0.96,
        "metalness": 0,
        "texture": "@standard/images/concrete-shared-lod128.png"
      }
    }
  ]
});
