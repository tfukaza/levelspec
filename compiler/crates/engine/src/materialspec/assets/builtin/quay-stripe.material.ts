import { defineImageMaterial } from "@superspec/material/v1";

export const meta = {"label":"Quay promenade staggered stone","version":1,"tags":["port","paving","stripe","metric"]};

// One square map carries three 12 × 4 m repeats of the blueprint's bonded stone.
export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 0.08333333333333333,
  "roughness": 0.86,
  "metalness": 0,
  "texture": "@standard/images/quay-stripe.png",
  "lods": [
    {
      "screenCoverage": 0.08,
      "material": {
        "id": "builtin:quay-stripe/lod1",
        "color": "#ffffff",
        "repeat": 0.08333333333333333,
        "roughness": 0.86,
        "metalness": 0,
        "texture": "@standard/images/quay-stripe-lod128.png"
      }
    }
  ]
});
