import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "@standard/rigs/day.lighting.json",
  "effects": ["@standard/effects/contact-ao.lighting.ts"],
  "bake": {
    "globalIllumination": "hybrid",
    "texelsPerMeter": 12,
    "pageSize": 512,
    "probeSpacing": 2.8,
    "reflections": "on",
    "reflectionResolution": 64,
    "bounces": 2,
    "maxSamples": 48,
    "targetError": 0.09
  }
});
