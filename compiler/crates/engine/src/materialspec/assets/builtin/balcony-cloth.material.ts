// `builtin:balcony-cloth`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/balcony-cloth.png",
  "normalTexture": "@standard/images/balcony-cloth-normal.png",
  "metallicRoughnessTexture": "@standard/images/balcony-cloth-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:balcony-cloth/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/balcony-cloth-lod128.png",
        "metallicRoughnessTexture": "@standard/images/balcony-cloth-properties-lod128.png"
      }
    }
  ]
});
