import { defineLightingEffect } from "@superspec/lighting/v1";

export default defineLightingEffect({
  "version": 1,
  "effect": {
    "stage": "ambientOcclusion",
    "settings": {
      "method": "horizon",
      "radius": 0.3,
      "thickness": 0.35,
      "intensity": 0.85,
      "applyWhenBaked": true
    }
  }
});
