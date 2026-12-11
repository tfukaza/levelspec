// `builtin:cabinet-enamel`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "metalness": 1,
  "roughness": 1,
  "texture": "@standard/images/cabinet-enamel.png",
  "metallicRoughnessTexture": "@standard/images/cabinet-enamel-properties.png",
  "normalTexture": "@standard/images/cabinet-enamel-normal.png",
  "normalScale": 0.54,
  "live": [
    {"id":"virtualSky","version":1,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.28}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:cabinet-enamel/lod1",
        "color": "#ffffff",
        "repeat": 1,
        "metalness": 1,
        "roughness": 1,
        "texture": "@standard/images/cabinet-enamel-lod128.png",
        "metallicRoughnessTexture": "@standard/images/cabinet-enamel-properties-lod128.png",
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
                "value": 0.28
              }
            }
          }
        ]
      }
    }
  ]
});
