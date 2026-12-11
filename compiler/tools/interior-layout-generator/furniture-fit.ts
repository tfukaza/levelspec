import type { Point, Circle, Edge, Room, RoomFit, Furniture } from "./interior-types.ts";

import { add, distance, dot, left, project, scale, sub } from "./geometry.ts";

export const pad = .09;

export function blocked(context: RoomFit, point: Point, radius: number, clearance = pad) {
  return !context.fits(point, radius) ||
    context.occupied.some(region => distance(point, region.at) < radius + region.r + clearance);
}

export function addObject(context: RoomFit, object: Furniture, circles: Circle[] = []) {
  context.furniture.push({ id: `${context.room.id}-furniture-${context.furniture.length + 1}`, ...object });
  context.occupied.push(...circles);
}

export function wallOpenings(room: Room, [a, b]: Edge, tangent: Point) {
  const normal = left(tangent);
  return room.gates.filter(gate => dot(gate.inward, normal) > .99 &&
    distance(gate.at, project(gate.at, a, b).point) < .012)
    .map(gate => ({ ...gate, station: dot(sub(gate.at, a), tangent) }))
    .sort((first, second) => first.station - second.station);
}

export function clearWallSpans(length: number, openings: {station: number; width: number}[], { scribe, reveal, minimum }: {scribe: number; reveal: number; minimum: number}) {
  const spans = [];
  let start = scribe;
  for (const opening of openings) {
    const end = opening.station - opening.width / 2 - reveal;
    if (end > start) spans.push([start, Math.min(length - scribe, end)]);
    start = Math.max(start, opening.station + opening.width / 2 + reveal);
  }
  spans.push([start, length - scribe]);
  return spans.filter(([a, b]) => b - a >= minimum);
}

export function fittedRuns(points: Point[], canUse: (point: Point) => boolean, closed = false) {
  if (!points.length) return [];
  const available = points.map(canUse);
  const breakAt = closed ? available.indexOf(false) : points.length - 1;
  const length = points.length + (breakAt < 0 ? 1 : 0);
  const groups = [];
  let run = [];
  for (let index = 0; index < length; index++) {
    const i = (index + breakAt + 1) % points.length;
    if (available[i]) run.push(points[i]);
    else if (run.length) { groups.push(run); run = []; }
  }
  if (run.length) groups.push(run);
  return groups.filter(group => group.length > 1);
}

export function stations(path: Point[]) {
  const measures = [0];
  for (const [i, point] of path.slice(1).entries()) measures.push(measures[i] + distance(path[i], point));
  return measures;
}

export function pointOnPath(path: Point[], measures: number[], station: number) {
  const end = measures.findIndex(value => value >= station - 1e-8);
  if (end < 0) return path.at(-1)!;
  if (end === 0) return path[0];
  const start = end - 1;
  const fraction = (station - measures[start]) / (measures[end] - measures[start]);
  return add(path[start], scale(sub(path[end], path[start]), fraction));
}

export function slicePath(path: Point[], measures: number[], lo: number, hi: number) {
  return [pointOnPath(path, measures, lo), ...path.filter((_, i) => measures[i] > lo + 1e-6 && measures[i] < hi - 1e-6),
    pointOnPath(path, measures, hi)];
}
