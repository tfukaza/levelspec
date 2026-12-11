// `builtin:rust`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 2,
  "roughness": 0.92,
  "metalness": 0.2,
  "texture": "@standard/images/rust.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:rust/lod1",
        "color": "#ffffff",
        "repeat": 2,
        "roughness": 0.92,
        "metalness": 0.2,
        "texture": "@standard/images/rust-lod128.png"
      }
    }
  ]
});
