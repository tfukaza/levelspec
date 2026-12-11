import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "./blue-glass.lighting.json",
  "effects": ["@standard/effects/smooth-gi.lighting.ts"]
});
