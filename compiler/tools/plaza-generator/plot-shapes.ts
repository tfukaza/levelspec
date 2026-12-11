import type { Point, Edge } from "./geometry.ts";
import type { PlazaRoute, PlazaProp, Region, Marking, Density, LayoutOptions } from "./plan-types.ts";
import type { stoaMetricKit } from "./metric-kit.ts";
type Kit = typeof stoaMetricKit;
type Line = ReturnType<typeof polyline>;
type PlotContext = {shape:string; site:Edge[]; strips:[Line,number][]; regions:Region[];props:PlazaProp[];metricKit?:Kit};
import { plantingRegion } from "./edging.ts";
import { populateBed } from "./planting.ts";
import {
  area, bounds, clearsRoute, contains, distance, edges, fitsInside, lerp, offset,
  makeProp, overlaps, polyline, project, rectangle, signedArea,
} from "./geometry.ts";

const heading = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const boxesMeet = (a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>) => a.min.every((value, i) => value <= b.max[i] && a.max[i] >= b.min[i]);
const obstacle = (polygon: Point[]) => ({ polygon, box: bounds(polygon), sides: edges(polygon) });

function profile(shape: string, center: Point, angle: number, length: number, depth: number) {
  const x = length / 2, y = depth / 2;
  let points;
  if (shape === "chamfered") {
    // A long clipped face and a short opposing bevel distinguish the
    // working front of the apron from its back edge.
    const lead = Math.min(length * .33, depth * .80);
    const heel = Math.min(length * .13, depth * .27);
    points = [[-x + heel, -y], [x - lead, -y], [x, -y + depth * .53],
      [x, y - heel], [x - heel, y], [-x + lead, y], [-x, y - depth * .53], [-x, -y + heel]];
  } else {
    // Semicircular ends share exact tangent points with the two straight
    // sides. Keep the sagitta of each sampled circular edge under 2 cm.
    const steps = Math.max(6, Math.ceil(Math.PI / (2 * Math.acos(1 - .02 / y))));
    points = [];
    for (const side of [1, -1]) {
      for (let i = 0; i <= steps; i++) {
        const t = (side === 1 ? -Math.PI / 2 : Math.PI / 2) + Math.PI * i / steps;
        points.push([side * (x - y) + y * Math.cos(t), y * Math.sin(t)]);
      }
    }
  }
  return points.map(([px, py]) => offset(center, angle, px, py));
}

function trafficStrips(route: PlazaRoute|null): [Line,number][] {
  if (!route) return [];
  const t = route.treatment;
  if (t.bandLayout === "bridge-landing") return [[polyline(t.bridge!), t.bridgeWidth! / 2], [polyline(t.landing!), t.landingWidth! / 2]];
  return [[polyline(route.centerline), Math.max(route.width, t.decoratedWidth ?? 0) / 2]];
}

function refitCornerBeds({ regions, props, shape, site, strips, route, density, random }: PlotContext & {route:PlazaRoute|null;density:Density;random:()=>number}) {
  let count = 0;
  for (const [i, old] of regions.entries()) {
    if (old.form !== "corner" || old.polygon.length !== 5) continue;
    const [anchor, first, c, d, last] = old.polygon;
    const depth = Math.min(distance(anchor, first), distance(anchor, last));
    if (depth < 1.75) continue;
    // Keep both existing wall faces. The two alternative frontages sit
    // inside the original bed, freeing paving at its exposed corner.
    const polygon = shape === "chamfered" ? [anchor, first, lerp(first, c, .32), lerp(last, d, .32), last] : [anchor];
    if (shape === "rounded") {
      const steps = Math.max(6, Math.ceil(.5 * Math.PI / (2 * Math.acos(1 - .02 / Math.max(distance(anchor, first), distance(anchor, last))))));
      for (let j = 0; j <= steps; j++) {
        const t = j * Math.PI / (2 * steps);
        const curved = (k:number) => anchor[k] + Math.cos(t) * (first[k] - anchor[k]) + Math.sin(t) * (last[k] - anchor[k]);
        polygon.push([curved(0),curved(1)]);
      }
    }
    const oldSides = edges(old.polygon);
    if (polygon.some(p => !contains(p, oldSides) && oldSides.every(([a,b]) => distance(p, project(p, a, b).point) > .0001)) ||
        strips.some(([line, radius]) => !clearsRoute(polygon, line, radius + .12))) continue;
    const bed = { ...plantingRegion(old.id, "corner", polygon, site), plotShape: shape };
    regions[i] = bed;
    // Replant the new footprint before checking the next bed's canopies.
    for (let j = props.length - 1; j >= 0; j--) if (props[j].region === bed.id) props.splice(j, 1);
    populateBed({ ...bed, kind: "corner", depth }, props, random, site, strips[0]?.[0],
      route ? route.width / 2 : 0, density);
    count++;
  }
  return count;
}

// Extend a working bank onto its clear servicing side. The straight back
// edge carries its full row of slots; only the free apron projects or curves.
function workingApron(hosts: Region[], { shape, site, regions, props, strips }: PlotContext) {
  if (!hosts.length) return;
  const axis = heading(hosts[0].polygon[0], hosts[0].polygon[1]);
  const serves = hosts.map(r => r.id);
  const frame = bounds(hosts.flatMap(r => r.polygon).map(([x, y]) => offset([0, 0], -axis, x, y)));
  const center = offset([0, 0], axis, ...lerp(frame.min, frame.max, .5));
  const other = [...regions.filter(r => !serves.includes(r.id)).map(r => r.polygon),
    ...props.filter(p => !serves.includes(p.region)).map(p => p.footprint)];
  const blocked = other.map(obstacle);
  const end = frame.width / 2 + .16;
  const back = -frame.height / 2 - .16;
  for (const projection of [3.2, 2.4, 1.8, 1.25]) {
    const front = frame.height / 2 + projection;
    const rise = projection - .16;
    const reach = Math.min(frame.width * .32, projection * 1.8);
    const points = [[-end, back], [end, back], [end, front - rise]];
    if (shape === "chamfered") {
      points.push([end - reach, front], [-end + reach * .36, front], [-end, front - rise * .52]);
    } else {
      const steps = Math.max(6, Math.ceil(Math.PI / (4 * Math.acos(1 - .02 / Math.max(reach, rise)))));
      for (const side of [1, -1]) {
        for (let i = side === 1 ? 1 : 0; i <= steps; i++) {
          const t = ((side === 1 ? 0 : Math.PI / 2) + i * Math.PI / (2 * steps));
          points.push([side * (end - reach) + reach * Math.cos(t), front - rise + rise * Math.sin(t)]);
        }
      }
    }
    for (const side of [1, -1]) {
      const polygon = points.map(([x,y]) => offset(center, axis, x, side * y));
      const box = bounds(polygon);
      if (!fitsInside(polygon, site, .14) || strips.some(([line, radius]) => !clearsRoute(polygon, line, radius + .18)) ||
          blocked.some(item => boxesMeet(box,item.box) && overlaps(polygon,item.polygon))) continue;
      return { polygon, center: offset(center, axis, 0, side * (back + front) / 2), angle: axis,
        length: 2 * end, depth: front - back, serves };
    }
  }
}

function findGarden({ boundary, site, strips, regions, props, shape }: PlotContext & {boundary:Point[]}) {
  const [a, b] = site.reduce((long, next) => distance(...next) > distance(...long) ? next : long);
  const axis = heading(a, b);
  const frame = bounds(boundary.map(([x, y]) => offset([0, 0], -axis, x, y)));
  const mid = lerp(frame.min, frame.max, .5);
  const obstacles = regions.map(r => obstacle(r.polygon));
  const plantedRegions = new Set(regions.filter(r => r.role === "planting").map(r => r.id));
  for (const prop of props) {
    if (prop.crownDiameter) obstacles.push(obstacle(rectangle(prop.center, 0, [prop.crownDiameter, prop.crownDiameter])));
    else if (!plantedRegions.has(prop.region)) obstacles.push(obstacle(prop.footprint));
  }
  if (!strips.length) {
    // Edge gardens may frame the open gathering floor; preserve its central third.
    obstacles.push(obstacle(rectangle(offset([0, 0], axis, ...mid), axis, [frame.width / 3, frame.height / 3])));
  }
  const pitch = Math.max(.85, Math.max(frame.width, frame.height) / 30);
  const nx = Math.ceil(frame.width / pitch), ny = Math.ceil(frame.height / pitch);
  const candidates = [];
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const x = frame.min[0] + frame.width * (i + .5) / nx;
      const y = frame.min[1] + frame.height * (j + .5) / ny;
      const center = offset([0, 0], axis, x, y);
      if (!contains(center, site) || obstacles.some(item =>
        center.every((n, k) => n >= item.box.min[k] && n <= item.box.max[k]) && contains(center, item.sides))) continue;
      const near = (sides: Edge[]) => Math.min(...sides.map(([a, b]) => distance(center, project(center, a, b).point)));
      const toEdge = near(site);
      const toTraffic = Math.min(...strips.map(([line, radius]) => line.nearest(center).distance - radius));
      if (Math.min(toEdge, toTraffic) < 1.1) continue;
      const room = Math.min(toEdge, toTraffic, ...obstacles.map(item => near(item.sides)));
      // Largest usable room wins; adjacent equal rooms favor the parcel datum.
      const score = room - Math.hypot(x - mid[0], y - mid[1]) * .055;
      candidates.push({ center, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const scale = Math.sqrt(area(boundary));
  const target = Math.min(24, scale * .66);
  for (const factor of [1, .8, .64, .5, .39, .3, .23]) {
    const length = Math.max(4, target * factor);
    const depth = Math.max(2.1, length * .44);
    for (const { center } of candidates) {
      for (const angle of [axis, axis + Math.PI / 2]) {
        const gap = .72;
        const envelope = profile(shape, center, angle, length + 2 * gap, depth + 2 * gap);
        const box = bounds(envelope);
        if (obstacles.some(item => boxesMeet(box, item.box) && overlaps(envelope, item.polygon)) ||
            !fitsInside(envelope, site, .14) || strips.some(([line, radius]) => !clearsRoute(envelope, line, radius + .16))) continue;
        return { center, angle, length, depth, polygon: profile(shape, center, angle, length, depth) };
      }
    }
    if (length === 4) break;
  }
}

// The first edge is the actual joint with the receiving walk. Only the two
// exposed corners are cut back; a free-standing outlined island has no arrival.
function staffLanding({ site, strips, regions, props, shape, metricKit }: PlotContext) {
  const walks = regions.filter(r => r.pattern?.kind === "walk-pavers");
  const fronts = walks.flatMap(walk => edges(walk.polygon).map(([a, b]) => ({
    walk, a, b, span: distance(a, b), outward: -Math.sign(signedArea(walk.polygon)),
  }))).filter(front => front.span >= 5.8).sort((a, b) => b.span - a.span);
  for (const { walk, a, b, span, outward } of fronts) {
    const angle = heading(a, b);
    const depth = 3.5;
    const length = Math.min(8.4, span - .8);
    const half = length / 2;
    for (const fraction of [.5, .25, .75]) {
      const station = Math.max(half + .2, Math.min(span - half - .2, span * fraction));
      const at = (x: number, y: number) => offset(a, angle, station + x, outward * y);
      const corners = [[-half, 0], [half, 0]];
      const bevel = Math.min(1.1, half / 3);
      const steps = shape === "rounded" ? 6 : 1;
      for (const side of [1, -1]) {
        for (let i = 0; i <= steps; i++) {
          const t = (i / steps + (side === 1 ? 0 : 1)) * Math.PI / 2;
          corners.push([side * (half - bevel) + bevel * Math.cos(t), depth - bevel + bevel * Math.sin(t)]);
        }
      }
      const polygon = corners.map(([x, y]) => at(x, y));
      const backOff = corners.map(([x, y]) => at(x, Math.max(.03, y)));
      if (!fitsInside(polygon, site, .14) || overlaps(backOff, walk.polygon) ||
          strips.some(([line, radius]) => !clearsRoute(polygon, line, radius + .55)) ||
          regions.some(r => r !== walk && overlaps(polygon, r.polygon)) ||
          props.some(p => overlaps(polygon, p.footprint))) continue;
      // Keep a 1.4 m arrival clear back into the existing footway and into the seating pocket.
      const access = [[-.70, -.85], [.70, -.85], [.70, 1.02], [-.70, 1.02]].map(([x, y]) => at(x, y));
      if (!fitsInside(rectangle(at(0, -.50), angle, [1.4, .68]), edges(walk.polygon), .015) ||
          props.some(p => overlaps(access, p.footprint))) continue;
      const id = "plot-terrace";
      const table = length >= 7;
      const size:Point = table ? metricKit?.cafeTable ?? [2.05, 2.05] : metricKit?.bench ?? [2.4, .62];
      const item = makeProp(table ? "cafe-table" : "bench", at(0, depth - size[1] / 2 - .28), angle, size, id);
      if (!fitsInside(item.footprint, edges(polygon), .18) || overlaps(access, item.footprint)) continue;
      return {
        region: { id, role: "seating-terrace", plotShape: shape, serves: walk.id, polygon,
          access: [at(-.7, 0), at(.7, 0)], pattern: { ...walk.pattern } },
        item,
      };
    }
  }
}

// Only requested alternatives change existing studies. Fit one principal
// field and, on large parcels, one companion; retain the existing traffic, bays and seats.
export function composePlots({ shape, boundary, route, regions, props, plaza, density, random, wallPaving = false, metricKit }: {shape:string;boundary:Point[];route:PlazaRoute|null;regions:Region[];props:PlazaProp[];plaza:boolean;density:Density;random:()=>number;wallPaving?:boolean;metricKit?:Kit}) {
  if (shape === "site") return 0;
  if (shape !== "chamfered" && shape !== "rounded") throw Error("Choose a plot shape.");
  const site = edges(boundary), strips = trafficStrips(route);
  let count = refitCornerBeds({ regions, props, shape, site, strips, route, density, random });
  if (density === "none") return count;
  const context = { boundary, site, strips, regions, props, shape, metricKit };
  if (plaza) {
    const fit = findGarden(context);
    if (fit) {
      const { center, angle, length, depth, polygon } = fit;
      const bed = { ...plantingRegion("plot-garden", "island", polygon, site), plotShape: shape };
      regions.push(bed);
      const row = [-1, 1].map(side => offset(center, angle, side * (length - depth) / 2, 0));
      populateBed({ ...bed, kind: "island", depth, treeRows: [row] }, props, random, site, strips[0]?.[0],
        route ? route.width / 2 : 0, density);
      count++;
    }
    if (area(boundary) < 540) return count;
  } else {
    const staging = regions.filter(r => r.role === "cargo-staging" || r.role === "service-clearance");
    let fit = workingApron(staging, context);
    if (!fit) {
      for (const bay of regions.filter(r => r.role === "service-bay" && !r.workPad)) {
        fit = workingApron([bay], context);
        if (fit) break;
      }
    }
    if (fit) {
      const { center, angle, length, depth, polygon, serves } = fit;
      regions.push({ id: "plot-inlay", role: "paved-plot", plotShape: shape, polygon, serves,
        pattern: { kind: "plot-paving", surface: "apron-panels", panel: [2, 1],
          rotationRadians: angle, origin: offset(center, angle, -length / 2, -depth / 2) } });
      return count + 1;
    }
  }
  const landing = !wallPaving && staffLanding(context);
  if (landing) {
    regions.push(landing.region);
    props.push(landing.item);
    count++;
  }
  return count;
}
