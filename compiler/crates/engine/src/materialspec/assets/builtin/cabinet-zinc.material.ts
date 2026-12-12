// `builtin:cabinet-zinc`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#e0e1d7",
  "repeat": 1,
  "metalness": 0.35,
  "roughness": 1,
  "texture": "@standard/images/brushed-metal.png",
  "metallicRoughnessTexture": "@standard/images/brushed-metal-properties.png",
  "normalTexture": "@standard/images/brushed-metal-normal.png",
  "normalScale": 0.43,
  "live": [
    {"id":"virtualSky","version":2,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.5}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:cabinet-zinc/lod1",
        "color": "#e0e1d7",
        "repeat": 1,
        "metalness": 0.35,
        "roughness": 1,
        "texture": "@standard/images/brushed-metal-lod128.png",
        "metallicRoughnessTexture": "@standard/images/brushed-metal-properties-lod128.png",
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
                "value": 0.5
              }
            }
          }
        ]
      }
    }
  ]
});
