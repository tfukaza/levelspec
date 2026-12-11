// `builtin:market-apple`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.48,
  "metalness": 0,
  "texture": "@standard/images/market-apple.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:market-apple/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 0.48,
        "metalness": 0,
        "texture": "@standard/images/market-apple-lod128.png"
      }
    }
  ]
});
