import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "@standard/rigs/day.lighting.json",
  "fixture": "@standard/fixtures/service-day.fixture.json",
  "effects": [
    "@standard/effects/contact-ao.lighting.ts",
    "@standard/effects/day-shadow-tone.lighting.ts",
    "@standard/effects/painted-cast.lighting.ts",
    "@standard/effects/filtered-reflections.lighting.ts"
  ]
});
