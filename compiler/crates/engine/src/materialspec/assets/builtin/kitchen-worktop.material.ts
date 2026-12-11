// `builtin:kitchen-worktop`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 2,
  "roughness": 0.57,
  "metalness": 1,
  "normalScale": 0.8,
  "texture": "@standard/images/kitchen-metal.png",
  "normalTexture": "@standard/images/kitchen-metal-normal.png",
  "metallicRoughnessTexture": "@standard/images/kitchen-metal-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:kitchen-worktop/lod1",
        "color": "#ffffff",
        "repeat": 2,
        "roughness": 0.57,
        "metalness": 1,
        "texture": "@standard/images/kitchen-metal-lod128.png",
        "metallicRoughnessTexture": "@standard/images/kitchen-metal-properties-lod128.png"
      }
    }
  ]
});
