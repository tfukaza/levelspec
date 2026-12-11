// `builtin:batten-ivory`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#e6decb",
  "roughness": 0.63,
  "metalness": 0,
  "emissive": "#6b6557",
  "emissiveStrength": 0.5,
  "normalTexture": "@standard/images/fixture-enamel-normal.png",
  "normalScale": 0.21,
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:batten-ivory/lod1",
        "color": "#e6decb",
        "roughness": 0.63,
        "metalness": 0,
        "emissive": "#6b6557",
        "emissiveStrength": 0.5
      }
    }
  ]
});
