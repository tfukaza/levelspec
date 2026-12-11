// `builtin:metal`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1.4,
  "roughness": 0.6,
  "metalness": 0.2,
  "texture": "@standard/images/metal.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:metal/lod1",
        "color": "#ffffff",
        "repeat": 1.4,
        "roughness": 0.6,
        "metalness": 0.2,
        "texture": "@standard/images/metal-lod128.png"
      }
    }
  ]
});
