import type { PlazaRoute, Region } from "./plan-types.ts";
import { type Edge, type Point, area, contains, distance, edges, epsilon, lerp, overlaps, project, signedArea, simpleRing } from "./geometry.ts";

const delta = (a: Point,b: Point): Point => [a[0]-b[0], a[1]-b[1]];
const cross = (a: Point,b: Point) => a[0]*b[1]-a[1]*b[0];
const dot = (a: Point,b: Point) => a[0]*b[0]+a[1]*b[1];
const unit = (v: Point): Point => [v[0] / Math.hypot(...v), v[1] / Math.hypot(...v)];
const along = (p: Point,v: Point,t: number): Point => [p[0]+v[0]*t,p[1]+v[1]*t];

function wallStation(point: Point, walls: Edge[]) {
  let best = { gap: Infinity, station: 0 };
  for (const [i,[a,b]] of walls.entries()) {
    const hit = project(point,a,b), gap = distance(point,hit.point);
    if (gap < best.gap) best = { gap, station: (i + hit.fraction) % walls.length };
  }
  return best;
}

// Trace both actual boundary chains between the ends of an interior cut.
function splitAt(boundary: Point[], walls: Edge[], cut: Point[]) {
  const start = wallStation(cut[0],walls), end = wallStation(cut.at(-1)!,walls);
  if (Math.max(start.gap,end.gap) > 1e-5) return [];
  function side(path: Point[],a: number,b: number) {
    const ring = path.slice();
    const limit = b + (b < a ? boundary.length : 0);
    for (let i = Math.floor(a + epsilon) + 1; i < limit - epsilon; i++) ring.push(boundary[i % boundary.length]);
    return ring;
  }
  return [side(cut,end.station,start.station), side(cut.toReversed(),start.station,end.station)].filter(simpleRing);
}

function hitWall(start: Point, direction: Point, walls: Edge[]) {
  let nearest = Infinity;
  for (const [a,b] of walls) {
    const ab = delta(b,a), divisor = cross(direction,ab);
    if (Math.abs(divisor) < epsilon) continue;
    const gap = delta(a,start), t = cross(gap,ab)/divisor, u = cross(gap,direction)/divisor;
    if (t > epsilon && u >= -epsilon && u <= 1+epsilon) nearest = Math.min(nearest,t);
  }
  return Number.isFinite(nearest) && along(start,direction,nearest);
}

function roadFrontages(boundary: Point[],walls: Edge[],route: PlazaRoute) {
  const path = route.centerline;
  const normals = path.slice(1).map((p,i): Point => {
    const [x,y] = unit(delta(p,path[i]));
    return [-y,x];
  });
  const radius = Math.max(route.width,route.treatment.decoratedWidth ?? 0)/2 + route.treatment.edgeWidth;
  const sample = lerp(path[0],path[1],.5);
  return [-radius,radius].flatMap(width => {
    const cut = path.map((p,i) => {
      const a = normals[Math.max(0,i-1)], b = normals[Math.min(i,normals.length-1)];
      return along(p,[a[0]+b[0],a[1]+b[1]],width/(1+dot(a,b)));
    });
    // Intersect each road edge with its receiving wall, including oblique gates.
    for (const i of [0,cut.length-1]) {
      const next = i ? i-1 : 1;
      const direction = unit(delta(cut[i],cut[next]));
      const end = hitWall(cut[next],direction,walls);
      if (!end || distance(end,cut[i]) > radius * 2) return [];
      cut[i] = end;
    }
    return splitAt(boundary,walls,cut).filter(ring => !contains(sample,edges(ring)));
  });
}

function openFrontages(boundary: Point[],walls: Edge[]) {
  const winding = Math.sign(signedArea(boundary));
  const candidates = [];
  for (const [i,p] of boundary.entries()) {
    const previous = boundary.at(i-1)!, next = boundary[(i+1)%boundary.length];
    if (cross(delta(p,previous),delta(next,p)) * winding >= -epsilon) continue;
    for (const neighbor of [previous,next]) {
      const end = hitWall(p,unit(delta(p,neighbor)),walls);
      if (end) candidates.push(...splitAt(boundary,walls,[p,end]));
    }
  }
  if (candidates.length) return candidates;
  // A compact convex pad is one whole floor. On a larger pad use a bay
  // measured from the end of its longest wall and run the joint to the far wall.
  if (area(boundary) <= 180) return [boundary];
  const [a,b] = walls.reduce((best,edge) => distance(...edge)>distance(...best) ? edge : best);
  const tangent = unit(delta(b,a)), p = lerp(a,b,.31);
  const end = hitWall(p,[-tangent[1]*winding,tangent[0]*winding],walls);
  return end ? splitAt(boundary,walls,[p,end]) : [];
}

export function quaySurfaceFields(boundary: Point[],route: PlazaRoute | null,regions: Region[]) {
  const walls = edges(boundary), total = area(boundary);
  const candidates = route ? roadFrontages(boundary,walls,route) : openFrontages(boundary,walls);
  const workingRoles = new Set(["service-bay","cargo-staging","service-clearance","offloading-apron","truck-parking","paved-plot"]);
  const floors = candidates.filter(ring => area(ring) >= 6).map(polygon => {
    const size = area(polygon);
    const overlays = regions.filter(r => overlaps(r.polygon,polygon));
    const work = overlays.filter(r => workingRoles.has(r.role)).reduce((sum,r) => sum+area(r.polygon),0);
    return { polygon, overlays: overlays.map(r => r.id), score: work/size + Math.abs(size/total-.3) };
  });
  floors.sort((a,b) => a.score-b.score);
  if (!floors.length) return [];
  const {polygon,overlays} = floors[0];
  return [{ use: "pedestrian-forecourt", surface: "quay-stripe", polygon, overlays }];
}
