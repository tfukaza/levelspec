import type {Point,Edge} from "./geometry.ts";
import { distance, edges, polyline, project, signedArea } from "./geometry.ts";
export const perimeterWidth = 0.22;

// Store indices into the authored region ring so the drawing and downstream
// consumers follow the same face, including any fillet samples.
export function plantingCurb(region: {polygon:Point[];form?:string}, perimeter: Edge[]) {
  const width = region.form === "groundcover" ? 0.045 : 0.18;
  const sides = edges(region.polygon);
  const sameFace = Math.sign(signedArea(region.polygon) * signedArea(perimeter.map(([a]) => a)));
  const shared = sides.map(([a, b]) =>
    perimeter.some(([p, q]) => {
      const length = distance(a, b) * distance(p, q);
      const parallel =
        sameFace * ((b[0] - a[0]) * (q[0] - p[0]) + (b[1] - a[1]) * (q[1] - p[1])) >= length * 0.999;
      return (
        parallel && Math.max(distance(a, project(a, p, q).point), distance(b, project(b, p, q).point)) <= 0.34
      );
    }),
  );
  const runs = [];
  const first = (shared.indexOf(true) + 1) % sides.length;
  let run: number[] | undefined;
  for (let j = 0; j < sides.length; j++) {
    const i = (first + j) % sides.length;
    if (shared[i]) {
      run = undefined;
      continue;
    }
    if (!run) {
      run = [i];
      runs.push(run);
    }
    run.push((i + 1) % sides.length);
  }
  return { width, runs };
}

export function plantingRegion(id: string, form: string, polygon: Point[], site: Edge[]) {
  const region = { id, form, polygon, role: "planting" };
  return { ...region, curb: plantingCurb(region, site) };
}

export function siteEdging(boundary: Point[], gates: Point[], width: number, openings: Edge[] = [], path?: Point[]) {
  const rim = polyline([...boundary, boundary[0]]);
  const gaps = [];
  const windows = openings.map(([a,b])=>({center:[(a[0]+b[0])/2,(a[1]+b[1])/2] as Point, span:distance(a,b)}));
  for (const [i,gate] of gates.entries()) {
    let span = width;
    if (path) {
      const s = rim.nearest(gate), wall = rim.at(s.along);
      const lead = i ? path.at(-2)! : path[1];
      const angle = Math.atan2(lead[1]-gate[1],lead[0]-gate[0]);
      span /= Math.max(.05,Math.abs(Math.sin(angle-wall.angle)));
    }
    windows.push({center:gate,span});
  }
  for (const {center,span} of windows) {
    const station = rim.nearest(center).along;
    for (const shift of [-rim.length, 0, rim.length]) {
      const a = Math.max(0, station + shift - span / 2),
        b = Math.min(rim.length, station + shift + span / 2);
      if (a < b) gaps.push([a, b]);
    }
  }
  let start = 0;
  const runs: Point[][] = [];
  const add = (end: number) => {
    if (end - start < 0.001) return;
    runs.push([
      rim.at(start).point,
      ...rim.segments.filter((s) => s.start > start && s.start < end).map((s) => s.a),
      rim.at(end).point,
    ]);
  };
  for (const [a, b] of gaps.sort(([x], [y]) => x - y)) {
    add(a);
    start = Math.max(start, b);
  }
  add(rim.length);
  // Join the last and first fragments at the arbitrary start vertex.
  if (runs.length > 1 && distance(runs[0][0], runs.at(-1)!.at(-1)!) < 1e-7) {
    runs[0] = [...runs.pop()!.slice(0, -1), ...runs[0]];
  }
  return { width: perimeterWidth, runs };
}
