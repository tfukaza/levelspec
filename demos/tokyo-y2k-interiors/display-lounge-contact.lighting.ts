import { defineLightingEffect } from "@superspec/lighting/v1";

export default defineLightingEffect({
  "version": 1,
  "effect": {
    "stage": "ambientOcclusion",
    "settings": {
      "method": "horizon",
      "radius": 0.105,
      "thickness": 0.075,
      "intensity": 0.82,
      "applyWhenBaked": true
    }
  }
});
