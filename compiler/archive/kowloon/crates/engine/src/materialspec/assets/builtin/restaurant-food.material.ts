// `builtin:restaurant-food`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 0.65,
  "metalness": 1,
  "texture": "@standard/images/restaurant-food.png",
  "normalTexture": "@standard/images/restaurant-food-normal.png",
  "metallicRoughnessTexture": "@standard/images/restaurant-food-properties.png"
});
