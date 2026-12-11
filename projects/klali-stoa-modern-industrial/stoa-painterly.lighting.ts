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
      "bounds": {
        "min": [
          -8,
          -8,
          0
        ],
        "max": [
          9,
          9,
          7
        ]
      },
      "capture": [
        -3.2,
        0,
        5.4
      ],
      "blend": 2
    },
    {
      "id": "central-glazed-gallery",
      "kind": "reflection",
      "bounds": {
        "min": [
          -7,
          -9,
          7.05
        ],
        "max": [
          7,
          9,
          10.7
        ]
      },
      "capture": [
        4.65,
        0,
        8.65
      ],
      "blend": 1.25
    },
    {
      "id": "west-office-glazing",
      "kind": "reflection",
      "bounds": {
        "min": [
          -19,
          2,
          -0.5
        ],
        "max": [
          -7,
          20,
          8
        ]
      },
      "capture": [
        -8.4,
        14,
        1.7
      ],
      "blend": 1.5
    },
    {
      "id": "east-office-metal",
      "kind": "reflection",
      "bounds": {
        "min": [
          7,
          -16,
          -0.5
        ],
        "max": [
          15,
          -2,
          8
        ]
      },
      "capture": [
        8.8,
        -12,
        1.7
      ],
      "blend": 2
    },
    {
      "id": "east-perimeter-glazing",
      "kind": "reflection",
      "bounds": {
        "min": [
          24,
          -32,
          -0.5
        ],
        "max": [
          36,
          32,
          5.7
        ]
      },
      "capture": [
        28.5,
        0,
        2
      ],
      "blend": 2
    },
    {
      "id": "court-office-north-meeting-reflection",
      "kind": "reflection",
      "bounds": {
        "min": [
          -31,
          2.78,
          -2.3
        ],
        "max": [
          -19,
          9,
          1.83
        ]
      },
      "capture": [
        -25,
        5.89,
        -0.6000000000000001
      ],
      "resolution": 128,
      "blend": 0.22
    },
    {
      "id": "court-office-south-meeting-reflection",
      "kind": "reflection",
      "bounds": {
        "min": [
          -31,
          -9,
          -2.3
        ],
        "max": [
          -19,
          -3.23,
          1.83
        ]
      },
      "capture": [
        -25,
        -6.115,
        -0.6000000000000001
      ],
      "resolution": 128,
      "blend": 0.22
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
  },
  "lineLights": [
    {
      "id": "court-office-north-meeting-cove-south",
      "start": [
        -29.78,
        3.437,
        1.282
      ],
      "end": [
        -20.22,
        3.437,
        1.282
      ],
      "aim": [
        0,
        0.82,
        0.5724
      ],
      "intensity": 6.214000000000001,
      "samples": 8,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-cove-east",
      "start": [
        -19.657,
        4,
        1.282
      ],
      "end": [
        -19.657,
        7.78,
        1.282
      ],
      "aim": [
        -0.82,
        0,
        0.5724
      ],
      "intensity": 2.457,
      "samples": 4,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-cove-north",
      "start": [
        -20.22,
        8.343,
        1.282
      ],
      "end": [
        -29.78,
        8.343,
        1.282
      ],
      "aim": [
        0,
        -0.82,
        0.5724
      ],
      "intensity": 6.214000000000001,
      "samples": 8,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-cove-west",
      "start": [
        -30.343,
        7.78,
        1.282
      ],
      "end": [
        -30.343,
        4,
        1.282
      ],
      "aim": [
        0.82,
        0,
        0.5724
      ],
      "intensity": 2.457,
      "samples": 4,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-cove-bend-1",
      "start": [
        -19.509,
        3.915,
        1.282
      ],
      "end": [
        -20.135,
        3.289,
        1.282
      ],
      "aim": [
        -0.57983,
        0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905935,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-cove-bend-2",
      "start": [
        -20.135,
        8.491,
        1.282
      ],
      "end": [
        -19.509,
        7.865,
        1.282
      ],
      "aim": [
        -0.57983,
        -0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905935,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-cove-bend-3",
      "start": [
        -30.491,
        7.865,
        1.282
      ],
      "end": [
        -29.865,
        8.491,
        1.282
      ],
      "aim": [
        0.57983,
        -0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905935,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-cove-bend-4",
      "start": [
        -29.865,
        3.289,
        1.282
      ],
      "end": [
        -30.491,
        3.915,
        1.282
      ],
      "aim": [
        0.57983,
        0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905935,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-soft-fill-1",
      "start": [
        -28.47,
        4.62,
        1.365
      ],
      "end": [
        -27.75,
        4.62,
        1.365
      ],
      "aim": [
        0,
        0,
        -1
      ],
      "intensity": 36,
      "samples": 6,
      "range": 5.7,
      "color": [
        0.98,
        0.99,
        1
      ],
      "innerAngle": 0.76,
      "outerAngle": 1.29,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-soft-fill-2",
      "start": [
        -27.59,
        7.1,
        1.365
      ],
      "end": [
        -26.87,
        7.1,
        1.365
      ],
      "aim": [
        0,
        0,
        -1
      ],
      "intensity": 38,
      "samples": 6,
      "range": 5.7,
      "color": [
        0.98,
        0.99,
        1
      ],
      "innerAngle": 0.76,
      "outerAngle": 1.29,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-north-meeting-soft-fill-3",
      "start": [
        -23.26,
        5.86,
        1.365
      ],
      "end": [
        -22.54,
        5.86,
        1.365
      ],
      "aim": [
        0,
        0,
        -1
      ],
      "intensity": 36,
      "samples": 6,
      "range": 5.7,
      "color": [
        0.98,
        0.99,
        1
      ],
      "innerAngle": 0.76,
      "outerAngle": 1.29,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-south",
      "start": [
        -29.78,
        -8.343,
        1.282
      ],
      "end": [
        -20.22,
        -8.343,
        1.282
      ],
      "aim": [
        0,
        0.82,
        0.5724
      ],
      "intensity": 6.214000000000001,
      "samples": 8,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-east",
      "start": [
        -19.657,
        -7.78,
        1.282
      ],
      "end": [
        -19.657,
        -4.45,
        1.282
      ],
      "aim": [
        -0.82,
        0,
        0.5724
      ],
      "intensity": 2.1645000000000003,
      "samples": 4,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-north",
      "start": [
        -20.22,
        -3.887,
        1.282
      ],
      "end": [
        -29.78,
        -3.887,
        1.282
      ],
      "aim": [
        0,
        -0.82,
        0.5724
      ],
      "intensity": 6.214000000000001,
      "samples": 8,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-west",
      "start": [
        -30.343,
        -4.45,
        1.282
      ],
      "end": [
        -30.343,
        -7.78,
        1.282
      ],
      "aim": [
        0.82,
        0,
        0.5724
      ],
      "intensity": 2.1645000000000003,
      "samples": 4,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-bend-1",
      "start": [
        -19.509,
        -7.865,
        1.282
      ],
      "end": [
        -20.135,
        -8.491,
        1.282
      ],
      "aim": [
        -0.57983,
        0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905935,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-bend-2",
      "start": [
        -20.135,
        -3.739,
        1.282
      ],
      "end": [
        -19.509,
        -4.365,
        1.282
      ],
      "aim": [
        -0.57983,
        -0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905937,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-bend-3",
      "start": [
        -30.491,
        -4.365,
        1.282
      ],
      "end": [
        -29.865,
        -3.739,
        1.282
      ],
      "aim": [
        0.57983,
        -0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905937,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-cove-bend-4",
      "start": [
        -29.865,
        -8.491,
        1.282
      ],
      "end": [
        -30.491,
        -7.865,
        1.282
      ],
      "aim": [
        0.57983,
        0.57983,
        0.5724
      ],
      "intensity": 0.5748329157905935,
      "samples": 1,
      "range": 2.25,
      "color": [
        0.96,
        0.984,
        1
      ],
      "innerAngle": 0.52,
      "outerAngle": 1.28,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-soft-fill-1",
      "start": [
        -22.52,
        -7.39,
        1.365
      ],
      "end": [
        -21.8,
        -7.39,
        1.365
      ],
      "aim": [
        0,
        0,
        -1
      ],
      "intensity": 36,
      "samples": 6,
      "range": 5.7,
      "color": [
        0.98,
        0.99,
        1
      ],
      "innerAngle": 0.76,
      "outerAngle": 1.29,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-soft-fill-2",
      "start": [
        -23.4,
        -4.91,
        1.365
      ],
      "end": [
        -22.68,
        -4.91,
        1.365
      ],
      "aim": [
        0,
        0,
        -1
      ],
      "intensity": 38,
      "samples": 6,
      "range": 5.7,
      "color": [
        0.98,
        0.99,
        1
      ],
      "innerAngle": 0.76,
      "outerAngle": 1.29,
      "runtime": false,
      "castsShadow": true
    },
    {
      "id": "court-office-south-meeting-soft-fill-3",
      "start": [
        -27.46,
        -6.15,
        1.365
      ],
      "end": [
        -26.74,
        -6.15,
        1.365
      ],
      "aim": [
        0,
        0,
        -1
      ],
      "intensity": 36,
      "samples": 6,
      "range": 5.7,
      "color": [
        0.98,
        0.99,
        1
      ],
      "innerAngle": 0.76,
      "outerAngle": 1.29,
      "runtime": false,
      "castsShadow": true
    }
  ]
});
