// `builtin:render-repair`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 0.5,
  "roughness": 0.88,
  "metalness": 0,
  "texture": "@standard/images/building-plaster-plain.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:render-repair/lod1",
        "color": "#ffffff",
        "repeat": 0.5,
        "roughness": 0.88,
        "metalness": 0,
        "texture": "@standard/images/building-plaster-plain-lod128.png"
      }
    }
  ]
});
