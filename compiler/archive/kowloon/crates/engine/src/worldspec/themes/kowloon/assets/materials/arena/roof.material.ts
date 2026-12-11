// `m-roof` in a Kowloon arena scene: a flat finish tools/kowloon-export/compile.py fills in.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#737777",
  "roughness": 0.8,
  "metalness": 0,
  "repeat": 0.45,
  "texture": "@standard/images/roofing.png"
});
