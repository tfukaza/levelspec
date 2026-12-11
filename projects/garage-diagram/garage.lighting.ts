import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "./garage.lighting.json",
  "bake": {
    "globalIllumination": "hybrid",
    "pageSize": 512,
    "probeSpacing": 0.75,
    "reflections": "off"
  },
  "effects": ["@standard/effects/contact-ao.lighting.ts"],
  "lineLights": [
    { "id": "car-front", "start": [2.635, 0.71, 2.40], "end": [2.635, 1.87, 2.40],
      "aim": [0, 0, -1], "range": 4, "innerAngle": 0.54, "outerAngle": 1.08,
      "intensity": 7, "samples": 2, "runtime": true },
    { "id": "car-rear", "start": [2.635, 2.81, 2.51], "end": [2.635, 3.97, 2.51],
      "aim": [0, 0, -1], "range": 4, "innerAngle": 0.54, "outerAngle": 1.08,
      "intensity": 7, "samples": 2, "runtime": true },
    { "id": "bench-front", "start": [4.703, 0.23, 2.40], "end": [4.703, 1.39, 2.40],
      "aim": [0, 0, -1], "range": 3.5, "innerAngle": 0.54, "outerAngle": 1.08,
      "intensity": 7, "samples": 2, "runtime": true },
    { "id": "bench-rear", "start": [4.703, 1.72, 2.46], "end": [4.703, 2.88, 2.46],
      "aim": [0, 0, -1], "range": 3.5, "innerAngle": 0.54, "outerAngle": 1.08,
      "intensity": 7, "samples": 2, "runtime": true },
    { "id": "bench-shelf", "start": [4.996, 0.066, 1.888], "end": [4.996, 1.45, 1.888],
      "aim": [-0.28, 0, -0.96], "range": 1.25, "innerAngle": 0.5, "outerAngle": 1.08,
      "intensity": 2.5, "samples": 2, "runtime": true },
    { "id": "cabinet-toe", "start": [0.435, 0.08, 0.06], "end": [0.435, 5.68, 0.06],
      "aim": [0.8, 0, -0.6], "range": 0.6, "innerAngle": 0.42, "outerAngle": 0.94,
      "intensity": 0.22, "samples": 7 }
  ]
});

