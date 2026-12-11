import type { SurveyParcel, SurveyRoad } from "./parcel-input.ts";
import { type Edge, type Point, contains, distance, edges, epsilon, lerp, polygonCorners } from "./geometry.ts";

type Site = Pick<SurveyParcel, "id" | "placement"> & { walls: Edge[] };
export type ParcelCrossing = { width: number; gates: Point[]; centerline: Point[] };

const delta = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const wallDistance = ([a, b]: Edge, p: Point) => cross(delta(b, a), delta(p, a)) / distance(a, b);

function onWall(wall: Edge, point: Point) {
  const [a, b] = wall;
  const axis = delta(b, a);
  const station = dot(delta(point, a), axis) / distance(a, b);
  return Math.abs(wallDistance(wall, point)) < epsilon &&
    station > -epsilon && station < distance(a, b) + epsilon;
}

function splitStations(path: Point[], sites: Site[]) {
  const stations = [path[0]];
  const owners = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], span = distance(a, b);
    const cuts = [1];
    for (const { walls } of sites) {
      for (const wall of walls) {
        const from = wallDistance(wall, a), to = wallDistance(wall, b);
        if (Math.abs(from - to) <= epsilon) continue;
        const t = from / (from - to);
        if (t * span > epsilon && (1 - t) * span > epsilon && onWall(wall, lerp(a, b, t))) cuts.push(t);
      }
    }
    cuts.sort((a, b) => a - b);
    for (const t of cuts) {
      const next = t === 1 ? b : lerp(a, b, t);
      if (distance(stations.at(-1)!, next) <= epsilon) continue;
      const middle = lerp(stations.at(-1)!, next, .5);
      if (sites.some(({ walls }) => walls.some(wall => onWall(wall, middle)))) {
        throw Error("The road follows a parcel boundary. Cross the boundary at a gate instead.");
      }
      const covering = sites.filter(({ walls }) => contains(middle, walls));
      if (covering.length !== 1) {
        throw Error(`The road crosses ${covering.length ? "overlapping parcels" : "a gap between parcels"} near ${middle.map(v => v.toFixed(2)).join(", ")}.`);
      }
      owners.push(covering[0]);
      stations.push(next);
    }
  }
  return { stations, owners };
}

function sharedWall(before: Site, after: Site, gate: Point) {
  return before.walls.find(a => onWall(a, gate) && after.walls.some(b =>
    b.every(p => Math.abs(wallDistance(a, p)) < epsilon) && onWall(b, gate) &&
    // The opening needs a common edge with room on both sides of the gate.
    [...a, ...b].every(p => distance(p, gate) > epsilon)));
}

function continuation(stations: Point[], index: number, step: number, wall: Edge, width: number) {
  const outside = Math.sign(wallDistance(wall, stations[index + step]));
  const side = distance(...wall);
  const along: Point = [(wall[1][0] - wall[0][0]) / side, (wall[1][1] - wall[0][1]) / side];
  const points = [];
  for (let i = index; stations[i + step]; i += step) {
    const a = stations[i], b = stations[i + step], span = distance(a, b);
    const from = outside * wallDistance(wall, a), to = outside * wallDistance(wall, b);
    if (to <= epsilon) break;
    // On a straight chord the two curb lines are parallel to it. End the
    // extension inside this chord, beyond both cuts, to preserve nearby miters.
    const reach = width / 2 * Math.abs(dot(along, delta(b, a))) / span + .004;
    if (to > reach) {
      const t = from >= reach ? .5 : (1 + (reach - from) / (to - from)) / 2;
      points.push(lerp(a, b, t));
      return points;
    }
    points.push(b);
  }
  throw Error(`The common road needs more continuation beyond the gate at ${stations[index].map(v => v.toFixed(2)).join(", ")} to carry both curbs across.`);
}

/**
 * Split one fitted world-space road into AML floor-local crossings. Each
 * neighbor receives the same original survey on both sides of its seam.
 */
export function splitParcelRoad(parcels: SurveyParcel[], road: SurveyRoad) {
  const { elevation, width, centerline } = road ?? {};
  const sidewalkReach = road?.sidewalkReach ?? 0;
  if (!Number.isFinite(elevation) || !Number.isFinite(width) || width < 2 || width > 12 ||
      !Number.isFinite(sidewalkReach) || sidewalkReach < 0 || sidewalkReach > 8 ||
      !Array.isArray(centerline) || centerline.length < 2 ||
      !centerline.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) ||
      centerline.some((p, i) => i > 0 && distance(p, centerline[i - 1]) <= epsilon)) {
    throw Error("A shared road needs an elevation, a 2–12 m width, and a world XY centerline with distinct consecutive points.");
  }
  const sites = parcels.filter(({ placement }) => Math.abs(placement[2] - elevation) <= epsilon)
    .map(({ id, boundary, placement }) => ({
      id, placement,
      walls: edges(polygonCorners(boundary).map(([x,y]) => [x + placement[0], y + placement[1]])),
    }));
  const { stations, owners } = splitStations(centerline, sites);
  const envelope = width + sidewalkReach * 2;
  const pieces = new Map<string, ParcelCrossing>();
  let start = 0;
  let prefix: Point[] = [];
  for (let end = 1; end <= owners.length; end++) {
    const parcel = owners[start];
    const next = owners[end];
    if (next === parcel) continue;
    if (pieces.has(parcel.id)) throw Error(`The road enters ${parcel.id} more than once. Use a separate floor for each crossing.`);
    const gates = [stations[start], stations[end]];
    if (!gates.every(gate => parcel.walls.some(wall => onWall(wall, gate)))) {
      throw Error(`The road in ${parcel.id} needs boundary gates. Extend the centerline to the parcel edge.`);
    }
    const wall = next && sharedWall(parcel, next, stations[end]);
    if (next && !wall) throw Error(`The road must cross a common edge between ${parcel.id} and ${next.id}.`);
    const suffix = wall ? continuation(stations, end, 1, wall, envelope) : [];
    const local = ([x,y]: Point): Point => [x - parcel.placement[0], y - parcel.placement[1]];
    pieces.set(parcel.id, {
      width,
      gates: gates.map(local),
      centerline: [...prefix, ...stations.slice(start, end + 1), ...suffix].map(local),
    });
    start = end;
    prefix = wall ? continuation(stations, end, -1, wall, envelope).reverse() : [];
  }
  return pieces;
}
