// `builtin:casement-surround`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "roughness": 1,
  "metalness": 1,
  "emissive": "#404d54",
  "emissiveStrength": 0.65,
  "texture": "@standard/images/casement-surround.png",
  "normalTexture": "@standard/images/casement-surround-normal.png",
  "normalScale": 0.42,
  "metallicRoughnessTexture": "@standard/images/casement-surround-properties.png",
  "live": [
    {"id":"virtualSky","version":2,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.38}}},
    {"id":"lightFloor","version":2,"stage":"lighting-composition","requires":["view-direction","lit-radiance"],"arguments":{"from":{"value":0.2},"to":{"value":0.012},"color":{"components":[{"value":1.04},{"value":1.1},{"value":1.16}]}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:casement-surround/lod1",
        "color": "#ffffff",
        "roughness": 1,
        "metalness": 1,
        "emissive": "#404d54",
        "emissiveStrength": 0.65,
        "texture": "@standard/images/casement-surround-lod128.png",
        "metallicRoughnessTexture": "@standard/images/casement-surround-properties-lod128.png",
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
                "value": 0.38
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
                "value": 0.2
              },
              "to": {
                "value": 0.012
              },
              "red": {
                "value": 1.04
              },
              "green": {
                "value": 1.1
              },
              "blue": {
                "value": 1.16
              }
            }
          }
        ]
      }
    }
  ]
});
