// `builtin:restaurant-surfaces`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/restaurant-surfaces.png",
  "metallicRoughnessTexture": "@standard/images/restaurant-surfaces-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:restaurant-surfaces/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/restaurant-surfaces-lod256.png",
        "metallicRoughnessTexture": "@standard/images/restaurant-surfaces-properties-lod256.png"
      }
    }
  ]
});
