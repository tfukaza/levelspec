// `builtin:brushed-metal`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 2,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/brushed-metal.png",
  "normalTexture": "@standard/images/brushed-metal-normal.png",
  "metallicRoughnessTexture": "@standard/images/brushed-metal-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:brushed-metal/lod1",
        "color": "#ffffff",
        "repeat": 2,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/brushed-metal-lod128.png",
        "metallicRoughnessTexture": "@standard/images/brushed-metal-properties-lod128.png"
      }
    }
  ]
});
