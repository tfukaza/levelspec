// `builtin:tarp`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 2,
  "roughness": 1,
  "metalness": 0,
  "texture": "@standard/images/tarp.png",
  "normalTexture": "@standard/images/tarp-normal.png",
  "normalScale": 0.7,
  "metallicRoughnessTexture": "@standard/images/tarp-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:tarp/lod1",
        "color": "#ffffff",
        "repeat": 2,
        "roughness": 1,
        "metalness": 0,
        "texture": "@standard/images/tarp-lod128.png",
        "metallicRoughnessTexture": "@standard/images/tarp-properties-lod128.png"
      }
    }
  ]
});
