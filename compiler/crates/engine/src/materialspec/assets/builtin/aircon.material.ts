// `builtin:aircon`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.6,
  "metalness": 0.15,
  "texture": "@standard/images/aircon.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:aircon/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 0.6,
        "metalness": 0.15,
        "texture": "@standard/images/aircon-lod128.png"
      }
    }
  ]
});
