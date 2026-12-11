// `builtin:shop-timber`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/shop-timber.png",
  "normalTexture": "@standard/images/shop-timber-normal.png",
  "metallicRoughnessTexture": "@standard/images/shop-timber-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:shop-timber/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/shop-timber-lod128.png",
        "metallicRoughnessTexture": "@standard/images/shop-timber-properties-lod128.png"
      }
    }
  ]
});
