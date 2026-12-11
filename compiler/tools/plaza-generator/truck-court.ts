import type { Point, Edge, polyline } from "./geometry.ts";
import type { PlazaProp, Region, Marking, Density, Decal, FloorPattern } from "./plan-types.ts";
type Line = ReturnType<typeof polyline>;

type Vehicle = {role:string; size:Point; turnRadius:number};
type Court = {rigs:Pick<Vehicle,"role"|"size">[];rows:number[];stallLength:number;half:number;workStart:number;
  minY:number;maxY:number;end:number;straightLead?:number;compact?:boolean};
type Fit = NonNullable<ReturnType<typeof fitAlong>>;
type TruckRegion = Region & {side:number;rotationRadians:number;mouth?:Point[];openings:Point[][];centerlineRange:Point;
  serviceClass:string;aisle:Point[];entryApron:Point[];exitApron:Point[];handlingAisle?:Point[];workZone?:Point[];
  stalls:{id:string;code:string;polygon:Point[];vehicleRole:string;occupied:boolean}[]};

import { bounds, edges, fitsInside, lerp, makeProp, offset, overlaps, rectangle, segmentDistance } from "./geometry.ts";

const articulated:Vehicle = { role: "articulated-truck", size: [16.5, 2.55], turnRadius: 13 };
const rigid:Vehicle = { role: "rigid-truck", size: [10, 2.5], turnRadius: 9 };
const stallWidth = 3.7;

// Follow a pair of tangent, opposite circular arcs from the travel lane to
// each parallel stall. Bound the complete rigid vehicle box at each station
// with a margin for interpolation. This is a plan fit, not a trailer dynamics model.
function accessSweep(vehicle: Vehicle, from: number, to: number, stallLength: number) {
  const dy = Math.abs(to - from), sign = Math.sign(to - from);
  const r = vehicle.turnRadius;
  const turn = Math.acos(1 - dy / (2 * r));
  const run = 2 * r * Math.sin(turn);
  const samples = Math.ceil(turn / (Math.PI / 72));
  const footprints = [];
  for (let i = 0; i <= samples; i++) {
    const t = turn * i / samples;
    const x = r * Math.sin(t), y = r * (1 - Math.cos(t));
    for (const [along, across] of [[x, y], [run - x, dy - y]]) {
      const center:Point = [along - run - stallLength / 2, from + sign * across];
      footprints.push(rectangle(center, sign * t, [vehicle.size[0]+.20,vehicle.size[1]+.20]));
    }
  }
  return footprints;
}

function courtTemplate(width: number, mode: string, vehicle: Vehicle, count: number) {
  const parking = mode === "parking";
  const half = width / 2;
  const stallLength = vehicle.size[0] + 2.6;
  const firstRow = half + (parking ? 3.55 : .95) + stallWidth / 2;
  const rows = parking
    ? Array.from({ length: count }, (_, i) => firstRow + i * (stallWidth + .35))
    : [firstRow, -firstRow];
  const rigs = rows.map((_, i) => parking && i > 0 ? rigid : vehicle);
  const neighbors = rows.map((y, i) => rectangle([0, y], 0, rigs[i].size));
  const sweeps = [];
  for (const [i, y] of rows.entries()) {
    const path = accessSweep(rigs[i], Math.sign(y) * Math.max(0, half - 1.58), y, rigs[i].size[0] + 2.6);
    // Settle into the stall heading before the trailer passes an occupied
    // neighboring berth. Its tail can sweep well beyond the parallel lines.
    let clearPath;
    for (const lead of [0, 1.5, 3.0, 4.5]) {
      const shifted = lead ? path.map(poly => poly.map(([x, y]):Point => [x - lead, y])) : path;
      if (neighbors.every((box, j) => j === i || shifted.every(pose => !overlaps(pose, box)))) {
        clearPath = shifted;
        break;
      }
    }
    if (!clearPath) return null;
    sweeps.push(...clearPath);
  }
  const corners = sweeps.flat();
  const envelope = bounds(corners);
  if (parking && envelope.min[1] < -half) return null;
  // The straight road continues on either end. Only the part of a turning
  // vehicle that leaves that road needs additional apron paving.
  const projecting = corners.filter(p => Math.abs(p[1]) >= half - .15);
  for (const poly of sweeps) for (const [a,b] of edges(poly)) {
    for (const rail of [half - .15, -half + .15]) {
      if ((a[1] - rail) * (b[1] - rail) < 0)
        projecting.push(lerp(a, b, (rail - a[1]) / (b[1] - a[1])));
    }
  }
  const end = Math.ceil(Math.max(...projecting.map(p => Math.abs(p[0]))) + .32);
  const outerStall = rows[0] + stallWidth / 2;
  const workStart = outerStall + 3.9;
  const maxY = parking ? Math.ceil(envelope.max[1] + .5) : Math.max(workStart + 3.5, envelope.max[1] + .5);
  const minY = parking ? half - .22 : Math.min(-outerStall - 1.35, envelope.min[1] - .5);
  return { rigs, rows, stallLength, half, workStart, minY, maxY, end,
    straightLead: Math.max(0, -envelope.min[0] - end) };
}

function fitAlong(site: Edge[], line: Line, width: number, spec: Court) {
  const { end, minY, maxY } = spec;
  let best;
  for (const segment of line.segments) {
    const { a, b, span, start } = segment;
    // The truck's back can still be in the road beyond the start of the
    // apron. Reserve that straight run where the route turns at either end.
    const firstGap = segment === line.segments[0] ? 1.65 : Math.max(1.65, spec.straightLead ?? 0);
    const lastGap = segment === line.segments.at(-1) ? 1.65 : Math.max(1.65, spec.straightLead ?? 0);
    if (span < 2 * end + firstGap + lastGap) continue;
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const spare = span - 2 * end - firstGap - lastGap;
    const steps = Math.max(1, Math.ceil(spare / 1.25));
    for (let i = 0; i <= steps; i++) {
      const station = end + firstGap + spare * i / steps;
      const origin = offset(a, angle, station, 0);
      for (const side of [1, -1]) {
        const center = offset(origin, angle, 0, side * (minY + maxY) / 2);
        const polygon = rectangle(center, angle, [2 * end, maxY - minY]);
        if (!fitsInside(polygon, site, .55)) continue;
        const outline = edges(polygon);
        if (line.segments.some(s => s !== segment &&
            outline.some(([p, q]) => segmentDistance(p, q, s.a, s.b) < width / 2 + .12))) continue;
        const remaining = Math.min(...outline.flatMap(([p,q]) => site.map(([c,d]) => segmentDistance(p,q,c,d))));
        const score = Math.min(remaining, 5) - Math.abs(station - span / 2) * .04;
        if (!best || score > best.score) best = { origin, angle, side, polygon, station: start + station, score };
      }
    }
  }
  return best;
}

function furnish(fit: Fit, spec: Court, mode: string, density: string) {
  const { origin, angle, side, polygon, station } = fit;
  const { rigs, rows, half, minY, maxY, end, stallLength, workStart, compact } = spec;
  const parking = mode === "parking";
  const id = parking ? "truck-parking" : "offloading-apron";
  const point = (x: number, y: number) => offset(origin, angle, x, side * y);
  const patch = (x0: number, x1: number, y0: number, y1: number) =>
    rectangle(point((x0 + x1) / 2, (y0 + y1) / 2), angle, [x1 - x0, y1 - y0]);
  const mouth = [point(-end, half), point(end, half)];
  const openings = parking ? [mouth] : [-end, end].map(x => [point(x, -half), point(x, half)]);
  const outerEdges = [[point(-end, half), point(-end, maxY), point(end, maxY), point(end, half)]];
  if (!parking) outerEdges.push([point(-end, -half), point(-end, minY), point(end, minY), point(end, -half)]);
  const x0 = -stallLength / 2, x1 = stallLength / 2;
  const region: TruckRegion = {
    id, role: id, polygon, side, rotationRadians: angle, ...(parking && {mouth}), openings, outerEdges,
    surface: { asset: "terminal-concrete", panel: compact ? [2,2] : [4,4],
      origin: polygon[0], rotationRadians: angle },
    centerlineRange: [station - end, station + end],
    serviceClass: compact ? "forklift-transfer" : "heavy-vehicle",
    aisle: parking ? patch(-end, end, half, rows[0] - stallWidth / 2) : patch(-end, end, -half, half),
    entryApron: patch(-end, x0, parking ? half : minY, maxY),
    exitApron: patch(x1, end, parking ? half : minY, maxY), stalls: [],
  };
  const props:PlazaProp[] = [], markings:Marking[] = [], decals:Decal[] = [];
  for (const [i, y] of rows.entries()) {
    const occupied = i === 0 || density === "dense" || (i === 2 && density === "standard");
    const parked = rigs[i];
    const center = point(0, y);
    const stallEnd = (parked.size[0] + (compact ? .9 : 2.6)) / 2;
    const breadth = compact ? 2.1 : stallWidth;
    const stallId = id + "-" + (i + 1);
    const code = (parking ? "P" : "U") + (i + 1);
    region.stalls.push({ id: stallId, code, polygon: patch(-stallEnd, stallEnd, y - breadth / 2, y + breadth / 2),
      vehicleRole: parked.role, occupied });
    if (occupied) props.push({ ...makeProp(parked.role, center, angle, parked.size, id), stall: stallId });
    for (const edge of [-1, 1]) {
      const cross = y + edge * breadth / 2;
      markings.push({ role: "truck-stall-line", owner: id, width: .105, points: [point(-stallEnd, cross), point(stallEnd, cross)] });
    }
    const tag = point(occupied ? stallEnd + (compact ? .7 : -.65) : 0, y);
    decals.push({ asset: "bay-number", owner: id, center: tag, rotationRadians: angle, size: [1.24, .76], label: code });
  }
  if (!parking) {
    region.handlingAisle = patch(x0, x1, compact ? half : workStart - 3.9, workStart);
    region.workZone = patch(x0, x1, workStart, maxY);
    const serviceY = (workStart + maxY) / 2;
    if (!compact) {
      const center = point(x0 + 2.3, serviceY);
      props.push(makeProp("forklift", center, angle, [3.35, 1.6], id));
      decals.push({ asset: "storage-corners", owner: id, center, rotationRadians: angle, size: [3.71,1.96] });
      decals.push({ asset: "clearance-hatch", owner: id, center: point(-.25, workStart + .46),
        rotationRadians: angle, size: [Math.min(4.0, stallLength - 8), .75] });
    }
    const columns = density === "sparse" ? 1 : 2;
    for (let i = 0; i < columns; i++) for (const dy of compact ? [0] : [-.76,.76]) {
      const center = point(x1 - 1.15 - i * 1.7, serviceY + dy);
      props.push(makeProp("pallets", center, angle, [1.2,1], id));
    }
    markings.push({role: "transfer-edge", owner: id, width: .105, points: [
      point(x0, workStart), point(x0, maxY - .18), point(x1, maxY - .18), point(x1, workStart)] });
  }
  return { region, props, markings, decals };
}

export function fitTruckCourt(boundary: Point[], line: Line, width: number, mode: string, density: string) {
  if (!line || (mode !== "parking" && mode !== "offloading")) return null;
  const site = edges(boundary);
  for (const vehicle of width >= 3.4 ? [articulated, rigid] : []) {
    const counts = mode === "parking" ? [3, 2] : [2];
    for (const count of counts) {
      const spec = courtTemplate(width, mode, vehicle, count);
      if (!spec) continue;
      const fit = fitAlong(site, line, width, spec);
      if (fit) return furnish(fit, spec, mode, density);
    }
  }
  if (mode === "offloading" && width >= 2.8) {
    const half = width / 2;
    const truck:Pick<Vehicle,"role"|"size"> = {role: "forklift", size: [3.35,1.6]};
    // A small transfer floor for pallet handling in a connector-fed court.
    // Keep the forklift standing bay on the opposite side from the receiving
    // strip, leaving a full-width approach to the stock.
    const spec = { compact: true, half, end: 4.25, stallLength: 5.5,
      rigs: [truck], rows: [-half - 1.45], minY: -half - 2.8, maxY: half + 4.85, workStart: half + 2.7 };
    const fit = fitAlong(site, line, width, spec);
    if (fit) return furnish(fit, spec, mode, density);
  }
  return null;
}
