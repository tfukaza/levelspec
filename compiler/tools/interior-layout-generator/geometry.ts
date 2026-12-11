import type { Point, Edge, Corner, Section, Lining } from "./interior-types.ts";

import { contains as containsBoundary, distance, edges, project, segmentDistance, signedArea, simpleRing } from "../plaza-generator/geometry.ts";

export { bounds, distance, edges, project, polygonCorners, segmentDistance, signedArea, simpleRing } from "../plaza-generator/geometry.ts";
export const contains = (point: Point, ring: Point[]) => containsBoundary(point, edges(ring));
export const snap = (value: number) => Math.round(value * 1000) / 1000;
export const add = ([x, y]: Point, [u, v]: Point): Point => [x + u, y + v];
export const sub = ([x, y]: Point, [u, v]: Point): Point => [x - u, y - v];
export const scale = ([x, y]: Point, amount: number): Point => [x * amount, y * amount];
export const left = ([x, y]: Point): Point => [-y, x];
export const cross = ([x, y]: Point, [u, v]: Point) => x * v - y * u;
export const dot = ([x, y]: Point, [u, v]: Point) => x * u + y * v;
export const unit = (a: Point, b: Point) => scale(sub(b, a), 1 / distance(a, b));
export const pointKey = (p: Point) => p.join(",");
export const sortNumbers = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
export const insideLoops = (p: Point, loops: Point[][]) => loops.reduce((inside, loop) => inside !== contains(p, loop), false);
export const edgeDistance = (p: Point, sides: Edge[]) => Math.min(...sides.map(([a, b]) => distance(p, project(p, a, b).point)));

export function straightSection(a: Point, b: Point) {
  const axis = a[0] === b[0] ? 1 : 0;
  if (a[1 - axis] !== b[1 - axis] || a[axis] === b[axis]) return null;
  return { axis, at: a[1 - axis], lo: Math.min(a[axis], b[axis]), hi: Math.max(a[axis], b[axis]) };
}

export function crossSection(a: Section, b: Section) {
  if (a.axis !== b.axis || a.at !== b.at) return null;
  const lo = Math.max(a.lo, b.lo), hi = Math.min(a.hi, b.hi);
  return hi > lo ? { ...a, lo, hi } : null;
}

export const sectionPoint = ({ axis, at }: Pick<Section, "axis" | "at">, end: number): Point => axis === 0 ? [end, at] : [at, end];

export function sampleSegment(a: Point, b: Point, step = 0.18) {
  const count = Math.max(1, Math.ceil(distance(a, b) / step));
  return Array.from({ length: count + 1 }, (_, i) => add(a, scale(sub(b, a), i / count)));
}

function separatedLoops(a: Point[], b: Point[]) {
  const sides = edges(b);
  return edges(a).every(([p, q]) => sides.every(([u, v]) => segmentDistance(p, q, u, v) > 1e-7));
}

export function roundedSamples(corners: Corner[]) {
  return corners.flatMap(({ a, b, center, turn, radius }, i) => {
    const angle = Math.atan2(a[1] - center[1], a[0] - center[0]);
    const count = Math.max(3, Math.ceil(radius * Math.PI / .18));
    const arc = Array.from({ length: count }, (_, j) => {
      const t = angle + turn * Math.PI * j / (2 * count);
      return add(center, [radius * Math.cos(t), radius * Math.sin(t)]);
    });
    return arc.concat(sampleSegment(b, corners[(i + 1) % corners.length].a).slice(0, -1));
  });
}

function offsetCorner(ring: Point[], i: number, offset: number) {
  const current = ring[i], incoming = unit(ring.at(i - 1)!, current);
  const outgoing = unit(current, ring[(i + 1) % ring.length]);
  return add(current, scale(add(left(incoming), left(outgoing)), offset));
}

/** The inward lining leaves the original slab intact, including reentrant corners. */
export function fittedLoops(loops: Point[][], offsets: number[], convexRadius: number, concaveRadius: number) {
  for (const inset of offsets) {
    const result = loops.map((source): Lining | null => {
      const ring = source.map((_, i) => offsetCorner(source, i, inset));
      if (!simpleRing(ring) || Math.sign(signedArea(ring)) !== Math.sign(signedArea(source))) return null;
      const corners = ring.map((p, i) => {
        const prev = ring.at(i - 1)!, next = ring[(i + 1) % ring.length];
        const incoming = unit(prev, p), outgoing = unit(p, next);
        if (dot(unit(source.at(i - 1)!, source[i]), incoming) < .99 ||
            dot(unit(source[i], source[(i + 1) % source.length]), outgoing) < .99) return null;
        const turn = Math.sign(cross(incoming, outgoing));
        const radius = Math.min(turn > 0 ? convexRadius : concaveRadius,
          0.43 * distance(prev, p), 0.43 * distance(next, p), turn < 0 ? inset * 0.94 : Infinity);
        const a = add(p, scale(incoming, -radius)), b = add(p, scale(outgoing, radius));
        return { a, b, center: add(a, scale(left(incoming), turn * radius)), radius, turn };
      });
      if (!corners.every(corner => corner !== null)) return null;
      const samples = roundedSamples(corners);
      if (samples.some(p => !insideLoops(p, loops))) return null;
      return { inset, corners, samples };
    });
    if (!result.every(loop => loop !== null)) continue;
    const [outer, ...holes] = result.map(loop => loop.samples);
    if (holes.every((hole, i) => contains(hole[0], outer) && separatedLoops(hole, outer) &&
      holes.slice(0, i).every(other => !contains(hole[0], other) && !contains(other[0], hole) &&
        separatedLoops(hole, other)))) return result;
  }
  return null;
}
