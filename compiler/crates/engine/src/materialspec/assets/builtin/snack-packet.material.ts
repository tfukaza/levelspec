// `builtin:snack-packet`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.55,
  "metalness": 0,
  "texture": "@standard/images/snack-packet.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:snack-packet/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 0.55,
        "metalness": 0,
        "texture": "@standard/images/snack-packet-lod128.png"
      }
    }
  ]
});
