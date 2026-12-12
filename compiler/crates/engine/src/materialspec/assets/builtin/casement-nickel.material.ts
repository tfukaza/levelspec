// `builtin:casement-nickel`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/casement-nickel.png",
  "normalTexture": "@standard/images/casement-nickel-normal.png",
  "normalScale": 0.45,
  "metallicRoughnessTexture": "@standard/images/casement-nickel-properties.png",
  "live": [
    {"id":"virtualSky","version":2,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.4}}},
    {"id":"lightFloor","version":2,"stage":"lighting-composition","requires":["view-direction","lit-radiance"],"arguments":{"from":{"value":0.25},"to":{"value":0.012},"color":{"components":[{"value":1.13},{"value":1.12},{"value":1.09}]}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:casement-nickel/lod1",
        "color": "#ffffff",
        "roughness": 1,
        "metalness": 1,
        "texture": "@standard/images/casement-nickel-lod128.png",
        "metallicRoughnessTexture": "@standard/images/casement-nickel-properties-lod128.png",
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
                "value": 0.4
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
                "value": 0.25
              },
              "to": {
                "value": 0.012
              },
              "red": {
                "value": 1.13
              },
              "green": {
                "value": 1.12
              },
              "blue": {
                "value": 1.09
              }
            }
          }
        ]
      }
    }
  ]
});
