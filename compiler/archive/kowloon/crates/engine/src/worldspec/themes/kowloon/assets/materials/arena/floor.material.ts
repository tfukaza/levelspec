// `m-floor` in a Kowloon arena scene: a flat finish tools/kowloon-export/compile.py fills in.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#aaa497",
  "roughness": 0.8,
  "metalness": 0,
  "repeat": 0.45,
  "texture": "@standard/images/concrete-shared.png"
});
