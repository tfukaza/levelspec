// `builtin:extraction-grille-frame`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "metalness": 1,
  "roughness": 1,
  "repeat": 1,
  "texture": "@standard/images/extraction-grille-frame.png",
  "emissiveTexture": "@standard/images/extraction-grille-frame.png",
  "emissive": "#babfc1",
  "emissiveStrength": 0.31,
  "metallicRoughnessTexture": "@standard/images/extraction-grille-frame-properties.png",
  "normalTexture": "@standard/images/extraction-grille-frame-normal.png",
  "normalScale": 0.62,
  "live": [
    {"id":"virtualSky","version":2,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.46}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:extraction-grille-frame/lod1",
        "color": "#ffffff",
        "metalness": 1,
        "roughness": 1,
        "repeat": 1,
        "texture": "@standard/images/extraction-grille-frame-lod128.png",
        "emissiveTexture": "@standard/images/extraction-grille-frame-lod128.png",
        "emissive": "#babfc1",
        "emissiveStrength": 0.31,
        "metallicRoughnessTexture": "@standard/images/extraction-grille-frame-properties-lod128.png",
        "live": [
          {
            "id": "virtualSky",
            "version": 1,
            "stage": "environment-reflection",
            "requires": [
              "reflection-direction",
              "specular-contribution"
            ],
            "arguments": {
              "intensity": {
                "value": 0.46
              }
            }
          }
        ]
      }
    }
  ]
});
