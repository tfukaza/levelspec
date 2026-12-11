import { type Edge, type Point, type polyline, area, clearsRoute, distance, edges, fitsInside, overlaps, project, signedArea, simpleRing, simplify } from "./geometry.ts";

// The bottom of a segment's clearance capsule on a ray normal to the floor edge.
// All coordinates are in the edge frame, with the ray pointing along positive Y.
type Blocker = { ax: number; ay: number; bx: number; by: number; nx: number; ny: number; radius: number };

function firstHit(station: number, segment: Blocker) {
  const { ax, ay, bx, by, nx, ny, radius } = segment;
  const hits = [];
  for (const [x, y] of [[ax, ay], [bx, by]]) {
    const dx = station - x;
    if (Math.abs(dx) > radius) continue;
    const dy = Math.sqrt(Math.max(0, radius * radius - dx * dx));
    hits.push(y - dy, y + dy);
  }
  if (Math.abs(bx - ax) > 1e-9) {
    for (const side of [-1, 1]) {
      const t = (station - ax - side * nx) / (bx - ax);
      if (t >= 0 && t <= 1) hits.push(ay + t * (by - ay) + side * ny);
    }
  }
  return hits.length && Math.max(...hits) >= 0 ? Math.max(0, Math.min(...hits)) : Infinity;
}

// Preserve the usable floor around the furniture and extend one side towards
// the actual curb, wall or adjoining region. The road input is its centreline
// and physical setback; polygon obstacles have a much smaller construction joint.
export function fitFloorEdge(core: Point[], sideIndex: number, { site, line, routeClearance, obstacles, reach, wallClearance = .08, gap = .035 }: {
  site: Edge[]; line: ReturnType<typeof polyline>; routeClearance: number; obstacles: Point[][]; reach: number; wallClearance?: number; gap?: number;
}) {
  const a = core[sideIndex], b = core[(sideIndex + 1) % core.length], span = distance(a, b);
  if (span < .4 || reach <= 0) return core;
  const u: Point = [(b[0] - a[0]) / span, (b[1] - a[1]) / span], winding = Math.sign(signedArea(core));
  const v: Point = [u[1] * winding, -u[0] * winding];
  const coordinate = ([x, y]: Point, axis: Point) => (x - a[0]) * axis[0] + (y - a[1]) * axis[1];
  const fromEdge = (t: number, h: number): Point => [a[0] + u[0] * t + v[0] * h, a[1] + u[1] * t + v[1] * h];
  const blockers: Blocker[] = [];
  const stations = new Set([0, span]);
  const count = Math.ceil(span / .8);
  for (let i = 1; i < count; i++) stations.add(i * span / count);
  function add(p: Point, q: Point, margin: number) {
    // Leave two centimetres for simplifying curved clearance envelopes.
    const radius = margin + .022;
    const ax = coordinate(p, u), ay = coordinate(p, v), bx = coordinate(q, u), by = coordinate(q, v);
    if (Math.max(ax, bx) + radius < 0 || Math.min(ax, bx) - radius > span ||
        Math.max(ay, by) + radius < 0 || Math.min(ay, by) - radius > reach) return;
    const length = distance(p, q);
    if (length < 1e-8) return;
    blockers.push({ ax, ay, bx, by, nx: -(by - ay) * radius / length, ny: (bx - ax) * radius / length, radius });
    for (const x of [ax, bx]) for (const edge of [x - radius, x, x + radius]) {
      if (edge > 1e-5 && edge < span - 1e-5) stations.add(edge);
    }
  }
  for (const [p, q] of site) add(p, q, wallClearance);
  for (const { a: p, b: q } of line.segments) add(p, q, routeClearance);
  for (const ring of obstacles) for (const [p, q] of edges(ring)) add(p, q, gap);
  const xs = [...stations].sort((p, q) => p - q).filter((t, i, list) => !i || t - list[i - 1] > 1e-7);
  const depths = xs.map(t => blockers.reduce((h, seg) => Math.min(h, firstHit(t, seg)), Infinity));
  // Grow only towards a meaningful frontage. A corner that just grazes the
  // reach limit should not create a generic extension into an empty yard.
  let contact = 0;
  for (let i = 1; i < xs.length; i++) if (Math.min(depths[i - 1], depths[i]) <= reach) contact += xs[i] - xs[i - 1];
  if (contact < Math.min(span * .22, 1.5)) return core;
  // An unbounded sightline has no receiving edge. End the floor at its core
  // here instead of extruding a triangular tongue out into the open yard.
  for (let i = 0; i < depths.length; i++) depths[i] = depths[i] <= reach ? depths[i] : 0;
  // A sharp end of a short obstacle creates a jump in the ray envelope. Clip
  // the approaching corner to a buildable splay instead of growing a narrow spike.
  for (let i = 1; i < depths.length; i++) depths[i] = Math.min(depths[i], depths[i - 1] + 2 * (xs[i] - xs[i - 1]));
  for (let i = depths.length - 2; i >= 0; i--) depths[i] = Math.min(depths[i], depths[i + 1] + 2 * (xs[i + 1] - xs[i]));
  const front = simplify(xs.map((t, i) => [t, depths[i]]), .012);
  for (const scale of [1, .97, .85]) {
    const run = front.map(([t, h]) => fromEdge(t, h * scale));
    const ring = [...core.slice(0, sideIndex + 1), ...run, ...core.slice(sideIndex + 1)];
    const unique = ring.filter((p, i) => distance(p, ring[(i + ring.length - 1) % ring.length]) > 1e-7);
    const polygon = unique.filter((p, i) => {
      const prev = unique[(i + unique.length - 1) % unique.length], next = unique[(i + 1) % unique.length];
      return distance(p, project(p, prev, next).point) > 1e-7;
    });
    if (area(polygon) - area(core) < Math.max(.22, span * .12) || !simpleRing(polygon) ||
        !fitsInside(polygon, site, wallClearance) || !clearsRoute(polygon, line, routeClearance) ||
        obstacles.some(r => overlaps(r, polygon))) continue;
    return polygon;
  }
  return core;
}
