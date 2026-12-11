// `builtin:market-hero-props`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/market-hero-props.png",
  "normalTexture": "@standard/images/market-hero-props-normal.png",
  "metallicRoughnessTexture": "@standard/images/market-hero-props-properties.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:market-hero-props/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/market-hero-props-lod256.png",
        "metallicRoughnessTexture": "@standard/images/market-hero-props-properties-lod256.png"
      }
    }
  ]
});
