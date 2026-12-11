// `builtin:batten-opal-glass`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "emissive": "#fff6e8",
  "emissiveStrength": 0.8,
  "roughness": 1,
  "metalness": 0,
  "repeat": 1,
  "texture": "@standard/images/batten-opal.png",
  "emissiveTexture": "@standard/images/batten-opal-emission.png",
  "normalTexture": "@standard/images/batten-opal-normal.png",
  "normalScale": 0.62,
  "metallicRoughnessTexture": "@standard/images/batten-opal-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:batten-opal-glass/lod1",
        "color": "#ffffff",
        "emissive": "#fff6e8",
        "emissiveStrength": 0.8,
        "roughness": 1,
        "metalness": 0,
        "repeat": 1,
        "texture": "@standard/images/batten-opal-lod128.png",
        "emissiveTexture": "@standard/images/batten-opal-emission-lod128.png",
        "metallicRoughnessTexture": "@standard/images/batten-opal-properties-lod128.png"
      }
    }
  ]
});
