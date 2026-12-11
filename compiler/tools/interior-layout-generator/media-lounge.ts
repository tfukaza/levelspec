import type { RoomFit, Point, Edge, Lining, Gate, Furniture } from "./interior-types.ts";

import { add, distance, dot, left, project, roundedSamples, sampleSegment, scale, segmentDistance, sub, unit } from "./geometry.ts";
import { addObject, blocked, fittedRuns, pointOnPath, slicePath, stations } from "./furniture-fit.ts";

const depth = .64;
const radius = depth / 2;

function mediaSpine(lining: Lining | undefined) {
  if (!lining) return null;
  const offset = radius + .025;
  const corners = lining.corners.map(({ a, b, center, radius, turn }) => {
    const adjusted = Math.max(.001, radius - offset * turn);
    const moved = (point: Point) => add(center, scale(sub(point, center), adjusted / radius));
    return { a: moved(a), b: moved(b), center, radius: adjusted, turn };
  });
  return roundedSamples(corners);
}

function openingClearance(point: Point, gates: Gate[]) {
  return gates.every(gate => {
    const tangent = left(gate.inward);
    const a = add(gate.at, scale(tangent, -gate.width / 2));
    const b = add(gate.at, scale(tangent, gate.width / 2));
    return distance(point, project(point, a, b).point) >= .90;
  });
}

function straightSpans(path: Point[], measures: number[]) {
  const spans = [];
  let first = 0;
  let direction = unit(path[0], path[1]);
  for (let i = 1; i < path.length - 1; i++) {
    const next = unit(path[i], path[i + 1]);
    if (dot(next, direction) > .9999) continue;
    spans.push([measures[first], measures[i]]);
    direction = next;
    first = i;
  }
  spans.push([measures[first], measures.at(-1)!]);
  return spans;
}

function bends(path: Point[], length: number) {
  return length > distance(path[0], path.at(-1)!) + .08;
}

function arrangements(path: Point[], entry: Gate | undefined, facing: number) {
  const measures = stations(path), total = measures.at(-1)!;
  return straightSpans(path, measures).filter(([a, b]) => b - a >= 1.53).flatMap(([a, b]) => {
    const length = Math.min(2.62, b - a - .08);
    return [.5, .25, .75].flatMap(fraction => {
      const from = a + .04 + (b - a - .08 - length) * fraction;
      const to = from + length;
      const seatLength = Math.min(4.8, from);
      const displayLength = Math.min(6.4, total - to);
      const bench = seatLength >= 1.35 ? slicePath(path, measures, from - seatLength, from) : null;
      const shelves = displayLength >= 1.12 ? slicePath(path, measures, to, to + displayLength) : null;
      if (!bench && !shelves) return [];
      const console = slicePath(path, measures, from, to);
      const inward = scale(left(unit(console[0], console.at(-1)!)), facing);
      const endOppositeEntry = entry ? -dot(inward, entry.inward) : 0;
      const score = (bench && shelves ? 40 : 0) + 1.4 * (bench ? seatLength : 0) +
        (shelves ? displayLength : 0) + 2 * length + 3 * endOppositeEntry +
        (bench && bends(bench, seatLength) ? 3 : 0) + (shelves && bends(shelves, displayLength) ? 2 : 0);
      return [{ bench, console, shelves, displayLength, seatLength, length, score, facing }];
    });
  });
}

function addRun(context: RoomFit, kind: string, path: Point[], details: Partial<Furniture> = {}) {
  addObject(context, { kind, path, width: depth, ...details }, path.map(at => ({ at, r: radius })));
}

function loungeTable(context: RoomFit, bench: Point[], normalSign: number) {
  const length = 1.28, width = .54, radius = width / 2;
  const measures = stations(bench);
  const total = measures.at(-1)!;
  for (const fraction of [.50, .32, .68]) {
    const center = pointOnPath(bench, measures, total * fraction);
    const tangent = unit(pointOnPath(bench, measures, total * fraction - .28),
      pointOnPath(bench, measures, total * fraction + .28));
    const position = add(center, scale(left(tangent), 1.05 * normalSign));
    const reach = length / 2 - radius;
    const spine: Edge = [add(position, scale(tangent, -reach)), add(position, scale(tangent, reach))];
    if (!context.fits(position, radius) || context.sides.some(side => segmentDistance(...side, ...spine) < radius + .03)) continue;
    if (context.occupied.some(region => distance(region.at, project(region.at, ...spine).point) < region.r + radius + .14)) continue;
    addObject(context, { kind: "media-table", at: position, tangent, length, width },
      sampleSegment(...spine, .09).map(at => ({ at, r: radius })));
    return;
  }
}

export function arrangeMediaLounge(context: RoomFit, lining: Lining | undefined) {
  const spine = mediaSpine(lining);
  if (!spine) return;
  const usable = (point: Point) => !blocked(context, point, radius) && openingClearance(point, context.room.gates);
  const entry = context.room.gates.find(gate => gate.kind === "door" && !gate.internal);
  const runs = fittedRuns(spine, usable, true);
  const best = runs.flatMap(run => [
    ...arrangements(run, entry, 1),
    ...arrangements([...run].reverse(), entry, -1),
  ]).sort((a, b) => b.score - a.score)[0];
  if (!best) return;
  const { bench, console, shelves, displayLength, seatLength, length, facing } = best;
  if (bench) addRun(context, "media-banquette", bench, { seats: Math.max(2, Math.floor(seatLength / .64)) });
  addRun(context, "media-console", console, { screens: Math.max(2, Math.floor(length / .62)) });
  if (shelves) {
    if (displayLength >= 3.20) {
      const measures = stations(shelves), seam = displayLength - .95;
      addRun(context, "media-shelves", slicePath(shelves, measures, 0, seam));
      addRun(context, "listening-perch", slicePath(shelves, measures, seam, displayLength), { seats: 1 });
    } else addRun(context, "media-shelves", shelves);
  }
  if (bench) loungeTable(context, bench, facing);
}
