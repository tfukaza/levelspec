import { bounds } from "./geometry.ts";

const svg = (shape) => `<svg xmlns="http://www.w3.org/2000/svg">${shape}</svg>`;
const terminalOutline = svg('<polygon points="0,14 8,14 8,0 74,0 74,16 88,16 88,28 74,28 74,44 8,44 8,30 0,30"/>');

// Keep surveyed vertices and gate centers in AML XY meters. SVG faces down the Y axis.
function surveyedFootprint(outline, portals) {
  const toSvg = ([x, y]) => [x, -y];
  const { width, height, min: [minX], max: [, maxY] } = bounds(outline);
  return {
    longestSide: Math.max(width, height),
    source: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${-maxY} ${width} ${height}"><polygon points="${outline.map(toSvg).map(point => point.join(",")).join(" ")}"/></svg>`,
    gates: portals.map(toSvg),
    metricKit: "stoa",
  };
}

// Demo entrance hints are in the same coordinate system as their source SVG.
export const demos = {
  court: {
    name: "Rectangular court",
    note: "Compare layouts on the same site or reposition the entrances.",
    source: svg('<rect x="0" y="0" width="60" height="42"/>'),
    longestSide: 60,
    gates: [[0, 20], [60, 20]],
  },
  elbow: {
    name: "L-shaped site",
    note: "Two wings linked by a turn around the inside corner.",
    source: svg('<polygon points="0,0 30,0 30,30 70,30 70,55 0,55"/>'),
    longestSide: 70,
    gates: [[14, 0], [70, 42]],
  },
  "stair-recess": {
    name: "Plaza · Stair recess",
    note: "The long inset leaves 8 × 19 m for stairs. Entrance C serves the landing.",
    source: svg('<polygon points="0,0 28,0 28,19 36,19 36,0 64,0 64,42 0,42"/>'),
    longestSide: 64, pathWidth: 4, program: "garden", gardenStyle: "lawn",
    gates: [[0,30], [64,30], [32,19]],
  },
  "four-gates": {
    name: "Four-way garden",
    note: "Staggered entrances meet at a central clearing.",
    source: svg('<polygon points="0,9 10,0 55,0 64,9 64,40 55,48 10,48 0,40"/>'),
    longestSide: 64, pathWidth: 4, program: "garden", gardenStyle: "islands",
    gates: [[0,30], [64,17], [23,0], [41,48]],
  },
  "event-square": {
    name: "Open event square",
    note: "Edge seating with an open center and no fixed entrances.",
    source: svg('<polygon points="0,0 54,0 54,36 36,36 36,42 0,42"/>'),
    longestSide: 54, circulation: "open", program: "garden", gardenStyle: "promenade",
  },
  curved: {
    name: "Curved edge",
    source: svg('<path d="M0 5 L36 5 Q60 5 60 26 Q60 45 34 45 L0 45 Z"/>'),
    longestSide: 60,
    gates: [[0, 26], [60, 26]],
  },
  "truck-terminal": {
    program: "industrial",
    name: "Port · Truck terminal",
    note: "A freight yard between the west access road and the east gate",
    source: terminalOutline,
    longestSide: 88, pathWidth: 6.4, gates: [[0,22], [88,22]],
    yardProgram: "port", courtMode: "offloading", surfaceMaterial: "site",
  },
  "diagonal-yard": {
    program: "industrial",
    name: "Diagonal loading yard",
    note: "A diagonal freight lane passes forklift bays and two paved staff frontages",
    source: terminalOutline, longestSide: 88, pathWidth: 6.4, gates: [[74,41.3], [40.5,0]],
    surfaceMaterial: "site",
  },
  "quay-apron": {
    program: "industrial",
    name: "Chamfered quay apron",
    note: "A splayed quay edge and a square loading frontage",
    source: svg('<polygon points="0,8 10,0 47,0 64,12 64,32 0,32"/>'),
    longestSide: 64, pathWidth: 4, gates: [[0,19], [64,19]], yardProgram: "port",
    roadShape: "sweep", surfaceMaterial: "quay-stripe", plotShape: "chamfered",
  },
  "dock-court": {
    program: "industrial",
    name: "Recessed dock court",
    note: "Two loading wings enclose a recessed dock",
    source: svg('<polygon points="0,0 18,0 18,10 34,10 34,0 54,0 54,35 46,43 6,43 0,37"/>'),
    longestSide: 54, pathWidth: 3.8, gates: [[0,24], [54,24]], yardProgram: "utilities",
    roadShape: "offset", surfaceMaterial: "granite", plotShape: "rounded",
  },
  // Metric plan slices from LevelSpec's klali-stoa-modern-industrial AML brush survey.
  // These first three use study entrances. Surveyed gate centers follow below.
  "stoa-west": {
    yardProgram: "port",
    metricKit: "stoa",
    name: "Stoa · West court",
    note: "Sunken court and its narrow east connector",
    source: svg('<polygon points="0,0 12,0 12,7 21,7 21,11 12,11 12,18 0,18"/>'),
    longestSide: 21,
    pathWidth: 3.2,
    gates: [[0, 9], [21, 9]],
  },
  "stoa-east": {
    metricKit: "stoa",
    name: "Stoa · East court",
    note: "The long court below the east colonnade",
    source: svg('<rect x="0" y="0" width="12" height="40"/>'),
    longestSide: 40,
    pathWidth: 3.4,
    gates: [[6, 40], [6, 0]],
  },
  "stoa-terrace": {
    metricKit: "stoa",
    name: "Stoa · Terrace and bridge",
    note: "Raised terrace with its narrow bridge approach",
    source: svg('<polygon points="16,0 24,0 24,24 16,24 16,13.5 0,13.5 0,10.5 16,10.5"/>'),
    longestSide: 24,
    pathWidth: 2.4,
    gates: [[0, 12], [20, 0]],
  },
  "stoa-north-forecourt": {
    yardProgram: "port",
    name: "Stoa · North forecourt",
    note: "West stair landing, north apron and central hall approach",
    pathWidth: 3,
    ...surveyedFootprint([
      [-31, 31], [31, 31], [31, 20], [10, 20], [10, 9], [-10, 9], [-10, 20],
      [-19, 20], [-19, 18], [-16, 18], [-16, 14], [-19, 14], [-19, 13], [-31, 13],
    ], [[-25, 13], [0, 9]]),
  },
  "stoa-hall-crossing": {
    yardProgram: "workshop",
    name: "Stoa · Lower hall crossing",
    note: "Ground-floor hall and its two court passages",
    pathWidth: 3,
    ...surveyedFootprint([
      [-19, 2], [-7, 2], [-7, 9], [11, 9], [11, 2], [19, 2],
      [19, -2], [11, -2], [11, -9], [-7, -9], [-7, -2], [-19, -2],
    ], [[-19, 0], [19, 0]]),
  },
  "stoa-upper-hall": {
    name: "Stoa · Upper hall floor",
    note: "Open floor of the 14 × 18 m upper hall",
    circulation: "open",
    ...surveyedFootprint([[-7, -9], [7, -9], [7, 9], [-7, 9]], [[-2.625, 9], [7, 0]]),
  },
  "stoa-upper-arcade": {
    yardProgram: "utilities",
    name: "Stoa · Upper arcade",
    note: "Upper hall, bridge and stair terrace at 3.5 m",
    pathWidth: 2.4,
    ...surveyedFootprint([
      [-10, 2], [-7, 2], [-7, 9], [7, 9], [7, 1.5], [23, 1.5], [23, 12], [31, 12],
      [31, -12], [23, -12], [23, -1.5], [7, -1.5], [7, -9], [-7, -9], [-7, -2], [-10, -2],
    ], [[-2.625, 9], [29, 12]]),
  },
};
