// `builtin:sign-lamp-aluminum`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#dededa",
  "metalness": 0.62,
  "roughness": 1,
  "texture": "@standard/images/brushed-metal.png",
  "normalTexture": "@standard/images/brushed-metal-normal.png",
  "normalScale": 0.38,
  "metallicRoughnessTexture": "@standard/images/brushed-metal-properties.png",
  "emissive": "#626760",
  "emissiveStrength": 0.58,
  "live": [
    {"id":"virtualSky","version":2,"stage":"environment-reflection","requires":["reflection-direction","specular-contribution"],"arguments":{"intensity":{"value":0.55}}}
  ],
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:sign-lamp-aluminum/lod1",
        "color": "#dededa",
        "metalness": 0.62,
        "roughness": 1,
        "texture": "@standard/images/brushed-metal-lod128.png",
        "metallicRoughnessTexture": "@standard/images/brushed-metal-properties-lod128.png",
        "emissive": "#626760",
        "emissiveStrength": 0.58,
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
                "value": 0.55
              }
            }
          }
        ]
      }
    }
  ]
});
