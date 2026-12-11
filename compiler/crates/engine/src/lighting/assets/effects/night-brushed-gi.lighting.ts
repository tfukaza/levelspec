import { defineLightingEffect } from "@superspec/lighting/v1";

export default defineLightingEffect({
  "version": 1,
  "effect": {
    "stage": "indirect",
    "settings": {
      "look": "painted",
      "charted": "pigment",
      "strokeMeters": 0.24,
      "strokeDetail": 0.39,
      "filter": {
        "strength": 0.62,
        "width": 0.33,
        "stroke": 0.55
      }
    }
  }
});
