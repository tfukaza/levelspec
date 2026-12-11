// `builtin:restaurant-tiles`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/restaurant-tiles.png",
  "normalTexture": "@standard/images/restaurant-tiles-normal.png",
  "metallicRoughnessTexture": "@standard/images/restaurant-tiles-properties.png"
});
