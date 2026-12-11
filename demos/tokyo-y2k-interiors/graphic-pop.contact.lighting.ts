import { defineLightingEffect } from "@superspec/lighting/v1";

export default defineLightingEffect({
  "version": 1,
  "effect": {
    "stage": "ambientOcclusion",
    "settings": {
      "method": "horizon",
      "radius": 0.15,
      "thickness": 0.13,
      "intensity": 0.68,
      "applyWhenBaked": true
    }
  }
});
