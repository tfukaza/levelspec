// `builtin:market-trays`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/market-trays.png",
  "normalTexture": "@standard/images/market-trays-normal.png",
  "metallicRoughnessTexture": "@standard/images/market-trays-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:market-trays/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/market-trays-lod128.png",
        "metallicRoughnessTexture": "@standard/images/market-trays-properties-lod128.png"
      }
    }
  ]
});
