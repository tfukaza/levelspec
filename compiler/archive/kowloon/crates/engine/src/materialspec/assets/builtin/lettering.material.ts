// `builtin:lettering`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.75,
  "metalness": 0,
  "texture": "@standard/images/lettering.png",
  "alphaCutoff": 0.5
});
