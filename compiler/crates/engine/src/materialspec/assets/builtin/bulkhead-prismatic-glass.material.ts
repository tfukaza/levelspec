// `builtin:bulkhead-prismatic-glass`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#f6e6c9",
  "emissive": "#ffdaa5",
  "emissiveStrength": 0.64,
  "roughness": 1,
  "metalness": 0,
  "texture": "@standard/images/bulkhead-glass.png",
  "emissiveTexture": "@standard/images/bulkhead-glass.png",
  "normalTexture": "@standard/images/bulkhead-glass-normal.png",
  "normalScale": 0.72,
  "metallicRoughnessTexture": "@standard/images/bulkhead-glass-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:bulkhead-prismatic-glass/lod1",
        "color": "#f6e6c9",
        "emissive": "#ffdaa5",
        "emissiveStrength": 0.64,
        "roughness": 1,
        "metalness": 0,
        "texture": "@standard/images/bulkhead-glass-lod128.png",
        "emissiveTexture": "@standard/images/bulkhead-glass-lod128.png",
        "metallicRoughnessTexture": "@standard/images/bulkhead-glass-properties-lod128.png"
      }
    }
  ]
});
