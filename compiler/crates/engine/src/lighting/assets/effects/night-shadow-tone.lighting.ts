import { defineLightingEffect } from "@superspec/lighting/v1";

export default defineLightingEffect({
  "version": 1,
  "effect": {
    "stage": "shadowTone",
    "settings": {
      "look": "illustration",
      "darkness": 0.31,
      "tint": [
        0.23,
        0.31,
        0.46
      ],
      "tintAlt": [
        0.41,
        0.35,
        0.3
      ],
      "tintStrength": 0.38,
      "softness": 0.018,
      "spread": 0.07,
      "maxSoftness": 0.14
    }
  }
});
