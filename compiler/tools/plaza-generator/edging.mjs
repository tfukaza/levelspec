import { distance, edges, polyline, project, signedArea } from "./geometry.mjs";
export const perimeterWidth = 0.22;

// Store indices into the authored region ring so the drawing and downstream
// consumers follow the same face, including any fillet samples.
export function plantingCurb(region, perimeter) {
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
  let run;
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

export function plantingRegion(id, form, polygon, site) {
  const region = { id, form, polygon, role: "planting" };
  return { ...region, curb: plantingCurb(region, site) };
}

export function siteEdging(boundary, gates, width) {
  const rim = polyline([...boundary, boundary[0]]);
  const gaps = [];
  for (const gate of gates) {
    const station = rim.nearest(gate).along;
    for (const shift of [-rim.length, 0, rim.length]) {
      const a = Math.max(0, station + shift - width / 2),
        b = Math.min(rim.length, station + shift + width / 2);
      if (a < b) gaps.push([a, b]);
    }
  }
  let start = 0;
  const runs = [];
  const add = (end) => {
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
  if (runs.length > 1 && distance(runs[0][0], runs.at(-1).at(-1)) < 1e-7) {
    runs[0] = [...runs.pop().slice(0, -1), ...runs[0]];
  }
  return { width: perimeterWidth, runs };
}
