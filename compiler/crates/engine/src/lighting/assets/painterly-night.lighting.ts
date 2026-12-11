import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "@standard/rigs/night.lighting.json",
  "fixture": "@standard/fixtures/service-night.fixture.json",
  "effects": [
    "@standard/effects/contact-ao.lighting.ts",
    "@standard/effects/night-shadow-tone.lighting.ts",
    "@standard/effects/painted-cast.lighting.ts",
    "@standard/effects/filtered-reflections.lighting.ts",
    "@standard/effects/painted-fixtures.lighting.ts"
  ]
});
