import { defineLightingEffect } from "@superspec/lighting/v1";

export default defineLightingEffect({
  "version": 1,
  "effect": {
    "stage": "shadowTone",
    "settings": {
      "look": "illustration",
      "darkness": 0.43,
      "tint": [
        0.38,
        0.51,
        0.58
      ],
      "tintAlt": [
        0.53,
        0.49,
        0.39
      ],
      "tintStrength": 0.34,
      "softness": 0.024,
      "spread": 0.09,
      "maxSoftness": 0.19
    }
  }
});
