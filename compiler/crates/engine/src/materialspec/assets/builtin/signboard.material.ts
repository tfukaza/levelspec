// `builtin:signboard`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 0.8,
  "roughness": 0.7,
  "metalness": 0,
  "texture": "@standard/images/signboard.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:signboard/lod1",
        "color": "#ffffff",
        "repeat": 0.8,
        "roughness": 0.7,
        "metalness": 0,
        "texture": "@standard/images/signboard-lod128.png"
      }
    }
  ]
});
