import { hasBridgeLanding, type GardenContext, type GardenPlanting, type MetricKit, type Walk } from "./garden-types.ts";
import type { Bed } from "./planting.ts";
import type { Density, PlazaProp, PlazaRoute, Region } from "./plan-types.ts";
import type { Point, Edge } from "./geometry.ts";
import { plantingRegion } from "./edging.ts";
import { parallelGardens, terraceGardens } from "./frontage.ts";
import { fitTerracePaving, furnishAprons, furnishLanding, furnishSatelliteApron, hasSideRooms } from "./aprons.ts";
import { populateBed } from "./planting.ts";
import {
  area, bounds, clearsRoute, contains, distance, edges, fitsInside, lerp, makeProp, offset, overlaps,
  polyline, project, rectangle, signedArea, simpleRing, simplify,
} from "./geometry.ts";

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const heading = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const chamfered = (center: Point, angle: number, width: number, depth: number, chamfer: number) => {
  const w = width / 2;
  const d = depth / 2;
  const t = Math.min(chamfer, d * 0.45, w * 0.45);
  return [[-w + t, -d], [w - t, -d], [w, -d + t], [w, d - t],
    [w - t, d], [-w + t, d], [-w, d - t], [-w, -d + t]]
    .map(([x, y]) => offset(center, angle, x, y));
};

function findCourt(site: Edge[], line: Walk, pathWidth: number, context: GardenContext, random: () => number, beds: Bed[]) {
  const longestEdge = [...site].sort(([a, b], [c, d]) => distance(c, d) - distance(a, b))[0];
  const axis = heading(...longestEdge);
  const frontage = clamp(context.scale * 0.38, 5.2, 22);
  const depth = clamp(context.scale * 0.21, 3.1, 12);
  const firstSide = random() < 0.5 ? 1 : -1;
  // Keep gathering space connected to the promenade and clear of the fitted garden beds.
  for (const fraction of [1, 0.81, 0.64]) {
    for (const station of [0.52, 0.36, 0.68, 0.25]) {
      const { point, angle } = line.at(line.length * station);
      const face = Math.abs(Math.cos(angle - axis)) > Math.SQRT1_2 ? axis : axis + Math.PI / 2;
      for (const sign of [firstSide, -firstSide]) {
        const width = frontage * fraction;
        const span = depth * fraction;
        const center = offset(point, angle, 0, sign * (pathWidth / 2 + span * 0.30));
        const polygon = chamfered(center, face, width, span, Math.min(2.5, span * 0.22));
        if (beds.every((bed) => !overlaps(polygon, bed.polygon)) && fitsInside(polygon, site, 0.55) && !clearsRoute(polygon, line, pathWidth / 2 - 0.15)) {
          return { id: "open-court", role: "gathering-court", polygon,
            pattern: { kind: "site-paving", source: "ground" } };
        }
      }
    }
  }
  return null;
}

function cornerForm(vertex: Point, prev: Point, next: Point, context: GardenContext) {
  const lenU = distance(vertex, prev);
  const lenV = distance(vertex, next);
  const u = [(prev[0] - vertex[0]) / lenU, (prev[1] - vertex[1]) / lenU];
  const v = [(next[0] - vertex[0]) / lenV, (next[1] - vertex[1]) / lenV];
  const angle = Math.acos(clamp(u[0] * v[0] + u[1] * v[1], -1, 1));
  if (angle < Math.PI / 3 || angle > Math.PI * 0.76) return [];
  const point = (x: number, y: number): Point => [vertex[0] + u[0] * x + v[0] * y, vertex[1] + u[1] * x + v[1] * y];
  const inset = context.inset / Math.sin(angle);
  const forms = [];
  for (const shrink of [1, 0.82, 0.64]) {
    const x = Math.min(lenU * 0.40, context.depth * 2.11) * shrink;
    const y = Math.min(lenV * 0.40, context.depth * 2.11) * shrink;
    if (Math.min(x, y) - inset < 1.3) continue;
    const cut = Math.min(x, y) * 0.39;
    const polygon = [[inset, inset], [x, inset], [x, y - cut], [x - cut, y], [inset, y]]
      .map(([a, b]) => point(a, b));
    forms.push({ polygon, depth: Math.min(x, y) - inset, kind: "corner",
      treeRows: [[point(inset, (inset + y) * 0.48), point(x, (inset + y) * 0.48)]] });
  }
  return forms;
}

function growEdgeBanks(site: Edge[], inward: number, context: GardenContext, planting: GardenPlanting, line: Walk) {
  for (const [a, b] of [...site].sort(([p, q], [r, s]) => distance(r, s) - distance(p, q))) {
    if (planting.full()) break;
    const length = distance(a, b);
    if (length < 6.2 || [line.at(0).point, line.at(line.length).point].some(gate => distance(gate, project(gate, a, b).point) < .02)) continue;
    const angle = heading(a, b);
    for (const depth of [context.depth * 0.65, context.depth * 0.48]) {
      if (depth < 1.2) continue;
      const land = (x: number) => offset(a, angle, x, inward * (context.inset + depth / 2));
      const count = Math.ceil((length - 1.6) / (length <= 20 ? 0.26 : 0.72));
      const step = (length - 1.6) / count;
      let start = null;
      const spans = [];
      for (let i = 0; i <= count; i++) {
        const x = 0.8 + step * i;
        if (i < count && planting.fits(rectangle(land(x + step / 2), angle, [step, depth]))) {
          start ??= x;
        } else if (start !== null) {
          if (x - start > 2.1) spans.push([start, x]);
          start = null;
        }
      }
      spans.sort(([a, b], [c, d]) => d - c - (b - a));
      for (const [from, to] of spans) {
        const width = Math.min((to - from) * context.edgeCoverage, context.scale * 0.58, 36);
        if (width < 1.95 || planting.full()) continue;
        const at = (from + to) / 2;
        const polygon = chamfered(land(at), angle, width, depth, Math.min(depth * 0.05, 0.18));
        if (!planting.fits(polygon)) continue;
        planting.add({ polygon, depth, kind: "edge",
          treeRows: [[land(at - width * 0.47), land(at + width * 0.47)]] });
      }
    }
  }
}

function growCurvedBanks(site: Edge[], inward: number, context: GardenContext, planting: GardenPlanting) {
  const breakAt = site.reduce((best, [a, b], i) => distance(a, b) > distance(...site[best]) ? i : best, 0);
  // Start on a long edge so a curved run can cross the source ring's first vertex.
  const inOrder = [...site.slice(breakAt), ...site.slice(0, breakAt)];
  const runs: Point[][] = [];
  let run: Point[] = [];
  const finish = () => {
    if (run.length > 4) runs.push(run);
    run = [];
  };
  for (const [a, b] of inOrder) {
    const short = distance(a, b) <= 7;
    const turn = run.length > 1 ? heading(run[run.length - 2], run[run.length - 1]) - heading(a, b) : 0;
    if (!short || Math.cos(turn) < 0.89) finish();
    if (!short) continue;
    if (!run.length) run.push(a);
    run.push(b);
  }
  finish();
  for (const points of runs) {
    const path = polyline(points);
    if (path.length < 8 || distance(points[0], points.at(-1)!) / path.length > 0.991) continue;
    const depth = context.depth * 0.60;
    if (depth < 1.25) continue;
    const sample = (along: number, inset: number) => {
      const { point } = path.at(along);
      const angle = heading(path.at(along - 0.65).point, path.at(along + 0.65).point);
      return offset(point, angle, 0, inward * inset);
    };
    const strip = (centers: number[]) => [
      ...centers.map((along) => sample(along, 0.64)),
      ...centers.slice().reverse().map((along) => sample(along, 0.64 + depth)),
    ];
    const count = Math.ceil(path.length / 1.35);
    const delta = path.length / count;
    let start = null;
    for (let i = 0; i <= count; i++) {
      const along = i * delta;
      if (i < count && planting.fits(strip([along, along + delta]))) {
        start ??= along;
        continue;
      }
      if (start === null) continue;
      const length = along - start;
      if (!planting.full() && length > 5.6) {
        const use = Math.min(length * context.edgeCoverage, context.scale * 0.38, 23);
        const first = start + (length - use) / 2;
        const steps = Math.ceil(use / 1.1);
        const stations = Array.from({ length: steps + 1 }, (_, index) => first + use * index / steps);
        const polygon = strip(stations);
        if (simpleRing(polygon) && planting.fits(polygon)) {
          planting.add({ polygon, depth, kind: "curved-edge",
            treeRows: [stations.map((station) => sample(station, 0.64 + depth / 2))] });
        }
      }
      start = null;
    }
  }
}

function softenCorners(points: Point[], reach: number) {
  const result = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = points.slice(i - 1, i + 2);
    const ab = distance(a, b);
    const bc = distance(b, c);
    if (Math.abs(Math.sin(heading(a, b) - heading(b, c))) < 0.30) { result.push(b); continue; }
    const trim = Math.min(reach, ab * 0.40, bc * 0.40);
    const from = lerp(b, a, trim / ab);
    const to = lerp(b, c, trim / bc);
    for (let j = 0; j <= 8; j++) {
      const t = j / 8;
      result.push(lerp(lerp(from, b, t), lerp(b, to, t), t));
    }
  }
  result.push(points.at(-1)!);
  return result;
}

// Trace the garden in the site edge frame. The two offset edges at a corner
// intersect on the miter, so adjoining strips share a continuous curb.
interface BorderStation { wall: Point; normal: Point; side: Point; depth: number; endWall: boolean }

function traceBorder(site: Edge[], inward: number, line: Walk, pavingWidth: number, context: GardenContext, planting: GardenPlanting) {
  const normal = ([a, b]: Edge): Point => {
    const n = distance(a, b);
    return [inward * (a[1] - b[1]) / n, inward * (b[0] - a[0]) / n];
  };
  const stations: BorderStation[] = [];
  // The planting flanks end square at a short transverse wall holding a gate.
  // Wrapping around that end wall makes a triangular projection into its apron.
  const gates = [line.at(0), line.at(line.length)];
  const endWall = site.map(([a, b]) => distance(a, b) < pavingWidth * 3.5 && gates.some(({ point, angle }) =>
    distance(point, project(point, a, b).point) < 0.05 && Math.abs(Math.cos(heading(a, b) - angle)) < 0.1));
  const miters = site.map((edge, i): Point => {
    const n = normal(edge);
    const previous = normal(site[(i + site.length - 1) % site.length]);
    const divisor = Math.max(0.12, 1 + n[0] * previous[0] + n[1] * previous[1]);
    return [(previous[0] + n[0]) / divisor, (previous[1] + n[1]) / divisor];
  });
  const returns = miters.map((miter, i) => {
    const previous = (i + site.length - 1) % site.length;
    if (endWall[previous]) return normal(site[i]);
    if (endWall[i]) return normal(site[previous]);
    return miter;
  });
  for (let i = 0; i < site.length; i++) {
    const [a, b] = site[i];
    const count = Math.max(1, Math.ceil(distance(a, b) / 0.8));
    const side = normal(site[i]);
    const next = (i + 1) % site.length;
    for (let j = 0; j < count; j++) {
      const fraction = j / count;
      const point = lerp(a, b, fraction);
      const inset = lerp(miters[i], miters[next], fraction);
      const wall: Point = [point[0] + inset[0] * context.inset, point[1] + inset[1] * context.inset];
      const end = j === 0 && returns[i] !== miters[i];
      stations.push({ wall, depth: 0, normal: lerp(returns[i], returns[next], fraction), side: end ? returns[i] : side,
        endWall: endWall[i] });
    }
  }
  const at = (s: BorderStation, inset: number): Point => [s.wall[0] + s.normal[0] * (inset - context.inset), s.wall[1] + s.normal[1] * (inset - context.inset)];
  const depth = context.depth;
  const inset = context.inset;
  const curbOutline = (run: BorderStation[], squareEnds = false, rounded = true) => {
    const outer = simplify(run.map((s) => at(s, inset)), 0.025);
    const innerPoints = run.map((s) => at(s, inset + s.depth));
    if (squareEnds) {
      for (const i of [0, run.length - 1]) {
        const station = run[i];
        const p = at(station, inset);
        innerPoints[i] = [p[0] + station.side[0] * station.depth, p[1] + station.side[1] * station.depth];
      }
    }
    const inner = simplify(innerPoints, 0.13);
    const curb = rounded ? softenCorners(inner, depth * 1.8) : inner;
    return [...outer, ...curb.reverse()];
  };
  // Each side samples its own usable width. Adjacent widths change gradually
  // so that the inside curb stays continuous through a narrowing passage.
  for (const s of stations) {
    const edge = at(s, inset);
    if (!planting.pointFits(edge)) { s.depth = 0; continue; }
    if (planting.pointFits(at(s, inset + depth))) { s.depth = depth; continue; }
    const near = line.nearest(edge);
    const walk = line.at(near.along).angle;
    // Across a gate the bed stops square; only flanks parallel to the walk taper.
    if (Math.abs(Math.cos(walk) * s.side[0] + Math.sin(walk) * s.side[1]) > 0.55) {
      s.depth = 0;
      continue;
    }
    let low = 0;
    let high = depth;
    for (let step = 0; step < 10; step++) {
      const trial = (low + high) / 2;
      if (planting.pointFits(at(s, inset + trial))) low = trial;
      else high = trial;
    }
    s.depth = low >= 0.60 ? low : 0;
  }
  const spans = stations.map((s, i) => {
    const next = stations[(i + 1) % stations.length];
    return !s.endWall && s.depth && next.depth && planting.fits(curbOutline([s, next]));
  });
  const start = Math.max(0, spans.findIndex((valid) => !valid));
  let run: BorderStation[] = [];
  const finish = () => {
    if (run.length > 2) {
      let polygon;
      for (const [squareEnds, rounded] of [[true, true], [false, true], [false, false]]) {
        const candidate = curbOutline(run, squareEnds, rounded);
        if (simpleRing(candidate) && planting.fits(candidate)) {
          polygon = candidate;
          break;
        }
      }
      const centerline = simplify(run.map((s) => at(s, inset + s.depth / 2)), 0.04);
      if (polygon && polyline(centerline).length >= 2) {
        planting.add({ polygon, depth, treeRows: [centerline], kind: "edge" });
      }
    }
    run = [];
  };
  for (let j = 1; j <= stations.length; j++) {
    const i = (start + j) % stations.length;
    if (!spans[i]) { finish(); continue; }
    if (!run.length) run.push(stations[i]);
    run.push(stations[(i + 1) % stations.length]);
  }
  finish();
}

// A straight connector can have only a few decimeters between the paving and
// the site line. Use an actual low groundcover bed of that width on each side.
function plantConnector(site: Edge[], line: Walk, pathWidth: number, beds: Bed[], planting: GardenPlanting) {
  if (line.segments.length !== 1) return;
  const inward = Math.sign(signedArea(site.map(([a]) => a)));
  for (const [a, b] of site) {
    const width = line.nearest(lerp(a, b, 0.5)).distance - pathWidth / 2;
    const length = distance(a, b);
    const angle = heading(a, b);
    if (width < 0.33 || width > 0.78 || length < 2.4 ||
        Math.abs(Math.cos(angle - line.at(0).angle)) < 0.999) continue;
    const depth = width - 0.13;
    const center = offset(lerp(a, b, 0.5), angle, 0, inward * (0.065 + depth / 2));
    const polygon = rectangle(center, angle, [length - 0.32, depth]);
    if (fitsInside(polygon, site, 0.04) && clearsRoute(polygon, line, pathWidth / 2 + 0.042) &&
        beds.every((bed) => !overlaps(bed.polygon, polygon))) {
      planting.add({ polygon, depth, kind: "groundcover", treeRows: [] });
    }
  }
}

function seatingFurniture(polygon: Point[], join: Point[], center: Point, angle: number, outward: number, wide: number, deep: number, bench: Point | undefined) {
  const room = edges(polygon);
  const items: PlazaProp[] = [];
  const add = (role: string, at: number, depth: number, dimensions: Point) => {
    const prop = makeProp(role, offset(center, angle, at, depth * outward), angle, dimensions, "ground");
    if (fitsInside(prop.footprint, room, 0.08) && !overlaps(prop.footprint, join) &&
        items.every((item) => !overlaps(item.footprint, prop.footprint))) items.push(prop);
  };
  const ownEdge = -(deep / 2 - (deep < 2 ? 0.71 : 0.85));
  const benchCount = wide > (bench ? bench[0] / .46 + .08 : 5) ? 2 : 1;
  const seat: Point = bench ?? [Math.min(3.35, wide * .79 / benchCount), deep >= 3 ? .76 : .58];
  for (let i = 0; i < benchCount; i++) {
    add("bench", benchCount === 2 ? wide * (i ? 0.23 : -0.23) : 0, ownEdge, seat);
  }
  if (wide >= 3.7) add("litter-bin", -wide * 0.37, deep * 0.22, [0.48, 0.48]);
  return items;
}

interface SeatingOption { bed: Bed; polygon: Point[]; join: Point[]; furniture: PlazaProp[]; angle: number; location: number; side: number; zone: number; score: number }

function selectTerraces(options: SeatingOption[], count: number) {
  const conflict = options.map((a) => options.map((b) => a.bed === b.bed ||
    overlaps(a.polygon, b.polygon) || overlaps(a.join, b.polygon) || overlaps(b.join, a.polygon)));
  const evaluate = (indices: number[]) => {
    const kit = indices.map((i) => options[i]);
    const served = new Set(kit.map(({ side, zone }) => `${side},${zone}`)).size;
    const sides = new Set(kit.map(({ side }) => side)).size;
    return kit.reduce((total, site) => total + site.score, 0) + served * 2.8 + sides * 3.8;
  };
  // Each step keeps the eight best compatible combinations seen so far.
  let beam: {indices: number[]; score: number}[] = [{ indices: [], score: 0 }];
  for (let step = 0; step < count; step++) {
    const next = new Map<string, (typeof beam)[number]>();
    for (const { indices } of beam) {
      for (let i = 0; i < options.length; i++) {
        if (indices.some((j) => conflict[i][j])) continue;
        const group = [...indices, i].sort((a, b) => a - b);
        const key = group.join(",");
        if (!next.has(key)) next.set(key, { indices: group, score: evaluate(group) });
      }
    }
    if (!next.size) break;
    beam = [...next.values()].sort((a, b) => b.score - a.score).slice(0, 8);
  }
  return beam[0].indices.map((i) => options[i]).sort((a, b) => a.location - b.location);
}

function addSeating(site: Edge[], line: Walk, pathWidth: number, context: GardenContext, beds: Bed[], regions: Region[], props: PlazaProp[]) {
  const opportunities = [];
  for (const bed of beds) {
    const inward = Math.sign(signedArea(bed.polygon));
    for (const [a, b] of edges(bed.polygon)) {
      const frontage = distance(a, b);
      if (frontage < 2.6) continue;
      const angle = heading(a, b);
      if (!context.axes.some((axis) => Math.abs(Math.cos(axis - angle)) > 0.968)) continue;
      const middle = lerp(a, b, 0.5);
      const toward = offset(middle, angle, 0, -inward * 0.5);
      const near = line.nearest(middle);
      if (line.nearest(toward).distance > near.distance - 0.15) continue;
      opportunities.push({ bed, angle, middle, outward: -inward, frontage,
        score: Math.min(8, frontage) - near.distance * 0.20 });
    }
  }
  opportunities.sort((a, b) => b.score - a.score);
  const options: SeatingOption[] = [];
  const clearBeds = (shape: Point[]) => beds.every((bed) => !overlaps(shape, bed.polygon));
  const seatingGoal = Math.min(4, Math.max(1, Math.round(context.scale / 17 * context.seats)));
  for (const { bed, angle, middle, outward, frontage, score } of opportunities) {
    if (options.length >= 24) break;
    const wide = Math.min(frontage * 0.92, 9.5);
    const deep = clamp(context.scale * 0.095, 1.65, 4.6);
    for (const span of [deep, deep * 0.73]) {
      if (span < 1.25) continue;
      const center = offset(middle, angle, 0, outward * (0.065 + span / 2));
      const polygon = chamfered(center, angle, wide, span, Math.min(0.54, span * 0.19));
      if (!fitsInside(polygon, site, 0.25) || !clearsRoute(polygon, line, pathWidth / 2 + 0.18) ||
          !clearBeds(polygon)) continue;
      const access = line.nearest(center);
      if (access.distance > Math.max(9, context.scale * 0.32) ||
          Math.min(access.along, line.length - access.along) < pathWidth * 0.85) continue;
      const join = rectangle(lerp(center, access.point, 0.5), heading(center, access.point),
        [access.distance, clamp(pathWidth * 0.59, 1.2, 3.2)]);
      if (!fitsInside(join, site, 0.18) || !clearBeds(join)) continue;
      const furniture = seatingFurniture(polygon, join, center, angle, outward, wide, span, context.metricKit?.bench);
      if (!furniture.some(({ role }) => role === "bench")) continue;
      const { angle: approach } = line.at(access.along);
      const side = Math.sign(Math.sin(heading(access.point, center) - approach));
      const zone = Math.floor(access.along / line.length * 4);
      options.push({ bed, polygon, join, furniture, angle, location: access.along, side, zone,
        score: score + area(polygon) * 0.085 - access.distance * 0.17 });
      break;
    }
  }
  const selected=selectTerraces(options, seatingGoal);
  return selected.map(({ polygon, angle, join, furniture }, i) => {
    const id = `seating-${i + 1}`;
    props.push(...furniture.map((item) => ({ ...item, region: id })));
    const obstacles=[...regions.map(r=>r.polygon),...selected.filter((_,j)=>j!==i).flatMap(s=>[s.polygon,s.join])];
    const paving=fitTerracePaving(polygon,angle,{site,line,routeClearance:pathWidth/2+.18,
      obstacles,wallClearance:.25,reach:Math.min(4.5,context.scale*.13)},context.metricKit);
    regions.push({ id, role: "seating-terrace", ...paving });
    return { id: `garden-path-${i + 1}`, role: "garden-path", polygon: join, serves: id };
  });
}

function seatGardenEdges(site: Edge[], line: Walk, pathWidth: number, context: GardenContext, beds: Bed[], regions: Region[], links: Region[], props: PlazaProp[]) {
  const desired = Math.min(9, Math.max(3, Math.round(context.scale * 0.13 * context.seats)));
  const seats = props.filter((prop) => prop.role === "bench");
  const choices = [];
  for (const bed of beds) {
    const inward = Math.sign(signedArea(bed.polygon));
    for (const [a, b] of edges(bed.polygon)) {
      const length = distance(a, b);
      if (length < 1.7) continue;
      const angle = heading(a, b);
      if (!context.axes.some((axis) => Math.abs(Math.cos(axis - angle)) > 0.996)) continue;
      const size = context.metricKit?.bench[0] ?? Math.min(3.65, Math.max(1.5, context.scale * 0.077), length * 0.85);
      if (context.metricKit && size > length * 0.85) continue;
      const count = Math.max(1, Math.floor(length / Math.max(5, size * 2.2)));
      for (let i = 0; i < count; i++) {
        const middle = lerp(a, b, (i + 0.5) / count);
        const center = offset(middle, angle, 0, -inward * 0.88);
        const seat = makeProp("bench", center, angle, context.metricKit?.bench ?? [size, size > 2.8 ? .72 : .58], "ground");
        if (!fitsInside(seat.footprint, site, 0.10) || !clearsRoute(seat.footprint, line, pathWidth / 2 + 0.12) ||
            line.nearest(center).distance > line.nearest(middle).distance + 0.18 ||
            beds.some((garden) => overlaps(garden.polygon, seat.footprint)) ||
            links.some((link) => overlaps(link.polygon, seat.footprint)) ||
            props.some((other) => overlaps(other.footprint, seat.footprint))) continue;
        const room = regions.find((region) => region.role === "gathering-court" &&
          fitsInside(seat.footprint, edges(region.polygon), 0.05));
        if (room) seat.region = room.id;
        choices.push(seat);
      }
    }
  }
  while (seats.length < desired && choices.length) {
    const spacing = (seat: PlazaProp) => seats.length ? Math.min(...seats.map((other) => distance(seat.center, other.center))) :
      -line.nearest(seat.center).distance;
    choices.sort((a, b) => spacing(b) - spacing(a));
    const seat = choices.shift()!;
    if (seats.length && spacing(seat) < clamp(context.scale * 0.16, 2.7, 5.5)) break;
    props.push(seat);
    seats.push(seat);
  }
}

function lightEntrances(site: Edge[], line: Walk, pathWidth: number, regions: Region[], props: PlazaProp[]) {
  if (line.length < 16) return;
  for (const along of [2.1, line.length - 2.1]) {
    const { point, angle } = line.at(along);
    const fixtures = [-1, 1].map((side) => makeProp("path-light",
      offset(point, angle, 0, side * (pathWidth / 2 + 0.58)), angle, [0.42, 0.42], "ground"));
    if (fixtures.every(({ footprint }) => fitsInside(footprint, site, 0.14) &&
      clearsRoute(footprint, line, pathWidth / 2 + 0.25) &&
      regions.every((region) => !overlaps(region.polygon, footprint)) &&
      props.every((prop) => !overlaps(prop.footprint, footprint)))) props.push(...fixtures);
  }
}

export function composePlaza(boundary: Point[], line: Walk, pathWidth: number, density: Exclude<Density, "none">, random: () => number, treatment: PlazaRoute["treatment"], metricKit: MetricKit | undefined) {
  const pavingWidth = treatment.bandLayout === "longitudinal" ? Math.max(pathWidth, treatment.decoratedWidth ?? pathWidth) : pathWidth;
  const site = edges(boundary);
  const siteArea = area(boundary);
  const scale = Math.sqrt(siteArea);
  const { width, height } = bounds(boundary);
  const axes = site.filter(([a, b]) => distance(a, b) >= Math.max(4.5, scale * 0.16))
    .map(([a, b]) => heading(a, b));
  const perimeter = site.reduce((sum, [a, b]) => sum + distance(a, b), 0);
  const depthFactor = { sparse: 0.47, standard: 0.62, dense: 0.75 }[density];
  const context = { scale, depth: clamp(siteArea / perimeter * depthFactor, 1.0, 6.8), inset: clamp(scale * 0.0045, 0.13, 0.32), metricKit,
    axes, edgeCoverage: { sparse: 0.85, standard: 0.96, dense: 0.98 }[density],
    seats: { sparse: 0.65, standard: 1, dense: 1.4 }[density] };
  const regions: Region[] = [];
  const beds: Bed[] = [];
  const props: PlazaProp[] = [];
  const margin = Math.min(0.65, pathWidth * 0.12);
  const planting: GardenPlanting = {
    pointFits(point) {
      return contains(point, site) && line.nearest(point).distance > pavingWidth / 2 + margin;
    },
    fits(polygon) {
      return fitsInside(polygon, site, context.inset * 0.75) && clearsRoute(polygon, line, pavingWidth / 2 + margin) &&
        beds.every((bed) => !overlaps(bed.polygon, polygon));
    },
    full() { return beds.length >= 24; },
    add(form) {
      const region = plantingRegion(`planting-${beds.length + 1}`, form.kind, form.polygon, site);
      beds.push({ ...form, ...region });
      regions.push(region);
    },
  };
  const inward = Math.sign(signedArea(boundary));
  if (line.segments.length > 1 || Math.max(width, height) > Math.min(width, height) * 2.5) {
    context.depth = Math.min(context.depth, Math.max(2.05, pathWidth * 0.68));
    const fitted = hasBridgeLanding(treatment) ? terraceGardens(site, treatment, context, planting) :
      !hasSideRooms(site) && parallelGardens(site, line, pavingWidth, context, planting);
    if (!fitted) traceBorder(site, inward, line, pavingWidth, context, planting);
  } else {
    const corners = boundary.map((vertex, i) => {
      const prev = boundary[(i + boundary.length - 1) % boundary.length];
      const next = boundary[(i + 1) % boundary.length];
      if (!contains(lerp(vertex, lerp(prev, next, 0.5), 0.03), site)) return [];
      return cornerForm(vertex, prev, next, context);
    }).filter((forms) => forms.length);
    corners.sort(([a], [b]) => area(b.polygon) - area(a.polygon));
    for (const forms of corners) {
      const form = forms.find(({ polygon }) => planting.fits(polygon));
      if (form) planting.add(form);
    }
    growCurvedBanks(site, inward, context, planting);
    growEdgeBanks(site, inward, context, planting, line);
  }
  plantConnector(site, line, pathWidth, beds, planting);
  const court = findCourt(site, line, pavingWidth, context, random, beds);
  if (court) regions.unshift(court);
  for (const bed of beds) populateBed(bed, props, random, site, line, pavingWidth / 2, density);
  if (hasBridgeLanding(treatment)) {
    furnishLanding(site, line, treatment, beds, props, metricKit?.bench);
    return { regions, props };
  }
  const links = addSeating(site, line, pavingWidth, context, beds, regions, props);
  seatGardenEdges(site, line, pavingWidth, context, beds, regions, links, props);
  furnishAprons(site, line, pavingWidth, context, beds, links, court, props, density);
  const satellite = furnishSatelliteApron(site, line, pavingWidth, context, [...links, ...regions], props, density);
  if (satellite) {
    regions.push(satellite.apron);
    links.push(satellite.access);
  }
  lightEntrances(site, line, pavingWidth, [...links, ...regions], props);
  return { regions: [...links, ...regions], props };
}
