import { defineLightingEffect } from "@superspec/lighting/v1";

export default defineLightingEffect({
  "version": 1,
  "effect": {
    "stage": "indirect",
    "settings": {
      "look": "painted",
      "charted": "pigment",
      "strokeMeters": 0.31,
      "strokeDetail": 0.28,
      "filter": {
        "strength": 0.54,
        "width": 0.42,
        "stroke": 0.7
      }
    }
  }
});
