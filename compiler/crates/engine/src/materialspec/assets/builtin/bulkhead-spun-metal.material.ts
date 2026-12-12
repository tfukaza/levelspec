// `builtin:bulkhead-spun-metal`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#687079",
  "emissive": "#ffffff",
  "emissiveStrength": 2,
  "emissiveTexture": "@standard/images/bulkhead-spun-metal-reflection.png",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/bulkhead-spun-metal.png",
  "normalTexture": "@standard/images/bulkhead-spun-metal-normal.png",
  "normalScale": 1,
  "metallicRoughnessTexture": "@standard/images/bulkhead-spun-metal-properties.png",
  "live": [
    {"id":"virtualSky","version":2,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.75},"radial":{"value":1.7}}},
    {"id":"lightFloor","version":2,"stage":"lighting-composition","requires":["view-direction","lit-radiance"],"arguments":{"from":{"value":0.17},"to":{"value":0.015},"color":{"components":[{"value":0.2},{"value":0.23},{"value":0.26}]}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:bulkhead-spun-metal/lod1",
        "color": "#687079",
        "emissive": "#ffffff",
        "emissiveStrength": 2,
        "emissiveTexture": "@standard/images/bulkhead-spun-metal-reflection-lod128.png",
        "repeat": 1,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/bulkhead-spun-metal-lod128.png",
        "metallicRoughnessTexture": "@standard/images/bulkhead-spun-metal-properties-lod128.png",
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
                "value": 0.75
              },
              "radial": {
                "value": 1.7
              }
            }
          },
          {
            "id": "lightFloor",
            "version": 1,
            "stage": "lighting-composition",
            "requires": [
              "view-direction",
              "lit-radiance"
            ],
            "arguments": {
              "from": {
                "value": 0.17
              },
              "to": {
                "value": 0.015
              },
              "red": {
                "value": 0.2
              },
              "green": {
                "value": 0.23
              },
              "blue": {
                "value": 0.26
              }
            }
          }
        ]
      }
    }
  ]
});
