// `builtin:grocer-props`: an image-backed finish, drawn with its maps and factors as they are.
import { defineImageMaterial } from "@superspec/material/v1";

export default defineImageMaterial({
  "color": "#ffffff",
  "repeat": 1,
  "roughness": 1,
  "metalness": 1,
  "texture": "@standard/images/grocer-props.png",
  "normalTexture": "@standard/images/grocer-props-normal.png",
  "metallicRoughnessTexture": "@standard/images/grocer-props-properties.png"
});
