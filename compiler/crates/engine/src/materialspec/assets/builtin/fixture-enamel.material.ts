// `builtin:fixture-enamel`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#cccec4",
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/fixture-enamel.png",
  "normalTexture": "@standard/images/fixture-enamel-normal.png",
  "normalScale": 0.76,
  "metallicRoughnessTexture": "@standard/images/fixture-enamel-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:fixture-enamel/lod1",
        "color": "#cccec4",
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/fixture-enamel-lod128.png",
        "metallicRoughnessTexture": "@standard/images/fixture-enamel-properties-lod128.png"
      }
    }
  ]
});
