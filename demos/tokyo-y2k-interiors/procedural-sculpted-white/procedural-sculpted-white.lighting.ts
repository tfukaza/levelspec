import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "./procedural-sculpted-white.lighting.json",
  "effects": ["@standard/effects/smooth-gi.lighting.ts"]
});
