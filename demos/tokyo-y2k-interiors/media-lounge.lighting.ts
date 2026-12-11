import { defineLighting } from "@superspec/lighting/v1";
export default defineLighting({
  "version": 1,
  "rig": "./media-lounge.lighting.json",
  "fixture": "./media-lounge.fixture.json",
  "effects": [
    "@standard/effects/contact-ao.lighting.ts",
    "@standard/effects/smooth-gi.lighting.ts"
  ]
});
