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
  ],
  "volumes": [
    {
      "id": "central-hall",
      "kind": "reflection",
      "bounds": {"min": [-8, -8, 0], "max": [9, 9, 7]},
      "capture": [-3.2, 0, 5.4],
      "blend": 2
    },
    {
      "id": "central-glazed-gallery",
      "kind": "reflection",
      "bounds": {"min": [-7, -9, 7.05], "max": [7, 9, 10.7]},
      "capture": [4.65, 0, 8.65],
      "blend": 1.25
    },
    {
      "id": "west-office-glazing",
      "kind": "reflection",
      "bounds": {"min": [-19, 2, -0.5], "max": [-7, 20, 8]},
      "capture": [-8.4, 14, 1.7],
      "blend": 1.5
    },
    {
      "id": "east-office-metal",
      "kind": "reflection",
      "bounds": {"min": [7, -16, -0.5], "max": [15, -2, 8]},
      "capture": [8.8, -12, 1.7],
      "blend": 2
    },
    {
      "id": "east-perimeter-glazing",
      "kind": "reflection",
      "bounds": {"min": [24, -32, -0.5], "max": [36, 32, 5.7]},
      "capture": [28.5, 0, 2],
      "blend": 2
    }
  ],
  "bake": {
    "globalIllumination": "hybrid",
    "texelsPerMeter": 16,
    "pageSize": 1024,
    "bounces": 2,
    "targetError": 0.045,
    "maxSamples": 128,
    "probeSpacing": 4,
    "reflections": "on",
    "reflectionResolution": 128
  }
});
