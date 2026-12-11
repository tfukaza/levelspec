import layout from "./layout.json" with { type: "json" };

// The original brush indices are also the stable AML element IDs. These describe
// intended circulation surfaces: a box with a horizontal top could also be a roof.
const floorKinds = new Map([
  [0, "hall"], [1, "alley"], [2, "passage"], [3, "connector"], [4, "connector"],
  [5, "court"], [6, "colonnade"], [63, "hall"], [64, "landing"], [65, "bridge"],
  [66, "terrace"], [393, "balcony"], [694, "balcony"],
]);
for (const first of [156, 457]) {
  ["base", "forecourt", "lane-head", "nook", "nook"].forEach((kind, offset) =>
    floorKinds.set(first + offset, kind));
}

type Brush = typeof layout.brushes[number];
type Rectangle = {x: number; y: number; w: number; h: number};
type FlightSource = [id: string, name: string, start: number, from: string, to: string];
const flights: FlightSource[] = [
  ["court-connector", "Court connector", 7, "court", "street"],
  ["court-north", "North court steps", 161, "court", "street"],
  ["hall-north", "North hall stairs", 209, "street", "upper"],
  ["terrace-north", "North terrace stairs", 293, "street", "upper"],
  ["court-south", "South court steps", 462, "court", "street"],
  ["hall-south", "South hall stairs", 510, "street", "upper"],
  ["terrace-south", "South terrace stairs", 594, "street", "upper"],
];

const round = (value: number) => Number(value.toFixed(4));
function rect(brush: Brush, index: number) {
  return {
    id: `brush-${index}`, index, x: brush.minX, y: -brush.maxZ,
    w: round(brush.maxX - brush.minX), h: round(brush.maxZ - brush.minZ),
    base: brush.minY, z: brush.maxY, material: brush.mat,
  };
}

function extent(rects: Rectangle[]) {
  const x = Math.min(...rects.map(rect => rect.x));
  const y = Math.min(...rects.map(rect => rect.y));
  const w = round(Math.max(...rects.map(rect => rect.x + rect.w)) - x);
  const h = round(Math.max(...rects.map(rect => rect.y + rect.h)) - y);
  return { x, y, w, h };
}

function flight(brushes: Brush[], [id, name, start, from, to]: FlightSource) {
  let end = start;
  while (brushes[end]?.clip) end++;
  const count = end - start;
  if (count < 2 || count % 2) throw new Error(`Expected paired stair collision slices at brush-${start}`);
  // The game uses two finer collision slices for each visible tread.
  const treads = brushes.slice(end, end + count / 2).map((brush, i) => {
    if (!brush.deco) throw new Error(`Missing drawn tread at brush-${end + i}`);
    return rect(brush, end + i);
  });
  const box = extent(treads);
  const a = treads[0], b = treads.at(-1)!;
  const dx = Math.sign(b.x - a.x), dy = Math.sign(b.y - a.y);
  const edge = (sign: number): [number, number] => [box.x + box.w * (1 + sign * dx) / 2, box.y + box.h * (1 + sign * dy) / 2];
  return { id, name, ...box, from, to, low: edge(-1), high: edge(1), treads,
    firstCollisionBrush: start, lastCollisionBrush: end - 1 };
}

function touches(a: Rectangle, b: Rectangle) {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

const planters = new Set([55, 76, 404, 406, 413, 705, 707, 714]);
const benches = new Set([139, 142]);
function kindOfObstacle(r: ReturnType<typeof rect>) {
  if ([758, 759, 760, 775].includes(r.index)) return "perimeter";
  if (r.index >= 761 && r.index <= 774) return "building";
  if (planters.has(r.index)) return "planter";
  if (benches.has(r.index)) return "bench";
  if (r.index >= 122 && r.index <= 127) return "crate";
  if (Math.min(r.w, r.h) <= 0.16) return "rail";
  if (Math.max(r.w, r.h) <= 1.25) return "column";
  return "wall";
}

/** Reads the frozen gameplay survey in exactly the axis frame used by port.mjs. */
export function readFloorSurvey() {
  const { brushes, tSpawns, ctSpawns } = layout;
  const rects = brushes.map(rect);
  const stairs = flights.map(definition => flight(brushes, definition));
  const floors = Array.from(floorKinds, ([index, kind]) => ({
    ...rects[index], kind, name: kind.replace("-", " "),
  }));
  const obstacles = rects.filter(r => {
    const brush = brushes[r.index];
    return !floorKinds.has(r.index) && !brush.backdrop && !brush.clip && (!brush.deco || benches.has(r.index));
  }).map(r => ({ ...r, kind: kindOfObstacle(r) }));
  const context = obstacles.filter(r => r.kind === "perimeter" || r.kind === "building");
  const trees = [128, 131, 449, 750].map(index => {
    const r = rects[index];
    return { id: `tree-${index}`, x: round(r.x + r.w / 2), y: round(r.y + r.h / 2),
      z: round(r.base - 0.28), kind: index === 128 ? "mature" : "young",
      scale: index > 131 ? 0.72 : 1, level: index > 131 ? "street" : "court" };
  });
  const spawns = ([["attacker", tSpawns], ["defender", ctSpawns]] as const).flatMap(([team, points]) =>
    points.map((p, i) => ({ id: `${team}-${i}`, x: p.x, y: -p.z, z: p.y, team })));
  const levels = [
    { id: "court", name: "Sunken court", z: -2 },
    { id: "street", name: "Street level", z: 0 },
    { id: "upper", name: "Upper deck", z: 3.5 },
  ].map(level => {
    const levelFloors = floors.filter(floor => floor.z === level.z);
    const levelStairs = stairs.filter(stair => stair.from === level.id || stair.to === level.id);
    const surfaces = [...levelFloors, ...levelStairs];
    // Floor-height sections retain window sills and parapets; overhead slabs
    // and glazing lintels cannot close a doorway in this view.
    const levelObstacles = obstacles.filter(r =>
      r.z > level.z && (r.base <= level.z || (benches.has(r.index) && round(r.base - level.z) === 0.38)) &&
      surfaces.some(surface => touches(surface, r)));
    return { ...level, floors: levelFloors, stairs: levelStairs, obstacles: levelObstacles,
      trees: trees.filter(tree => tree.level === level.id), spawns: spawns.filter(p => p.z === level.z) };
  });
  return { bounds: extent(context.filter(r => r.kind === "perimeter")), levels, stairs, context, spawns };
}
