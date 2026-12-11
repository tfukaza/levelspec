import type { readFloorSurvey } from "./floor-survey.ts";
import { edges, type Point, type Edge } from "../../compiler/tools/plaza-generator/geometry.ts";
type Survey = ReturnType<typeof readFloorSurvey>;
type Floor = Survey["levels"][number]["floors"][number];

// These groups follow the architectural use of the surveyed AML floor brushes.
// In particular, the lower hall and its east passage overlap by one metre.
const groups: [string, number[]][] = [
  ['west-court', [5]],
  ['lower-hall-and-passages', [0, 1, 2, 3, 4]],
  ['east-colonnade', [6, 160, 461]],
  ['north-freight-yard', [156]],
  ['north-hall-approach', [157]],
  ['north-court-landing', [158, 159]],
  ['south-freight-yard', [457]],
  ['south-hall-approach', [458]],
  ['south-court-landing', [459, 460]],
  ['upper-hall-and-balconies', [63, 64, 393, 694]],
  ['footbridge', [65]],
  ['east-terrace', [66]],
];

const sorted = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);

// Split only at real brush edges. Adjacent occupied cells cancel their shared
// edges, leaving a counterclockwise outline of the exact coplanar union.
function footprint(id: string, floors: Floor[]) {
  const xs = sorted(floors.flatMap(f => [f.x, f.x + f.w]));
  const ys = sorted(floors.flatMap(f => [f.y, f.y + f.h]));
  const perimeter = new Map<string, Edge>();
  for (let i = 1; i < xs.length; i++) {
    for (let j = 1; j < ys.length; j++) {
      const [x, right, y, top] = [xs[i - 1], xs[i], ys[j - 1], ys[j]];
      if (!floors.some(f => x >= f.x && right <= f.x + f.w && y >= f.y && top <= f.y + f.h)) continue;
      for (const [a, b] of edges([[x, y], [right, y], [right, top], [x, top]])) {
        if (!perimeter.delete(`${b}/${a}`)) perimeter.set(`${a}/${b}`, [a, b]);
      }
    }
  }
  const next = new Map([...perimeter.values()].map(([a, b]) => [String(a), b]));
  const start = perimeter.values().next().value?.[0];
  if (!start || next.size !== perimeter.size) throw Error(`${id} needs a single simple floor boundary`);
  const ring: Point[] = [];
  let vertex: Point | undefined = start;
  do {
    ring.push(vertex);
    const key = String(vertex);
    vertex = next.get(key);
    next.delete(key);
    if (!vertex) throw Error(`Open boundary in ${id}`);
  } while (String(vertex) !== String(start));
  if (next.size) throw Error(`Hole or disconnected brushes in ${id}`);
  return ring.filter(([x, y], i) => {
    const prev = ring[(i + ring.length - 1) % ring.length], after = ring[(i + 1) % ring.length];
    return !(prev[0] === x && after[0] === x || prev[1] === y && after[1] === y);
  });
}

// A common floor edge can be partly walled. This is placement information
// for leaving a joint continuous, independent of door or navigation data.
function sharedEdges(a: Point[], b: Point[]) {
  const result = [];
  for (const [p, q] of edges(a)) {
    const fixed = p[0] === q[0] ? 0 : 1, along = 1 - fixed;
    for (const [r, s] of edges(b)) {
      if (r[fixed] !== p[fixed] || s[fixed] !== p[fixed]) continue;
      const lo = Math.max(Math.min(p[along], q[along]), Math.min(r[along], s[along]));
      const hi = Math.min(Math.max(p[along], q[along]), Math.max(r[along], s[along]));
      if (lo < hi) result.push(fixed === 0 ? [[p[0], lo], [p[0], hi]] : [[lo, p[1]], [hi, p[1]]]);
    }
  }
  return result;
}

export function floorParcelManifest(survey: Survey) {
  const byBrush = new Map(survey.levels.flatMap(level =>
    level.floors.map(floor => [floor.index, {level, floor}] as const)));
  const outlines: Point[][] = [];
  const parcels = groups.map(([id, indices]) => {
    const sources = indices.map(index => {
      const entry = byBrush.get(index);
      if (!entry) throw Error(`${id}: missing or reused brush-${index}`);
      byBrush.delete(index);
      return entry;
    });
    const level = sources[0].level;
    if (sources.some(source => source.level !== level)) throw Error(`Mixed floor levels in ${id}`);
    const ring = footprint(id, sources.map(source => source.floor));
    const x = Math.min(...ring.map(p => p[0])), y = Math.min(...ring.map(p => p[1]));
    outlines.push(ring);
    return {
      id, level: level.id, sourceBrushes: sources.map(source => source.floor.id),
      placement: [x, y, level.z] as [number, number, number],
      boundary: ring.map((p): Point => [p[0] - x, p[1] - y]),
    };
  });
  if (byBrush.size) throw Error(`Unassigned floor brushes: ${[...byBrush.keys()].join(', ')}`);
  const sharedFloorEdges = [];
  for (const [i, a] of parcels.entries()) {
    for (let j = i + 1; j < parcels.length; j++) {
      const b = parcels[j];
      if (a.level !== b.level) continue;
      for (const segment of sharedEdges(outlines[i], outlines[j])) {
        sharedFloorEdges.push({parcels: [a.id, b.id], segment});
      }
    }
  }
  return {
    version: 1, frame: {unit: 'meter', up: 'Z', axes: 'AML XY', boundary: 'parcel-local', sharedFloorEdges: 'world XY'},
    pavingDatum: {worldOrigin: [0, 0], rotationRadians: 0},
    parcels, sharedFloorEdges,
  };
}
