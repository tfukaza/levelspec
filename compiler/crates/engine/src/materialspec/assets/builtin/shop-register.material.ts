// `builtin:shop-register`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/shop-register.png",
  "normalTexture": "@standard/images/shop-register-normal.png",
  "metallicRoughnessTexture": "@standard/images/shop-register-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:shop-register/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/shop-register-lod128.png",
        "metallicRoughnessTexture": "@standard/images/shop-register-properties-lod128.png"
      }
    }
  ]
});
