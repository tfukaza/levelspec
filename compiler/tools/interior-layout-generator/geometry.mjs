import { contains as containsBoundary, distance, edges, project, segmentDistance, signedArea, simpleRing } from "../plaza-generator/geometry.mjs";

export { bounds, distance, edges, project, polygonCorners, segmentDistance, signedArea, simpleRing } from "../plaza-generator/geometry.mjs";
export const contains = (point, ring) => containsBoundary(point, edges(ring));
export const snap = value => Math.round(value * 1000) / 1000;
export const add = ([x, y], [u, v]) => [x + u, y + v];
export const sub = ([x, y], [u, v]) => [x - u, y - v];
export const scale = ([x, y], amount) => [x * amount, y * amount];
export const left = ([x, y]) => [-y, x];
export const cross = ([x, y], [u, v]) => x * v - y * u;
export const dot = ([x, y], [u, v]) => x * u + y * v;
export const unit = (a, b) => scale(sub(b, a), 1 / distance(a, b));
export const pointKey = p => p.join(",");
export const sortNumbers = values => [...new Set(values)].sort((a, b) => a - b);
export const insideLoops = (p, loops) => loops.reduce((inside, loop) => inside !== contains(p, loop), false);
export const edgeDistance = (p, sides) => Math.min(...sides.map(([a, b]) => distance(p, project(p, a, b).point)));

export function straightSection(a, b) {
  const axis = a[0] === b[0] ? 1 : 0;
  if (a[1 - axis] !== b[1 - axis] || a[axis] === b[axis]) return null;
  return { axis, at: a[1 - axis], lo: Math.min(a[axis], b[axis]), hi: Math.max(a[axis], b[axis]) };
}

export function crossSection(a, b) {
  if (a.axis !== b.axis || a.at !== b.at) return null;
  const lo = Math.max(a.lo, b.lo), hi = Math.min(a.hi, b.hi);
  return hi > lo ? { ...a, lo, hi } : null;
}

export const sectionPoint = ({ axis, at }, end) => axis === 0 ? [end, at] : [at, end];

export function sampleSegment(a, b, step = 0.18) {
  const count = Math.max(1, Math.ceil(distance(a, b) / step));
  return Array.from({ length: count + 1 }, (_, i) => add(a, scale(sub(b, a), i / count)));
}

function separatedLoops(a, b) {
  const sides = edges(b);
  return edges(a).every(([p, q]) => sides.every(([u, v]) => segmentDistance(p, q, u, v) > 1e-7));
}

export function roundedSamples(corners) {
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

function offsetCorner(ring, i, offset) {
  const current = ring[i], incoming = unit(ring.at(i - 1), current);
  const outgoing = unit(current, ring[(i + 1) % ring.length]);
  return add(current, scale(add(left(incoming), left(outgoing)), offset));
}

/** The inward lining leaves the original slab intact, including reentrant corners. */
export function fittedLoops(loops, offsets, convexRadius, concaveRadius) {
  for (const inset of offsets) {
    const result = loops.map(source => {
      const ring = source.map((_, i) => offsetCorner(source, i, inset));
      if (!simpleRing(ring) || Math.sign(signedArea(ring)) !== Math.sign(signedArea(source))) return null;
      const corners = ring.map((p, i) => {
        const prev = ring.at(i - 1), next = ring[(i + 1) % ring.length];
        const incoming = unit(prev, p), outgoing = unit(p, next);
        if (dot(unit(source.at(i - 1), source[i]), incoming) < .99 ||
            dot(unit(source[i], source[(i + 1) % source.length]), outgoing) < .99) return null;
        const turn = Math.sign(cross(incoming, outgoing));
        const radius = Math.min(turn > 0 ? convexRadius : concaveRadius,
          0.43 * distance(prev, p), 0.43 * distance(next, p), turn < 0 ? inset * 0.94 : Infinity);
        const a = add(p, scale(incoming, -radius)), b = add(p, scale(outgoing, radius));
        return { a, b, center: add(a, scale(left(incoming), turn * radius)), radius, turn };
      });
      if (corners.some(corner => !corner)) return null;
      const samples = roundedSamples(corners);
      if (samples.some(p => !insideLoops(p, loops))) return null;
      return { inset, corners, samples };
    });
    if (!result.every(Boolean)) continue;
    const [outer, ...holes] = result.map(loop => loop.samples);
    if (holes.every((hole, i) => contains(hole[0], outer) && separatedLoops(hole, outer) &&
      holes.slice(0, i).every(other => !contains(hole[0], other) && !contains(other[0], hole) &&
        separatedLoops(hole, other)))) return result;
  }
  return null;
}
