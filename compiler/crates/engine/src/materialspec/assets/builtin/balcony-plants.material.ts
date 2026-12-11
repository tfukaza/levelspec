// `builtin:balcony-plants`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/balcony-plants.png",
  "normalTexture": "@standard/images/balcony-plants-normal.png",
  "metallicRoughnessTexture": "@standard/images/balcony-plants-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:balcony-plants/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/balcony-plants-lod256.png",
        "metallicRoughnessTexture": "@standard/images/balcony-plants-properties-lod256.png"
      }
    }
  ]
});
