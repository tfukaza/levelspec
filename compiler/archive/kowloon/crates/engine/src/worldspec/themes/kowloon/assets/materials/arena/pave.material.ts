// `m-pave` in a Kowloon arena scene: a flat finish tools/kowloon-export/compile.py fills in.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#e2e0db",
  "roughness": 0.8,
  "metalness": 0,
  "repeat": 0.45,
  "texture": "@standard/images/ground-asphalt.png"
});
