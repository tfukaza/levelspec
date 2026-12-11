import type { Point, Edge } from "./geometry.ts";
import type { PlazaProp, Density } from "./plan-types.ts";
type Line = ReturnType<typeof polyline>;
export type Bed = {id:string; polygon:Point[]; depth:number; kind?:string; treeRows?:Point[][]; curb:{width:number;runs:number[][]}};
import { perimeterWidth } from "./edging.ts";
import {
  area,
  bounds,
  contains,
  distance,
  edges,
  fitsInside,
  lerp,
  makeProp,
  offset,
  polyline,
  project,
} from "./geometry.ts";

const heading = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const nearestEdge = (p: Point, sides: Edge[]) =>
  sides.reduce((d, [a, b]) => Math.min(d, distance(p, project(p, a, b).point)), Infinity);

// The largest axis-aligned square around p touches a segment at an endpoint or
// where the two coordinate distances agree. This also works at concave curbs.
function squareClearance(p: Point, sides: Edge[]) {
  let closest = Infinity;
  for (const [a, b] of sides) {
    const x = a[0] - p[0],
      y = a[1] - p[1],
      dx = b[0] - a[0],
      dy = b[1] - a[1];
    closest = Math.min(
      closest,
      Math.max(Math.abs(x), Math.abs(y)),
      Math.max(Math.abs(x + dx), Math.abs(y + dy)),
    );
    for (const sign of [-1, 1]) {
      const t = (sign * y - x) / (dx - sign * dy);
      if (t > 0 && t < 1) closest = Math.min(closest, Math.abs(x + t * dx));
    }
  }
  return closest;
}

export function populateBed(bed: Bed, props: PlazaProp[], random: ()=>number, site: Edge[], route: Line|null, walkRadius: number, density: Density, excludedEdges: Edge[] = []) {
  const { polygon, depth, id } = bed;
  if (bed.kind === "groundcover") {
    const [a, b, c, d] = polygon;
    const setback = (edge: Point) => Math.max(bed.curb.width, perimeterWidth - nearestEdge(edge, site));
    const near = setback(lerp(a,b,.5)), far = setback(lerp(c,d,.5));
    const soil = depth - near - far;
    // Very thin borders carry a continuous groundcover finish without discrete plants.
    if (soil < .14) return;
    const fraction = (near + soil/2) / depth;
    const start = lerp(a, d, fraction), end = lerp(b, c, fraction);
    const count = Math.max(1, Math.floor(distance(start, end) / (soil * 1.3)));
    for (let i = 0; i < count; i++) {
      const size = soil * (0.66 + 0.17 * random());
      const prop = makeProp(
          i % 4 === 0 ? "ornamental-grass" : "shrub",
          lerp(start, end, (i + 0.5) / count),
          heading(start, end),
          [size, size],
          id,
        );
      if (fitsInside(prop.footprint,site,perimeterWidth) && fitsInside(prop.footprint,edges(polygon),bed.curb.width)) props.push(prop);
    }
    return;
  }
  const sides = edges(polygon);
  const axis = heading(
    ...sides.reduce((longest, side) => (distance(...side) > distance(...longest) ? side : longest)),
  );
  const local = polygon.map(([x, y]) => offset([0, 0], -axis, x, y));
  const limits = bounds(local),
    perimeter = edges(local);
  const curbSides = bed.curb.runs.flatMap(run => run.slice(1).map((index,i):Edge => [local[run[i]],local[index]]));
  const siteSides = site.map(([a,b]):Edge => [offset([0,0],-axis,...a),offset([0,0],-axis,...b)]);
  const corner = bed.kind === "corner";
  const crowns = props.filter((p) => p.crownDiameter);
  const flank = depth > 2.5 && (bed.kind === "yard-border" || bed.treeRows?.some((row) => row.length > 3));
  const overhang = flank ? Math.min(0.65, depth * 0.16) : 0;
  const candidates: {position:Point;point:Point;soil:number;crown:number;rank:number}[] = [];
  const pitch = Math.max(
    0.24,
    Math.min(0.94, depth * 0.115),
    Math.sqrt((limits.width * limits.height) / 9000),
  );
  const nx = Math.max(1, Math.ceil(limits.width / pitch)),
    ny = Math.max(1, Math.ceil(limits.height / pitch));
  function offer(position: Point) {
    if (!contains(position, perimeter)) return;
    const room = Math.min(squareClearance(position, perimeter) - Math.min(0.05, depth * 0.04),
      squareClearance(position, curbSides) - bed.curb.width - .01,
      squareClearance(position, siteSides) - perimeterWidth - .01);
    if (room < 0.1) return;
    const point = offset([0, 0], axis, ...position);
    const crownRoom = Math.min(
      nearestEdge(point, site) - 0.07,
      nearestEdge(point, sides) + overhang - 0.035,
      ...crowns.map((p) => distance(p.center, point) - p.crownDiameter! / 2 - 0.035),
      route ? route.nearest(point).distance - walkRadius - 0.12 : Infinity,
      nearestEdge(point, excludedEdges) - 0.08,
    );
    candidates.push({ position, point, soil: room, crown: crownRoom, rank: random() });
  }
  for (let y = 0; y < ny; y++)
    for (let x = 0; x < nx; x++) {
      offer([
        limits.min[0] + ((x + 0.22 + random() * 0.56) * limits.width) / nx,
        limits.min[1] + ((y + 0.22 + random() * 0.56) * limits.height) / ny,
      ]);
    }
  for (const row of bed.treeRows ?? []) {
    const run = polyline(row);
    const stations = Math.max(1, Math.ceil(run.length / pitch));
    for (let i = 0; i < stations; i++)
      offer(offset([0, 0], -axis, ...run.at(((i + 0.5) * run.length) / stations).point));
  }

  const drift = random() * Math.PI * 2;
  const groundRatio = corner ? 0.77 : 0.46;
  const crownsInBed:PlazaProp[] = [], underplanting:PlazaProp[] = [];
  let plantedArea = 0;
  function place(role: string, desired: number, minimum: number, anchor?: Point) {
    const isTree = role === "tree";
    let best,
      bestSize = 0,
      bestScore = 0;
    for (const c of candidates) {
      const size = Math.min(
        desired,
        (2 * c.soil) / (isTree ? groundRatio : 1),
        isTree ? 2 * c.crown : Infinity,
      );
      if (size < minimum) continue;
      const cornerBias =
        corner && !plantedArea ? 1 / (1 + (distance(c.position, local[0]) / depth) * 0.72) : 1;
      const stationBias = anchor ? 1 / (1 + distance(c.point, anchor) / depth) : 1;
      const score = size * (0.94 + 0.06 * c.rank) * cornerBias * stationBias;
      if (score > bestScore) {
        best = c;
        bestSize = size;
        bestScore = score;
      }
    }
    if (!best) return false;
    if (role === "understory") {
      const [x, y] = best.position;
      const group = Math.sin(((x + 0.7 * y) / depth) * 1.72 + drift) + 0.35 * Math.cos((y / depth) * 3.2);
      role = group > -0.14 ? "ornamental-grass" : "shrub";
    }
    const root = isTree ? bestSize * groundRatio : bestSize;
    const plant = makeProp(role, best.point, axis, [root, root], id);
    if (isTree) {
      plant.crownDiameter = bestSize;
      if (bed.kind === "yard-border" && bestSize > 2.6) plant.crownForm = "radial";
      plant.canopy = random() < 0.36 ? "light" : "shade";
    }
    if (isTree) crownsInBed.push(plant);
    else underplanting.push(plant);
    const margin = Math.min(0.055, bestSize * 0.035);
    for (const c of candidates) {
      const dx = Math.abs(c.position[0] - best.position[0]),
        dy = Math.abs(c.position[1] - best.position[1]);
      c.soil = Math.min(c.soil, Math.max(dx, dy) - root / 2 - margin);
      // The canopy can shade groundcover. Reserve a legible underplanting edge beyond its crown.
      if (isTree) {
        const crownClearance = Math.hypot(dx, dy) - bestSize / 2;
        c.crown = Math.min(c.crown, crownClearance - 0.1);
        c.soil = Math.min(c.soil, crownClearance + bestSize * 0.1);
      }
    }
    plantedArea += ((Math.PI * bestSize * bestSize) / 4) * (isTree ? 0.96 : role === "shrub" ? 0.72 : 0.61);
    return true;
  }

  const size = Math.min(corner ? 9.2 : 6.8, depth * (corner ? 0.73 : 1.32));
  if (corner) {
    // A small bed needs soil left for the companion crown after its curbs are deducted.
    const primary = Math.min(size, Math.max(0, depth - 2 * (perimeterWidth + bed.curb.width)) * .81);
    for (const factor of [1, 0.61, 0.52]) place("tree", primary * factor, primary * factor * 0.52);
  } else {
    // Give each connected frontage a turn before filling pockets. Otherwise the deepest
    // corner absorbs the entire canopy budget and leaves the long narrow arm bare.
    for (const row of bed.treeRows ?? []) {
      const run = polyline(row);
      const count = Math.max(1, Math.round(run.length / (depth * 3.85)));
      for (let i = 0; i < count; i++) {
        const station = ((i + 0.34 + random() * 0.32) * run.length) / count;
        const target = size * (i % 4 === 1 ? 0.73 : 0.95 + 0.09 * random());
        place("tree", target, target * 0.38, run.at(station).point);
      }
    }
  }
  const coverage = density === "sparse" ? 0.48 : density === "dense" ? 0.77 : 0.67;
  const targetArea = area(polygon) * coverage;
  const understory = Math.min(4.3, depth * (corner ? 0.4 : 0.88));
  for (const scale of [1, 0.67, 0.43, 0.28]) {
    const desired = understory * scale;
    if (desired < 0.28) break;
    for (let i = 0; i < 100 && plantedArea < targetArea; i++) {
      const role = i === 0 && scale === 1 ? "ornamental-grass" : "understory";
      const width = desired * (0.91 + 0.15 * random());
      if (!place(role, width, width * 0.74)) break;
    }
  }
  props.push(...underplanting, ...crownsInBed);
}
