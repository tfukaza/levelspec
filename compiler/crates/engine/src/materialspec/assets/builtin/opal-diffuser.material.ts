// `builtin:opal-diffuser`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#e7ece8",
  "emissive": "#eaf4ef",
  "emissiveStrength": 0.7,
  "roughness": 0.42,
  "metalness": 0
});
