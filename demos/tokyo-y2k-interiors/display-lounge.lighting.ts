import { defineLighting } from "@superspec/lighting/v1";

export default defineLighting({
  "version": 1,
  "rig": "./display-lounge.lighting.json",
  "effects": [
    "./display-lounge-contact.lighting.ts",
    "@standard/effects/smooth-gi.lighting.ts"
  ],
  "lineLights": [
    {
      "id": "display-bay-1-1",
      "start": [3.21, 6.318, 0.636], "end": [3.73, 6.318, 0.636],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.83, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-1-2",
      "start": [3.95, 6.318, 0.636], "end": [4.47, 6.318, 0.636],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.83, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-1-3",
      "start": [4.69, 6.318, 0.636], "end": [5.21, 6.318, 0.636],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.83, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-1-4",
      "start": [5.43, 6.318, 0.636], "end": [5.95, 6.318, 0.636],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.83, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-1-5",
      "start": [6.17, 6.318, 0.636], "end": [6.69, 6.318, 0.636],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.83, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-2-1",
      "start": [3.58, 6.318, 1.226], "end": [4.1, 6.318, 1.226],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-2-2",
      "start": [4.32, 6.318, 1.226], "end": [4.84, 6.318, 1.226],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-2-3",
      "start": [5.06, 6.318, 1.226], "end": [5.58, 6.318, 1.226],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-2-4",
      "start": [5.8, 6.318, 1.226], "end": [6.32, 6.318, 1.226],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-3-1",
      "start": [3.21, 6.318, 1.8159999999999998], "end": [3.73, 6.318, 1.8159999999999998],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-3-2",
      "start": [3.95, 6.318, 1.8159999999999998], "end": [4.47, 6.318, 1.8159999999999998],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-3-3",
      "start": [4.69, 6.318, 1.8159999999999998], "end": [5.21, 6.318, 1.8159999999999998],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-3-4",
      "start": [5.43, 6.318, 1.8159999999999998], "end": [5.95, 6.318, 1.8159999999999998],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    },
    {
      "id": "display-bay-3-5",
      "start": [6.17, 6.318, 1.8159999999999998], "end": [6.69, 6.318, 1.8159999999999998],
      "aim": [0, 0.81915204, -0.57357644], "intensity": 0.6, "range": 0.68,
      "innerAngle": 0.54, "outerAngle": 1.46, "samples": 3
    }
  ]
});
