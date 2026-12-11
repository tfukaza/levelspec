// `builtin:wall-posters`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.96,
  "metalness": 0,
  "texture": "@standard/images/posters-atlas.jpg",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:wall-posters/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 0.96,
        "metalness": 0,
        "texture": "@standard/images/posters-atlas-lod256.png"
      }
    }
  ]
});
