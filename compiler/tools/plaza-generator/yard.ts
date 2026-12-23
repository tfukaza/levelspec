import type { Point, Edge, polyline } from "./geometry.ts";
import type { PlazaRoute, PlazaProp, Region, Marking, Density, LayoutOptions } from "./plan-types.ts";
import type { stoaMetricKit } from "./metric-kit.ts";
type Kit = typeof stoaMetricKit;
type Line = ReturnType<typeof polyline>;
import type { fitTruckCourt } from "./truck-court.ts";
type Equipment = {role:string;dimensions:Point};
type Bay = {center:Point;angle:number;side:number;dimensions:Point;polygon:Point[];equipment?:Equipment[];along?:number};
type BayFixture = {region:Region;props:PlazaProp[];markings:(Marking & {width:number;points:Point[]})[]};
type FitOptions = Parameters<typeof fitFloorEdge>[2] & {line:Line};

import { regionCurb } from "./edging.ts";
import { fitFloorEdge } from "./floor-edge.ts";
import { staffWalks } from "./staff-walk.ts";
import { stagingRegions, warehouseDocks } from "./staging.ts";
import {
  clearsRoute,
  distance,
  edges,
  fitsInside,
  lerp,
  makeProp,
  offset,
  overlaps,
  project,
  rectangle,
  segmentDistance,
  simplify,
  signedArea,
} from "./geometry.ts";

const equipmentPrograms:Record<string,Equipment[]> = {
  utilities: [
    { role: "cooling-unit", dimensions: [2.65, 1.72] },
    { role: "pump-skid", dimensions: [1.80, 1.12] },
  ],
  workshop: [
    { role: "lathe", dimensions: [2.48, 1.08] },
    { role: "tool-bench", dimensions: [1.88, 0.68] },
  ],
};

const freightContainer:Equipment = { role: "freight-container", dimensions: [6.058, 2.438] };
const reachStacker:Equipment = { role: "reach-stacker", dimensions: [7.2, 3.1] };
const forklift:Equipment = { role: "forklift", dimensions: [3.35, 1.6] };

const equipmentGap = 0.62;
const equipmentRear = 0.46;
const equipmentFront = 1.1;
const equipmentSide = 0.48;

function equipmentSpan(program: Equipment[]) {
  return program.reduce((span, item) => span + item.dimensions[0], equipmentGap * (program.length - 1));
}

function equipmentFits(program: Equipment[], [width, depth]: Point) {
  return width >= equipmentSpan(program) + 2 * equipmentSide &&
    depth >= Math.max(...program.map(({ dimensions }) => dimensions[1])) + equipmentRear + equipmentFront;
}

function placeEquipment(program: Equipment[], bay: Bay, index: number, id: string) {
  const { center, angle, side, dimensions: [, depth] } = bay;
  const row = index % 2 === 0 ? program : program.toReversed();
  let station = -equipmentSpan(row) / 2;
  return row.map(({ role, dimensions: [x, y] }) => {
    const point = offset(center, angle, station + x / 2, side * (depth / 2 - equipmentRear - y / 2));
    station += x + equipmentGap;
    const prop = makeProp(role, point, angle, [x, y], id);
    if (role === "freight-container") prop.finish = ["slate", "oxide", "teal"][index % 3];
    return prop;
  });
}

function bayFixture(candidate: Bay, index: number, density: Exclude<Density,"none">, random: ()=>number, metricKit: Kit|undefined, equipment: Equipment[]|undefined): BayFixture {
  const {
    center,
    angle,
    side,
    dimensions: [width, depth],
    polygon,
  } = candidate;
  const id = `service-bay-${index + 1}`;
  const local = (x: number, y: number) => offset(center, angle, x * width, side * y * depth);
  const markings = [
    {
      role: "bay-edge",
      owner: id,
      points: [local(-0.49, -0.48), local(-0.49, 0.48), local(0.49, 0.48), local(0.49, -0.48)],
      width: equipment ? 0.075 : 0.13,
    },
  ];
  const props:PlazaProp[] = [];
  const room = edges(polygon);
  function add(prop: PlazaProp) {
    if ((!metricKit && !equipment) || (fitsInside(prop.footprint, room, 0.05) &&
      props.every((other) => !overlaps(other.footprint, prop.footprint)))) props.push(prop);
  }
  const compact = depth < 3.6 || width < 4.8;
  if (equipment) {
    for (const prop of placeEquipment(equipment, candidate, index, id)) add(prop);
  } else if (!compact && index % 3 === 0) {
    add(
      makeProp("forklift", local(0.06, 0.04), angle + (random() < 0.5 ? 0 : Math.PI), [3.35, 1.6], id),
    );
  } else if (index % 3 === 1 || compact) {
    const positions =
      compact || density === "sparse"
        ? [
            [-0.22, 0],
            [0.22, 0],
          ]
        : [
            [-0.19, -0.18],
            [0.19, -0.18],
            [-0.19, 0.18],
            [0.19, 0.18],
          ];
    for (const [x, y] of positions)
      add(
        makeProp(
          "pallets",
          local(x, y),
          angle,
          metricKit?.pallets ?? [Math.min(2.05, width * 0.32), Math.min(1.18, depth * 0.31)],
          id,
        ),
      );
  } else {
    add(makeProp("utility-cabinet", local(-0.21, 0.12), angle, [2.1, 1.2], id));
    add(makeProp("pallets", local(0.21, -0.05), angle, metricKit?.pallets ?? [2.05, 1.18], id));
  }
  add(makeProp("yard-bollard", local(-0.44, -0.39), angle, [0.32, 0.32], id));
  return { region: { id, role: "service-bay", polygon }, props, markings };
}

// The first and last nodes are the two ends of the open road frontage.
// Offset each paint segment by the same distance, including tapered returns.
function rimPaint(ring: Point[], width: number) {
  const winding = Math.sign(signedArea(ring));
  const normals = edges(ring).map(([a, b]):Point => {
    const length = distance(a, b);
    return [winding * (a[1] - b[1]) / length, winding * (b[0] - a[0]) / length];
  });
  const inset = ring.map(([x, y], i):Point => {
    const a = normals[(i+normals.length-1)%normals.length], b = normals[i];
    const shift = (width / 2 + .04) / Math.max(.2, 1 + a[0] * b[0] + a[1] * b[1]);
    return [x + (a[0] + b[0]) * shift, y + (a[1] + b[1]) * shift];
  });
  return [inset[0], ...inset.slice(1).reverse()];
}

function bayCore(bay: Bay) {
  const [a,b,c,d] = bay.polygon;
  return bay.side > 0 ? bay.polygon : [d,c,b,a];
}

// A patch that only grazes one planter corner has no rear frontage. Count
// new straight edge shared with an actual neighboring surface or site wall.
function attachedLength(ring: Point[], core: Point[], frontages: Edge[]) {
  let length = 0;
  const original = edges(core);
  for (const [a,b] of edges(ring)) {
    const span = distance(a,b), mid = lerp(a,b,.5);
    if (original.some(([p,q]) => distance(mid,project(mid,p,q).point) < .12)) continue;
    for (const [p,q] of frontages) {
      const other = distance(p,q);
      const dx = (b[0]-a[0])/span, dy = (b[1]-a[1])/span;
      const parallel = Math.abs(dx*(q[0]-p[0]) + dy*(q[1]-p[1])) / other;
      if (parallel < .99 || distance(mid,project(mid,p,q).point) > .22) continue;
      const station = ([x,y]: Point) => (x-a[0])*dx + (y-a[1])*dy;
      const x = station(p), y = station(q);
      length += Math.max(0,Math.min(span,Math.max(x,y)) - Math.max(0,Math.min(x,y)));
      break;
    }
  }
  return length;
}

function fitBayEdge(core: Point[], edgeIndex: number, options: FitOptions) {
  const a = core[edgeIndex], b = core[(edgeIndex + 1) % 4];
  const span = distance(a, b);
  const station = ([x,y]: Point) => ((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / span;
  // The extension stays between these stations. A neighboring bay across
  // its 35 mm divider can never obstruct it even when their rear curbs align.
  const obstacles = options.obstacles.filter(ring =>
    ring.some(p => station(p) > 1e-6) && ring.some(p => station(p) < span - 1e-6));
  const fitted = fitFloorEdge(core, edgeIndex, {...options, obstacles});
  if (fitted === core) return;
  const frontage = attachedLength(fitted, core, [...options.site, ...obstacles.flatMap(edges)]);
  if (frontage < Math.max(1.6, span * .42)) return;
  // A bay end can now meet a diagonal wall. Its road opening is always the
  // surviving edge along the original mouth, even if one corner was extended.
  const front = (p: Point) => Math.abs((p[0]-core[0][0])*(core[1][1]-core[0][1]) -
    (p[1]-core[0][1])*(core[1][0]-core[0][0])) < 1e-5;
  const mouth = fitted.findIndex((p,i) => front(p) && front(fitted[(i+1)%fitted.length]));
  if (mouth >= 0) return [...fitted.slice(mouth),...fitted.slice(0,mouth)];
}

function fitBayFrontages(bays: Bay[], fixtures: BayFixture[], site: Edge[], line: Line, width: number, regions: Region[], props: PlazaProp[]) {
  const looseProps = props.filter(prop => prop.region === "ground").map(prop => prop.footprint);
  const cores = bays.map(bayCore);
  for (const [i, bay] of bays.entries()) {
    const {region, markings: [rim]} = fixtures[i];
    // The occupied pad is kept in the same equipment frame, even where the
    // back curb changes direction to meet a wall or staff walk.
    const core = cores[i];
    const obstacles = regions.filter(other => other !== region).map(other => other.polygon);
    const options = {
      site, line, routeClearance: width / 2 + .3, obstacles: obstacles.concat(looseProps),
      wallClearance: .13, gap: .035, reach: bay.equipment ? 3.5 : Math.min(26, bay.dimensions[0] * 3.2),
    };
    const endFit = {...options, reach: Math.min(4, bay.dimensions[1] * .75)};
    const fitted = fitBayEdge(core, 2, options) ?? fitBayEdge(core, 1, endFit) ?? fitBayEdge(core, 3, endFit);
    if (fitted) {
      region.workPad = bay.polygon;
      region.polygon = fitted;
      rim.points = rimPaint(fitted, rim.width);
    }
    fitCurvedShoulder(region, core, options, width);
    if (region.workPad) {
      const nx = -Math.sin(bay.angle), ny = Math.cos(bay.angle);
      const offset = core[0][0]*nx + core[0][1]*ny;
      region.surface = { asset:"cast-concrete", panel:[6,4], origin:[nx*offset,ny*offset], rotationRadians:bay.angle };
    }
  }
  for (const [i,core] of cores.entries()) {
    const before = cores.findIndex((other,j) => j !== i && distance(other[1],core[0]) < .08);
    const after = cores.findIndex((other,j) => j !== i && distance(other[0],core[1]) < .08);
    if ((before < 0 && after < 0) || ![i,before,after].some(j => fixtures[j]?.region.workPad)) continue;
    const rim = fixtures[i].markings[0], [a,b] = core;
    const run = (p: Point, rear: Point, toward: Point) => {
      const base = lerp(p, rear, .12 / distance(p, rear));
      const station = lerp(base, toward, .09 / distance(base, toward));
      return [station, lerp(station, rear, Math.min(.65, 1.45 / distance(station, rear)))];
    };
    rim.runs = [run(b,core[2],a)];
    if (before < 0) rim.runs.unshift(run(a,core[3],b));
  }
}

// An equipment footprint stays square. Its outside pour can turn a corner with
// the road, even when the back of that same pour already attaches to a staff walk.
function fitCurvedShoulder(region: Region, core: Point[], options: FitOptions, width: number) {
  const { line } = options;
  if (line.segments.length < 3) return;
  const edgeFor = (ring: Point[], a: Point, b: Point) => {
    const span = distance(a,b), nx = (a[1]-b[1])/span, ny = (b[0]-a[0])/span;
    const onLine = (p: Point) => Math.abs((p[0]-a[0])*nx+(p[1]-a[1])*ny) < 0.002;
    const along = (p: Point) => (p[0]-a[0])*ny-(p[1]-a[1])*nx;
    return edges(ring).findIndex(([p,q]) => onLine(p) && onLine(q) &&
      Math.min(span,Math.max(along(p),along(q))) - Math.max(0,Math.min(along(p),along(q))) > 0.6);
  };
  const clearance = width/2 + 0.032;
  let fitted = region.workPad ? region.polygon : core;
  const shoulders = [];
  for (const side of [1,3]) {
    const a = core[side], b = core[(side+1)%4];
    const edge = edgeFor(fitted,a,b);
    if (edge < 0) continue;
    const reach = Math.min(18,width*2.7);
    if (!line.segments.some((s,i) => {
      if (!i || distance(s.a,project(s.a,a,b).point)>reach+clearance) return false;
      const p = line.segments[i-1];
      return Math.abs((p.b[0]-p.a[0])*(s.b[1]-s.a[1])-(p.b[1]-p.a[1])*(s.b[0]-s.a[0]))/(p.span*s.span)>0.025;
    })) continue;
    const expanded = fitFloorEdge(fitted,edge,{...options,routeClearance:clearance,reach});
    if (expanded === fitted) continue;
    const inward = Math.sign(signedArea(core));
    const beyond = (p: Point) => inward*((p[0]-a[0])*(b[1]-a[1])-(p[1]-a[1])*(b[0]-a[0])) / distance(a,b);
    const contact = expanded.map(p => ({p,hit:line.nearest(p)}))
      .filter(({p,hit}) => beyond(p)>0.1 && hit.distance<clearance+0.18);
    const angles = contact.map(({hit}) => line.at(hit.along).angle);
    if (!angles.some(t => angles.some(u => Math.abs(Math.sin(t-u))>0.13))) continue;
    fitted = expanded;
    shoulders.push(side);
  }
  if (!shoulders.length) return;
  // Bring the straight mouth onto the same caulk joint as the adjoining fillet.
  const mouth = edgeFor(fitted,core[0],core[1]);
  if (mouth >= 0) fitted = fitFloorEdge(fitted,mouth,{...options,routeClearance:clearance,reach:0.9});
  region.polygon = fitted;
  region.workPad = core;
  const [a,b] = core;
  const opening = Math.min(4.6,distance(a,b)-1.0);
  const approach = [0.5-opening/(2*distance(a,b)),0.5+opening/(2*distance(a,b))].map(t=>{
    const point = lerp(a,b,t), hit = line.nearest(point);
    return lerp(hit.point,point,(width/2)/hit.distance);
  });
  region.roadShoulder = { sides: shoulders, clearance, approach };
}

function bayRows(line: Line, site: Edge[], pathWidth: number, density: Exclude<Density,"none">, equipment: Equipment[]|undefined, court: Region|undefined) {
  const selected:Bay[] = [];
  function candidates(a: Point, angle: number, start: number, end: number, side: number, depth: number, pitch: number) {
    const count = Math.max(1, Math.round((end - start) / pitch));
    const step = (end - start) / count;
    if (step < 3.6 || step > pitch * 1.6) return [];
    const result = [];
    for (let i = 0; i < count; i++) {
      const center = offset(a, angle, start + (i + 0.5) * step, side * (pathWidth / 2 + 0.56 + depth / 2));
      const dimensions:Point = [step - 0.035, depth];
      if (equipment && !equipmentFits(equipment, dimensions)) continue;
      const polygon = rectangle(center, angle, dimensions);
      if (
        fitsInside(polygon, site, 0.27) &&
        clearsRoute(polygon, line, pathWidth / 2 + 0.3) &&
        !(court && overlaps(polygon, court.polygon)) && !selected.some((b) => overlaps(polygon, b.polygon))
      )
        result.push({ center, angle, side, dimensions, polygon });
    }
    return result;
  }
  for (const seg of line.segments) {
    if (seg.span < 5.3) continue;
    const angle = Math.atan2(seg.b[1] - seg.a[1], seg.b[0] - seg.a[0]);
    const margin = seg.span > 14 ? Math.min(seg.span * 0.13, 3.8) : 0.7;
    let best:Bay[] = [],
      score = -Infinity;
    for (const side of [1, -1]) {
      for (const depth of equipment ? [5.2, 4.1, 3.35, 2.75] : [6.9, 5.2, 3.95, 2.15]) {
        const trial = candidates(
          seg.a,
          angle,
          margin,
          seg.span - margin,
          side,
          depth,
          density === "dense" ? 7.2 : density === "sparse" ? 11.5 : 8.7,
        );
        const free = trial.reduce(
          (sum, b) =>
            sum + Math.min(12, ...site.map(([a, c]) => distance(b.center, project(b.center, a, c).point))),
          0,
        );
        const rank = trial.length * depth + free * 0.08;
        if (trial.length && rank > score) {
          score = rank;
          best = trial;
        }
      }
      // Equipment programs can use independent work bays on both sides. Leave
      // the travel lane between their working aprons.
      if (equipment) {
        selected.push(...best);
        best = [];
        score = -Infinity;
      }
    }
    selected.push(...best);
  }
  return selected;
}

function portBays(line: Line, site: Edge[], pathWidth: number, density: Exclude<Density,"none">, metricKit: Kit|undefined, court: Region|undefined) {
  const selected:Bay[] = [];
  const pallet:Equipment = { role: "pallets", dimensions: metricKit?.pallets ?? [2.05, 1.18] };
  const gateSetback = Math.max(1.55, pathWidth * 0.58);

  function findBay(dimensions: Point, equipment: Equipment[], beside?: {side:number;along:number}|null) {
    const [span, depth] = dimensions;
    if (!equipmentFits(equipment, dimensions)) return null;
    let best = null;
    let bestScore = -Infinity;
    for (const segment of line.segments) {
      const { a, b, start } = segment;
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const offsetBegin = span / 2 + 0.18;
      const offsetEnd = segment.span - offsetBegin;
      const count = Math.max(1, Math.ceil((offsetEnd - offsetBegin) / 0.48));
      for (let i = 0; i <= count; i++) {
        const local = offsetBegin + ((offsetEnd - offsetBegin) * i) / count;
        const along = start + local;
        if (offsetBegin > offsetEnd || Math.min(along, line.length - along) < span / 2 + gateSetback) continue;
        for (const side of [1, -1]) {
          const center = offset(a, angle, local, side * (pathWidth / 2 + 0.56 + depth / 2));
          const polygon = rectangle(center, angle, dimensions);
          if (!fitsInside(polygon, site, 0.27) || !clearsRoute(polygon, line, pathWidth / 2 + 0.3) ||
              (court && overlaps(polygon, court.polygon)) || selected.some((bay) => overlaps(polygon, bay.polygon))) continue;
          const space = Math.min(...site.map(([a, b]) => distance(center, project(center, a, b).point)));
          const score = Math.min(space, 8) * 0.5 + Math.min(segment.span, 24) * 0.09 +
            (beside ? (beside.side === side ? 0 : 2.2) - Math.abs(beside.along - along) * 0.08
              : Math.min(along, line.length - along) * 0.035);
          if (score > bestScore) {
            best = { center, angle, side, dimensions, polygon, equipment, along };
            bestScore = score;
          }
        }
      }
    }
    return best;
  }

  const storage = findBay([7.35, 4.15], [freightContainer]);
  if (storage) selected.push(storage);
  const handling = findBay([10.5, 5.65], [reachStacker], storage) ??
    findBay([7.15, 4], [forklift, pallet], storage) ??
    findBay([4.65, 3.4], [forklift], storage);
  if (handling) selected.push(handling);
  const capacity = Math.min(4, Math.max(1, Math.round(line.length / (density === "dense" ? 14 : density === "sparse" ? 38 : 24))));
  for (let i = 1; storage && i < capacity; i++) {
    const extra = findBay([7.35, 4.15], [freightContainer]);
    if (!extra) break;
    selected.push(extra);
  }
  return selected;
}

/** A flush concrete utility strip wraps the frontage and stops at the lane mouths. */
function borderWalk(ring: Point[], line: Line, clearance: number, bays: {polygon:Point[]}[], port: boolean) {
  const site = edges(ring),
    inward = Math.sign(signedArea(ring));
  const normals = site.map(([a, b]) => {
    const length = distance(a, b);
    return [(inward * (a[1] - b[1])) / length, (inward * (b[0] - a[0])) / length];
  });
  // Give each service frontage a single curb line parallel to its boundary and its loading bays.
  const nominalDepth = Math.min(port ? 1.05 : 3, Math.max(0.43, Math.sqrt(Math.abs(signedArea(ring))) * 0.061));
  const bayEdges = bays.flatMap((b) => edges(b.polygon));
  const depths = site.map(([a, b]) =>
    Math.min(nominalDepth, ...bayEdges.map(([c, d]) => Math.max(0.13, segmentDistance(a, b, c, d) - 0.28))),
  );
  function corner(i: number, before: number, after: number): Point {
    const previous = normals[(i + site.length - 1) % site.length];
    const current = normals[i];
    const dot = previous[0] * current[0] + previous[1] * current[1];
    const p = ring[i];
    if (1 - Math.abs(dot) < 0.0001) return [p[0] + after * current[0], p[1] + after * current[1]];
    const alongPrevious = (before - dot * after) / (1 - dot * dot);
    const alongCurrent = (after - dot * before) / (1 - dot * dot);
    return [
      p[0] + previous[0] * alongPrevious + current[0] * alongCurrent,
      p[1] + previous[1] * alongPrevious + current[1] * alongCurrent,
    ];
  }
  const samples: {inner:Point;outer:Point}[] = [];
  for (const [i, [a, b]] of site.entries()) {
    const length = distance(a, b);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    samples.push({
      outer: corner(i, 0.13, 0.13),
      inner: corner(i, depths[(i + site.length - 1) % site.length], depths[i]),
    });
    const next = (i + 1) % site.length;
    const farStart = samples.at(-1)!.inner,
      farEnd = corner(next, depths[i], depths[next]);
    const along = (p: Point) => (p[0] - a[0]) * Math.cos(angle) + (p[1] - a[1]) * Math.sin(angle);
    // Interior cross-sections are square to the curb. Skip stations behind a mitered return.
    for (let j = 1; j < Math.ceil(length / 1.15); j++) {
      const station = (j * length) / Math.ceil(length / 1.15);
      if (
        station <= Math.max(0.2, along(farStart) + 0.1) ||
        station >= Math.min(length - 0.2, along(farEnd) - 0.1)
      )
        continue;
      samples.push({
        outer: offset(a, angle, station, inward * 0.13),
        inner: offset(a, angle, station, inward * depths[i]),
      });
    }
  }
  const regions:Region[] = [];
  const inside = (poly: Point[]) =>
    fitsInside(poly, site, 0.02) &&
    clearsRoute(poly, line, clearance) &&
    !bays.some((b) => overlaps(poly, b.polygon));
  const rows = samples.map((at, i) => {
    const next = samples[(i + 1) % samples.length];
    return (
      distance(at.outer, at.inner) > 0.1 &&
      distance(next.outer, next.inner) > 0.1 &&
      inside([at.outer, next.outer, next.inner, at.inner])
    );
  });
  const start = rows.indexOf(false) + 1;
  let outer:Point[] = [],
    inner:Point[] = [];
  function flush() {
    if (outer.length > 1) {
      const id = `yard-border-${regions.length + 1}`;
      const curb = simplify(inner, 0.007);
      const rounded = [curb[0]];
      for (let i = 1; i < curb.length - 1; i++) {
        const p = curb[i],
          a = curb[i - 1],
          b = curb[i + 1];
        const reach = Math.min(1.45, distance(a, p) * 0.27, distance(p, b) * 0.27);
        const from = lerp(p, a, reach / distance(p, a)),
          to = lerp(p, b, reach / distance(p, b));
        rounded.push(from);
        for (const t of [0.25, 0.5, 0.75, 1]) rounded.push(lerp(lerp(from, p, t), lerp(p, to, t), t));
      }
      rounded.push(curb.at(-1)!);
      const back = simplify(outer, 0.007);
      const smoothPolygon = [...back, ...rounded.toReversed()];
      const polygon = inside(smoothPolygon) ? smoothPolygon : [...back, ...curb.toReversed()];
      regions.push({ id, role: "service-strip", polygon, curb: regionCurb({ polygon }, site) });
    }
    outer = [];
    inner = [];
  }
  for (let j = 0; j < rows.length; j++) {
    const i = (j + start) % rows.length;
    if (!rows[i]) {
      flush();
      continue;
    }
    if (!outer.length) {
      outer.push(samples[i].outer);
      inner.push(samples[i].inner);
    }
    const next = samples[(i + 1) % samples.length];
    outer.push(next.outer);
    inner.push(next.inner);
  }
  flush();
  return regions;
}

function staffFrontage(site: Edge[], line: Line, width: number, regions: Region[], props: PlazaProp[], metricKit: Kit|undefined) {
  staffWalks(site, line, width, regions, props, metricKit);
  // Furnish the pedestrian frontage where the border leaves clear apron for a seat and approach.
  const side = Math.sign(signedArea(site.map(([a]) => a)));
  for (const [a, b] of site) {
    const span = distance(a, b);
    if (span < 16) continue;
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const count = Math.max(1, Math.floor(span / 14));
    for (let i = 0; i < count; i++) {
      const position = (span * (i + 0.5)) / count;
      for (const setback of [2.6, 3.5, 4.3, 5.0]) {
        const p = offset(a, angle, position, side * setback);
        if (line.nearest(p).distance > width / 2 + 8) continue;
        const approach = rectangle(p, angle, [3.7, 1.72]);
        if (
          !fitsInside(approach, site, 0.15) ||
          !clearsRoute(approach, line, width / 2 + 0.45) ||
          regions.some((r) => overlaps(r.polygon, approach)) ||
          props.some((item) => overlaps(item.footprint, approach))
        )
          continue;
        props.push(makeProp("bench", p, angle, metricKit?.bench ?? [2.8, 0.7], "ground"));
        break;
      }
    }
  }
}

function stageEquipment(slots: Region[], program: string, density: Exclude<Density,"none">, random: () => number) {
  if (!slots.length || program === "workshop") return [];
  const cargo = program === "port";
  const fixture:Equipment = cargo ? freightContainer : { role: "cable-reel", dimensions: [1.55, 1.05] };
  // Leave a receiving position even on the busiest container bank.
  const fraction = { sparse: .38, standard: .72, dense: .88 }[density];
  const count = cargo ? Math.min(slots.length - 1, Math.round(slots.length * fraction)) : 1;
  const props = [];
  for (let i = 0; i < count; i++) {
    // Pick one load in each interval so vacancies do not repeat in lockstep.
    const first = Math.floor(i * slots.length / count);
    const after = Math.floor((i + 1) * slots.length / count);
    const index = cargo ? first + Math.floor(random() * (after - first)) : first;
    const { id, polygon } = slots[index];
    const [a, b, c] = polygon;
    const center = lerp(a, c, 0.5);
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const prop = makeProp(fixture.role, center, angle, fixture.dimensions, id);
    // Both ends of the shore-power pad stay available for striped access.
    const usable = cargo ? polygon : rectangle(center, angle, [distance(a, b) - 2.2, distance(b, c)]);
    if (!fitsInside(prop.footprint, edges(usable), 0.12)) continue;
    if (cargo) prop.finish = ["teal", "oxide", "slate"][Math.floor(random() * 3)];
    props.push(prop);
  }
  return props;
}

export function composeYard(boundary: Point[], line: Line, width: number, density: Exclude<Density,"none">, random: ()=>number, metricKit: Kit|undefined, program: string = "logistics", court: ReturnType<typeof fitTruckCourt> = null) {
  const site = edges(boundary);
  const equipment = equipmentPrograms[program];
  const bays = program === "port" ? portBays(line, site, width, density, metricKit, court?.region)
    : bayRows(line, site, width, density, equipment, court?.region);
  const frontages = court ? [...bays, court.region] : bays;
  const regions = borderWalk(boundary, line, width / 2 + 0.25, frontages, program === "port");
  const props: PlazaProp[] = [];
  const markings: Marking[] = [];
  if (court) {
    regions.push(court.region);
    props.push(...court.props);
    markings.push(...court.markings);
  }
  const fixtures = bays.map((bay, index) => bayFixture(bay, index, density, random, metricKit, bay.equipment ?? equipment));
  for (const kit of fixtures) {
    regions.push(kit.region);
    props.push(...kit.props);
    markings.push(...kit.markings);
  }
  if (program === "logistics") staffFrontage(site, line, width, regions, props, metricKit);
  fitBayFrontages(bays, fixtures, site, line, width, regions, props);
  if (program === "logistics") {
    warehouseDocks(site, line, width, regions, props, markings, density, random);
  } else {
    const slots = stagingRegions(site, line, width, regions, program, density);
    regions.push(...slots);
    props.push(...stageEquipment(slots, program, density, random));
  }
  const stripes = Math.max(3, Math.round(width / 0.7));
  for (const station of [0.9, line.length - 0.9]) {
    const { point, angle } = line.at(station);
    for (let i = 0; i < stripes; i++) {
      const cross = ((i + 0.5) / stripes - 0.5) * (width - 0.5);
      markings.push({
        role: "crosswalk",
        polygon: rectangle(offset(point, angle, 0, cross), angle, [1.05, ((width - 0.5) / stripes) * 0.51]),
      });
    }
  }
  return { regions, props, markings };
}
