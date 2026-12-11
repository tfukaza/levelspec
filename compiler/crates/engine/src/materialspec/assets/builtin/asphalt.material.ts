// `builtin:asphalt`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 0.6666666666666666,
  "roughness": 0.94,
  "metalness": 0,
  "texture": "@standard/images/ground-asphalt.png",
  "normalTexture": "@standard/images/ground-asphalt-normal.png",
  "normalScale": 1.15,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:asphalt/lod1",
        "color": "#ffffff",
        "repeat": 0.6666666666666666,
        "roughness": 0.94,
        "metalness": 0,
        "texture": "@standard/images/ground-asphalt-lod128.png"
      }
    }
  ]
});
