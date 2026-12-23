import ClipperLib, { type Path, type Paths } from "clipper-lib";
import type { Edge, Point } from "./geometry.ts";
import { area, bounds, clearsRoute, contains, distance, edges, fitsInside, lerp, makeProp, offset, overlaps,
  polygonCorners, project, rectangle, signedArea, simpleRing } from "./geometry.ts";
import { findRoute } from "./route.ts";
import { hasNotch, hasUsableCorners, regularBlock } from "./garden-shapes.ts";
import type { MetricKit, Walk } from "./garden-types.ts";
import type { Density, GardenStyle, PlazaProp, Region } from "./plan-types.ts";
import { plantingRegion } from "./edging.ts";
import { populateBed } from "./planting.ts";

type Style = Exclude<GardenStyle, "auto" | "promenade">;
type Furnishing = Exclude<Density, "none">;
type Garden = { regions: Region[]; props: PlazaProp[] };
const { Clipper, PolyType, ClipType, JoinType, EndType } = ClipperLib;

/** Use integer millimeters for clipping. All public geometry remains in meters. */
function metricPath(points: Point[]): Path {
  return points.map(([x, y]) => ({ X: Math.round(x * 1000), Y: Math.round(y * 1000) }));
}

/** Clip against the whole site at once so disconnected pieces stay separate. */
function cut(subject: Paths, clip: Paths, operation: ClipperLib.ClipType): Paths {
  const solver = new Clipper();
  solver.StrictlySimple = true;
  solver.AddPaths(subject, PolyType.ptSubject, true);
  solver.AddPaths(clip, PolyType.ptClip, true);
  const result: Paths = [];
  solver.Execute(operation, result);
  return result;
}

/** A small arc tolerance keeps the samples on rounded kerbs within 2 cm. */
function buffer(paths: Paths, meters: number, open = false): Paths {
  const builder = new ClipperLib.ClipperOffset(2, 18);
  builder.AddPaths(paths, meters > 0 ? JoinType.jtRound : JoinType.jtMiter,
    open ? EndType.etOpenRound : EndType.etClosedPolygon);
  const result: Paths = [];
  builder.Execute(result, meters * 1000);
  return result;
}

/** Convert a clipped ring to plan coordinates, removing sub-centimeter fragments. */
function planRing(path: Path): Point[] {
  return polygonCorners(Clipper.CleanPolygon(path, 5).map(({ X, Y }) => [X / 1000, Y / 1000]));
}

/**
 * A single arrival ends at an interior landing. Multiple arrivals converge on
 * the same landing. Union their swept widths before cutting the planting, so
 * overlapping walks never cancel each other or draw competing surfaces.
 */
export function gardenNetwork(boundary: Point[], gates: Point[], width: number) {
  const site = edges(boundary);
  const { min, max } = bounds(boundary);
  const middle = lerp(min, max, .5);
  let landing: Point | undefined;
  let best = -Infinity;
  for (let i = 1; i < 24; i++) for (let j = 1; j < 24; j++) {
    const p: Point = [min[0] + (max[0] - min[0]) * i / 24, min[1] + (max[1] - min[1]) * j / 24];
    if (!contains(p, site)) continue;
    const room = Math.min(...site.map(([a, b]) => distance(p, project(p, a, b).point)));
    // Prefer a junction on the desire lines once there is room to turn.
    const travel = gates.reduce((sum, gate) => sum + distance(p, gate), 0) / gates.length;
    const score = Math.min(room, width * 2) - .45 * distance(p, middle) - (gates.length > 1 ? travel : 0);
    if (room > width / 2 && score > best) {
      best = score;
      landing = p;
    }
  }
  if (!landing) throw Error("No room for a common landing. Try a narrower walk.");
  const walks = gates.map((gate, i) => {
    if (gates.slice(0, i).some(p => distance(p, gate) <= width)) throw Error("Move the entrances farther apart.");
    const path = findRoute(boundary, [gate, landing], width, true);
    if (!path) throw Error(`Cannot connect entrance ${i + 1} at this width. Move it or narrow the walk.`);
    return path;
  });
  const corridor = buffer(walks.map(metricPath), width / 2, true);
  const [ring, ...others] = cut([metricPath(boundary)], corridor, ClipType.ctIntersection).map(planRing);
  if (!ring || others.length || !simpleRing(ring)) throw Error("Could not fit a continuous walk. Move an entrance or reduce the width.");
  return { walks, path: { id: "arrival-walk", role: "garden-path", polygon: ring } };
}

/** Keep the half of a convex cell closer to its own tree group than to its neighbor. */
function bisect(cell: Point[], focus: Point, neighbors: Point[]): Point[] {
  let ring = cell;
  for (const other of neighbors) {
    if (focus === other) continue;
    const mid = lerp(focus, other, .5);
    const dx = other[0] - focus[0], dy = other[1] - focus[1];
    const side = (p: Point) => (p[0] - mid[0]) * dx + (p[1] - mid[1]) * dy;
    const next: Point[] = [];
    for (const [a, b] of edges(ring)) {
      const u = side(a), v = side(b);
      if (u <= 0) next.push(a);
      if (u * v < 0) next.push(lerp(a, b, u / (u - v)));
    }
    ring = next;
  }
  return ring;
}

/**
 * Lay out a regular tree grid or a seeded Voronoi network in the longest
 * frontage's frame. The grid occasionally joins two modules into one grove.
 */
function plantingCells(boundary: Point[], style: Style, random: () => number) {
  const [a, b] = edges(boundary).sort((p, q) => distance(...q) - distance(...p))[0];
  const axis = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const frame = bounds(boundary.map(p => offset([0, 0], -axis, ...p)));
  const { min, width, height } = frame;
  const pitch = Math.max(style === "grove" ? 9 : 12, Math.sqrt(width * height / 96));
  const nx = Math.max(1, Math.round(width / pitch)), ny = Math.max(1, Math.round(height / pitch));
  const w = width / nx, h = height / ny;
  const world = (x: number, y: number) => offset([0, 0], axis, min[0] + x * w, min[1] + y * h);
  const cells: Point[][] = [];
  const centers: Point[] = [];
  // One broad common with narrower groups of trees on both flanks. When
  // crossed by a walk the common becomes a pair of facing lawns.
  if (style === "lawn") {
    const wing = width >= 26 ? Math.min(14, width * .22) / w : 0;
    cells.push([world(wing, 0), world(nx - wing, 0), world(nx - wing, ny), world(wing, ny)]);
    if (wing) for (const i of [0, nx - wing]) for (let j = 0; j < ny; j++) {
      cells.push([world(i, j), world(i + wing, j), world(i + wing, j + 1), world(i, j + 1)]);
    }
    return { cells, axis };
  }
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (style === "grove") {
        const span = i + 1 < nx && random() < .24 ? 2 : 1;
        cells.push([world(i, j), world(i + span, j), world(i + span, j + 1), world(i, j + 1)]);
        i += span - 1;
      } else {
        centers.push(world(i + .1 + .8 * random(), j + .1 + .8 * random()));
      }
    }
  }
  const outline = [world(0, 0), world(nx, 0), world(nx, ny), world(0, ny)];
  for (const center of centers) cells.push(bisect(outline, center, centers));
  return { cells, axis };
}

/** Clear short stubs while allowing a broad edge to follow the walk. */
function shapePlot(piece: Path, style: Style, inset: number, axis: number) {
  const rounding = { grove: 0, lawn: 0, mosaic: .9, islands: 2.6 };
  let bend = rounding[style];
  let core = buffer([piece], -inset - bend);
  while (!core.length && bend > .9) {
    bend = Math.max(.9, bend * .7);
    core = buffer([piece], -inset - bend);
  }
  return core.flatMap(part => {
    const ring = planRing(part);
    if (!simpleRing(ring)) return [];
    if (!bend) {
      const plot = hasUsableCorners(ring) ? ring : regularBlock(ring, axis);
      return plot.length ? [metricPath(plot)] : [];
    }
    // Restoring the radius after the inset rounds tips and eliminates
    // projections that cannot contain even a 1.8 m planting pocket.
    const block = hasNotch(ring) ? regularBlock(ring, axis) : [];
    return buffer([block.length ? metricPath(block) : part], bend);
  });
}

/**
 * The continuous paving between beds is the walking network. Set both
 * neighbors back by half an aisle, opening the corners further for islands.
 * The main walk and site edge each get an uninterrupted clear margin.
 */
function gardenPlots(boundary: Point[], line: Walk | null, radius: number, style: Style, density: Furnishing, random: () => number, path?: Region) {
  const { cells, axis } = plantingCells(boundary, style, random);
  const site = edges(boundary);
  const inset = { sparse: 2, standard: 1.55, dense: 1.3 }[density];
  const field = buffer([metricPath(boundary)], -.5);
  const walk = line && [line.segments[0].a, ...line.segments.map(s => s.b)];
  const excluded = path ? [metricPath(path.polygon)] : walk ? buffer([metricPath(walk)], radius, true) : [];
  const available = excluded.length ? cut(field, excluded, ClipType.ctDifference) : field;
  const plots: Point[][] = [];
  for (const cell of cells) {
    const pieces = cut(available, [metricPath(cell)], ClipType.ctIntersection);
    for (const piece of pieces) {
      for (const shape of shapePlot(piece, style, inset, axis)) {
        const ring = planRing(shape);
        if (area(ring) < 7 || !simpleRing(ring) || !fitsInside(ring, site, inset + .4)) continue;
        if (line && !clearsRoute(ring, line, radius + inset - .08)) continue;
        plots.push(ring);
      }
    }
  }
  return { plots, axis };
}

/** Keep a clear apron around each table group. */
function cafe(polygon: Point[], axis: number, id: string, kit?: MetricKit): PlazaProp[] {
  const size = kit?.cafeTable ?? [1.95, 1.95];
  const local = bounds(polygon.map(p => offset([0, 0], -axis, ...p)));
  const center = offset([0, 0], axis, ...lerp(local.min, local.max, .5));
  const sides = edges(polygon);
  const result = [];
  const nx = Math.min(3, Math.max(1, Math.floor(local.width / 3.3)));
  const ny = Math.min(3, Math.max(1, Math.floor(local.height / 3.3)));
  for (let x = 0; x < nx; x++) for (let y = 0; y < ny; y++) {
    const p = offset(center, axis, (x - (nx - 1) / 2) * 3.4, (y - (ny - 1) / 2) * 3.4);
    const table = makeProp("cafe-table", p, axis, size, id);
    if (fitsInside(table.footprint, sides, .45)) result.push(table);
  }
  return result;
}

/** A flush timber floor. The sheet and construction use the same board courses. */
function deck(polygon: Point[], axis: number, id: string): Region {
  return { id, role: "timber-deck", polygon, pattern: {
    kind: "timber-boards", panel: [3.6, .19], origin: polygon[0], rotationRadians: axis,
    stagger: .5, palette: ["#dab285", "#e6c299", "#cda178"], tile: [3, 2],
    tones: [0, 1, 0, 2, 0, 1], joint: { width: .018, color: "#986744" },
  } };
}

/** Slice a café deck off one end of the lawn, with a continuous flush seam. */
function lawnTerrace(plot: Point[], axis: number, index: number, kit?: MetricKit): Garden {
  const local = bounds(plot.map(p => offset([0, 0], -axis, ...p)));
  const center = offset([0, 0], axis, ...lerp(local.min, local.max, .5));
  const { width, height } = local;
  const id = "lawn-" + index;
  const grass = (polygon: Point[]): Region => ({id, role: "lawn", polygon});
  if (width >= 12 && height >= 5) {
    const depth = Math.min(7, width * .32);
    const x = (index % 2 ? -1 : 1) * (width - depth + 1) / 2;
    const strip = rectangle(offset(center, axis, x, 0), axis, [depth + 1, height + 2]);
    const split = (op: ClipperLib.ClipType) => cut([metricPath(plot)], [metricPath(strip)], op).map(planRing);
    const lawn = split(ClipType.ctDifference), timber = split(ClipType.ctIntersection);
    if (lawn.length === 1 && timber.length === 1 && hasUsableCorners(lawn[0]) && hasUsableCorners(timber[0]) && area(lawn[0]) >= 24) {
      const terrace = deck(timber[0], axis + Math.PI / 2, "deck-" + index);
      const props = cafe(terrace.polygon, axis, terrace.id, kit);
      if (props.length) return {regions: [grass(lawn[0]), terrace], props};
    }
  }
  return {regions: [grass(plot)], props: []};
}

/** Seat people on a planted edge only where a clear aisle remains beyond the seat. */
function seatEdge(bed: Region, site: Edge[], line: Walk | null, radius: number, beds: Region[],
  furniture: PlazaProp[], kit?: MetricKit) {
  const inward = Math.sign(signedArea(bed.polygon));
  const size = kit?.bench ?? [2.4, .62];
  const sides = edges(bed.polygon).sort((p, q) => distance(...q) - distance(...p));
  for (const [a, b] of sides) {
    if (distance(a, b) < size[0] + .35) break;
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const center = lerp(a, b, .5);
    const at = (x: number, y: number) => offset(center, angle, x, -inward * y);
    const seats = bed.role === "lawn" ? Math.min(4, Math.max(1, Math.floor(distance(a, b) / 4.6))) : 1;
    let placed = false;
    for (let i = 0; i < seats; i++) {
      const x = (i - (seats - 1) / 2) * 4.6;
      const approach = rectangle(at(x, 1.23), angle, [size[0] + .3, 2.36]);
      if (!fitsInside(approach, site, .05) || line && !clearsRoute(approach, line, radius) ||
          beds.some(other => overlaps(approach, other.polygon)) ||
          furniture.some(item => overlaps(approach, item.footprint))) continue;
      furniture.push(makeProp("bench", at(x, .48), angle, size, "ground"));
      placed = true;
    }
    if (placed) return;
  }
}

/** Fit interior planting, clear passages, and seating to a parcel with or without a main promenade. */
export function composeGardenBlocks(boundary: Point[], line: Walk | null, radius: number, style: Style,
  density: Furnishing, random: () => number, kit?: MetricKit, path?: Region): Garden {
  const { plots, axis } = gardenPlots(boundary, line, radius, style, density, random, path);
  const site = edges(boundary);
  const props: PlazaProp[] = [], furniture: PlazaProp[] = [];
  const regions: Region[] = [];
  const ranked = plots.toSorted((a, b) => area(b) - area(a));
  const courtCount = style === "lawn" ? 0 : plots.length >= 4 ? Math.ceil(plots.length / 15) : 0;
  const courts = new Set<Point[]>();
  for (const plot of ranked) {
    if (courts.size >= courtCount) break;
    const id = "cafe-" + (courts.size + 1);
    const floor = regularBlock(plot, axis);
    if (area(floor) < 10) continue;
    const [a, b] = floor;
    const alignment = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const group = cafe(floor, alignment, id, kit);
    if (!group.length) continue;
    courts.add(plot);
    regions.push(deck(floor, alignment, id));
    furniture.push(...group);
  }
  const lawnCount = style === "lawn" ? Math.max(1, Math.floor(plots.length / 4)) : Math.floor(plots.length / 6);
  let lawns = 0;
  for (const plot of ranked) {
    if (lawns >= lawnCount || area(plot) < 15) break;
    if (courts.has(plot)) continue;
    courts.add(plot);
    lawns++;
    if (style === "lawn") {
      const terrace = lawnTerrace(plot, axis, lawns, kit);
      regions.push(...terrace.regions);
      furniture.push(...terrace.props);
    } else regions.push({ id: "lawn-" + lawns, role: "lawn", polygon: plot });
  }
  const beds = plots.filter(plot => !courts.has(plot)).map((plot, i) =>
    plantingRegion("grove-" + (i + 1), style, plot, site));
  const obstacles = [...beds, ...regions];
  if (path) obstacles.push(path);
  for (const lawn of regions.filter(r => r.role === "lawn")) {
    seatEdge(lawn, site, line, radius, obstacles, furniture, kit);
  }
  for (const [i, bed] of beds.entries()) {
    const [a, b] = edges(bed.polygon).sort((p, q) => distance(...q) - distance(...p))[0];
    const depth = Math.min(6, Math.max(2, Math.sqrt(area(bed.polygon)) * .7));
    const center = lerp(a, b, .5);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const row = [-1, 1].map(sign => offset(center, angle, distance(a, b) * .38 * sign, Math.sign(signedArea(bed.polygon)) * depth * .5));
    populateBed({ ...bed, depth, treeRows: [row] }, props, random, site, line, radius, density);
    if (density !== "sparse" || i % 2 === 0) seatEdge(bed, site, line, radius, obstacles, furniture, kit);
  }
  return { regions: [...regions, ...beds], props: [...props, ...furniture] };
}
