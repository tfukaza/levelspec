// `builtin:sheet`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1.6,
  "roughness": 0.6,
  "metalness": 0.3,
  "texture": "@standard/images/sheet.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:sheet/lod1",
        "color": "#ffffff",
        "repeat": 1.6,
        "roughness": 0.6,
        "metalness": 0.3,
        "texture": "@standard/images/sheet-lod128.png"
      }
    }
  ]
});
