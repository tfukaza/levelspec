import type { Region, PlazaProp } from "./plan-types.ts";
import type { stoaMetricKit } from "./metric-kit.ts";
import { type Point, type Edge, type polyline,
  clearsRoute,
  distance,
  edges,
  fitsInside,
  lerp,
  makeProp,
  offset,
  overlaps,
  rectangle,
  signedArea,
} from "./geometry.ts";
import { fitFloorEdge } from "./floor-edge.ts";

// Lay a short channel along the splayed return of the walk. Stop back from
// both ends and use the polygon winding for the inward construction offset.
function returnDrain(polygon: Point[], axis: number, furniture: PlazaProp[]) {
  const winding = Math.sign(signedArea(polygon));
  const sides = edges(polygon);
  const returns = sides.flatMap(([a,b])=>{
    const span = distance(a,b), angle = Math.atan2(b[1]-a[1],b[0]-a[0]);
    const alignment = Math.abs(Math.cos(angle-axis));
    if (span < 1.2 || alignment < .12 || alignment > .96) return [];
    const nodes = [a,b].map((p,i)=>offset(lerp(p,[b,a][i],.25/span),angle,0,.16*winding));
    const channel = rectangle(lerp(nodes[0],nodes[1],.5),angle,[span-.5,.18]);
    return fitsInside(channel,sides,.015) && furniture.every(p=>!overlaps(channel,p.footprint)) ? [{nodes,span}] : [];
  });
  return returns.sort((a,b)=>b.span-a.span)[0]?.nodes;
}

// Fit a paved strip to the pedestrian face of a long planted border. The
// furniture occupies its garden side, leaving the lane-side strip continuous.
export function staffWalks(site: Edge[], line: ReturnType<typeof polyline>, laneWidth: number, regions: Region[], props: PlazaProp[], metricKit?: typeof stoaMetricKit) {
  const frontages = [];
  for (const bed of regions.filter((r) => r.role === "planting")) {
    const outward = -Math.sign(signedArea(bed.polygon));
    for (const [a, b] of edges(bed.polygon)) {
      const length = distance(a, b);
      if (length < 13) continue;
      frontages.push({ length, angle: Math.atan2(b[1] - a[1], b[0] - a[0]), outward, a });
    }
  }
  frontages.sort((a, b) => b.length - a.length);
  let count = 0;
  for (const { length, angle, outward, a } of frontages) {
    if (count >= 3) break;
    let best;
    for (const width of [4.4, 3.6, 2.8]) {
      const center = (s: number) => offset(a, angle, s, outward * (width / 2 + 0.12));
      const free = (polygon: Point[]) =>
        fitsInside(polygon, site, 0.04) &&
        clearsRoute(polygon, line, laneWidth / 2 + 0.3) &&
        regions.every((r) => !overlaps(r.polygon, polygon));
      const samples = Math.floor(length / 1.3),
        step = (length - 0.6) / samples;
      let start;
      for (let j = 0; j <= samples; j++) {
        const along = 0.3 + j * step;
        if (j < samples && free(rectangle(center(along + step / 2), angle, [step, width]))) {
          start ??= along;
          continue;
        }
        if (start === undefined) continue;
        const span = along - start,
          p = center((along + start) / 2);
        const polygon = rectangle(p, angle, [span, width]);
        if (span >= 9 && (!best || span * width > best.area) && free(polygon))
          best = { p, span, width, polygon, area: span * width };
        start = undefined;
      }
    }
    if (!best) continue;
    const { span, width, p, polygon: core } = best;
    const fit = {site, line, routeClearance: laneWidth / 2 + .30, reach: Math.min(12, length*.42),
      obstacles: regions.map(r=>r.polygon), wallClearance: .04};
    let polygon = fitFloorEdge(core, 1, fit);
    const opposite = polygon.indexOf(core[3]);
    if (opposite >= 0 && polygon[(opposite+1)%polygon.length] === core[0]) polygon = fitFloorEdge(polygon, opposite, fit);
    const id = "staff-walk-" + ++count;
    const columns = Math.max(2, Math.round(span / 1.4)),
      rows = Math.max(3, Math.round(width / 0.68));
    const walk: Region = {
      id,
      role: "staff-walk",
      polygon,
      pattern: {
        kind: "walk-pavers",
        origin: core[0],
        rotationRadians: angle,
        panel: metricKit ? [...metricKit.staffWalkPavers] : [span / columns, width / rows],
      },
    };
    regions.push(walk);
    const groups = Math.max(1, Math.floor(span / 6.5));
    for (let i = 0; i < groups; i++) {
      const cafe = i % 2 === 1 && width >= 3.6;
      const dims: Point = (cafe ? metricKit?.cafeTable : metricKit?.bench) ?? (cafe ? [2.05, 2.05] : [2.55, 0.65]);
      const point = offset(
        p,
        angle,
        span * ((i + 0.5) / groups - 0.5),
        outward * (-width / 2 + dims[1] / 2 + 0.38),
      );
      const item = makeProp(cafe ? "cafe-table" : "bench", point, angle, dims, id);
      if (props.every((prior) => !overlaps(item.footprint, prior.footprint))) props.push(item);
    }
    if (polygon !== core) {
      const drainLine = returnDrain(polygon, angle, props);
      if (drainLine) walk.drainLine = drainLine;
    }
  }
}
