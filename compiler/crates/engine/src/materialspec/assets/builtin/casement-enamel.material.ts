// `builtin:casement-enamel`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "emissive": "#35423e",
  "emissiveStrength": 0.7,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/casement-enamel.png",
  "normalTexture": "@standard/images/casement-enamel-normal.png",
  "normalScale": 0.63,
  "metallicRoughnessTexture": "@standard/images/casement-enamel-properties.png",
  "live": [
    {"id":"virtualSky","version":2,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.48}}},
    {"id":"lightFloor","version":2,"stage":"lighting-composition","requires":["view-direction","lit-radiance"],"arguments":{"from":{"value":0.23},"to":{"value":0.01},"color":{"components":[{"value":1.1},{"value":1.14},{"value":1.16}]}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:casement-enamel/lod1",
        "color": "#ffffff",
        "emissive": "#35423e",
        "emissiveStrength": 0.7,
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/casement-enamel-lod128.png",
        "metallicRoughnessTexture": "@standard/images/casement-enamel-properties-lod128.png",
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
                "value": 0.48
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
                "value": 0.23
              },
              "to": {
                "value": 0.01
              },
              "red": {
                "value": 1.1
              },
              "green": {
                "value": 1.14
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
