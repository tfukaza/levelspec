// `builtin:vent-metal`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 0.5,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/vent-metal.png",
  "normalTexture": "@standard/images/vent-metal-normal.png",
  "metallicRoughnessTexture": "@standard/images/vent-metal-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:vent-metal/lod1",
        "color": "#ffffff",
        "repeat": 0.5,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/vent-metal-lod128.png",
        "metallicRoughnessTexture": "@standard/images/vent-metal-properties-lod128.png"
      }
    }
  ]
});
