import type {PlazaProp} from "./plan-types.ts";
export type Point = [number, number];
export type Edge = [Point, Point];
type Segment = { a: Point; b: Point; start: number; span: number };
export const epsilon = 1e-7;
export const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const edges = (ring: Point[]): Edge[] => ring.map((point, index) => [point, ring[(index + 1) % ring.length]]);
const cross = (a: Point, b: Point, p: Point) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

export function bounds(points: Point[]) {
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const min: Point = [Math.min(...xs), Math.min(...ys)];
  const max: Point = [Math.max(...xs), Math.max(...ys)];
  return { min, max, width: max[0] - min[0], height: max[1] - min[1] };
}

export function project(point: Point, a: Point, b: Point) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSquared = dx * dx + dy * dy;
  const fraction = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1,
    ((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / lengthSquared));
  return { point: lerp(a, b, fraction), fraction };
}

function intersects(a: Point, b: Point, c: Point, d: Point) {
  if (Math.max(a[0], b[0]) + epsilon < Math.min(c[0], d[0]) ||
      Math.max(c[0], d[0]) + epsilon < Math.min(a[0], b[0]) ||
      Math.max(a[1], b[1]) + epsilon < Math.min(c[1], d[1]) ||
      Math.max(c[1], d[1]) + epsilon < Math.min(a[1], b[1])) return false;
  const side = (value: number) => Math.abs(value) < epsilon ? 0 : Math.sign(value);
  return side(cross(a, b, c)) * side(cross(a, b, d)) <= 0 &&
    side(cross(c, d, a)) * side(cross(c, d, b)) <= 0;
}

export function segmentDistance(a: Point, b: Point, c: Point, d: Point) {
  if (intersects(a, b, c, d)) return 0;
  return Math.min(distance(a, project(a, c, d).point), distance(b, project(b, c, d).point),
    distance(c, project(c, a, b).point), distance(d, project(d, a, b).point));
}

export function contains(point: Point, boundary: Edge[]) {
  const [x, y] = point;
  let inside = false;
  for (const [a, b] of boundary) {
    if ((a[1] > y) !== (b[1] > y) && x < a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])) {
      inside = !inside;
    }
  }
  return inside;
}

export const signedArea = (ring: Point[]) =>
  edges(ring).reduce((sum, [[ax, ay], [bx, by]]) => sum + ax * by - ay * bx, 0) / 2;
export const area = (ring: Point[]) => Math.abs(signedArea(ring));

export function polygonCorners(ring: Point[]) {
  return ring.filter((point, i) =>
    distance(point, project(point, ring.at(i - 1)!, ring[(i + 1) % ring.length]).point) > epsilon);
}

export function simpleRing(ring: Point[]) {
  const sides = edges(ring);
  if (sides.length < 3 || sides.some(([a, b]) => distance(a, b) < epsilon)) return false;
  return sides.every(([a, b], i) => {
    const previous = ring[(i + ring.length - 1) % ring.length];
    // Consecutive collinear edges may continue straight, but may never double back.
    if (Math.abs(cross(previous, a, b)) < epsilon &&
        (previous[0] - a[0]) * (b[0] - a[0]) + (previous[1] - a[1]) * (b[1] - a[1]) > 0) return false;
    return !sides.slice(i + 2, i === 0 ? -1 : undefined).some(([c, d]) => intersects(a, b, c, d));
  }) && area(ring) > epsilon;
}

export function simplify(points: Point[], tolerance: number) {
  const kept = new Set([0, points.length - 1]);
  const spans = [[0, points.length - 1]];
  while (spans.length) {
    const [start, end] = spans.pop()!;
    let farthest = tolerance;
    let split = start;
    for (let index = start + 1; index < end; index++) {
      const delta = distance(points[index], project(points[index], points[start], points[end]).point);
      if (delta > farthest) {
        farthest = delta;
        split = index;
      }
    }
    if (split !== start) {
      kept.add(split);
      spans.push([start, split], [split, end]);
    }
  }
  return points.filter((_, index) => kept.has(index));
}

export function polyline(points: Point[]) {
  const segments: Segment[] = [];
  let length = 0;
  for (let index = 1; index < points.length; index++) {
    const a = points[index - 1];
    const b = points[index];
    const span = distance(a, b);
    if (span <= epsilon) continue;
    segments.push({ a, b, start: length, span });
    length += span;
  }
  return {
    length,
    segments,
    nearest(point: Point) {
      let best = { point: points[0], along: 0, distance: Infinity };
      for (const { a, b, start, span } of segments) {
        const hit = project(point, a, b);
        const gap = distance(point, hit.point);
        if (gap < best.distance) best = { point: hit.point, distance: gap, along: start + span * hit.fraction };
      }
      return best;
    },
    at(along: number) {
      const clamped = Math.max(0, Math.min(along, length));
      const segment = segments.find(({ start, span }) => clamped <= start + span) ?? segments.at(-1)!;
      const { a, b, start, span } = segment;
      return {
        point: lerp(a, b, (clamped - start) / span),
        angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
      };
    },
  };
}

export function offset(point: Point, angle: number, x: number, y: number): Point {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return [point[0] + x * cos - y * sin, point[1] + x * sin + y * cos];
}

export function rectangle(center: Point, angle: number, [width, depth]: Point): Point[] {
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) =>
    offset(center, angle, x * width / 2, y * depth / 2));
}

export function overlaps(a: Point[], b: Point[]) {
  const sides = edges(a);
  const others = edges(b);
  return contains(a[0], others) || contains(b[0], sides) ||
    sides.some(([p, q]) => others.some(([r, s]) => intersects(p, q, r, s)));
}

export function fitsInside(ring: Point[], boundary: Edge[], clearance: number) {
  return ring.every((point) => contains(point, boundary)) &&
    edges(ring).every(([a, b]) => boundary.every(([c, d]) => segmentDistance(a, b, c, d) >= clearance));
}

export function clearsRoute(ring: Point[], line: ReturnType<typeof polyline>, clearance: number) {
  const perimeter = edges(ring);
  return !contains(line.segments[0].a, perimeter) &&
    perimeter.every(([a, b]) => line.segments.every(({ a: c, b: d }) => segmentDistance(a, b, c, d) >= clearance));
}

export function makeProp(role: string, center: Point, rotationRadians: number, dimensions: Point, region: string): PlazaProp {
  return { role, center, rotationRadians, footprint: rectangle(center, rotationRadians, dimensions), region };
}

export function raySpan(start: Point, angle: number, perimeter: Edge[]) {
  const dx = Math.cos(angle), dy = Math.sin(angle);
  let hit = Infinity;
  for (const [a, b] of perimeter) {
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const det = dx * ey - dy * ex;
    if (Math.abs(det) < 1e-8) continue;
    const x = a[0] - start[0], y = a[1] - start[1];
    const along = (x * ey - y * ex) / det;
    const t = (x * dy - y * dx) / det;
    if (along > 1e-6 && t >= -epsilon && t <= 1 + epsilon) hit = Math.min(hit, along);
  }
  return hit;
}
