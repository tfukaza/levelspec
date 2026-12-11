import type { ModelGuide, Point2 } from "../../studiospec/src/model-guide.ts";

export type Wing = "west" | "east";
const layouts: Record<Wing, Point2[][]> = {
  west: [
    [[-31, -17]],
    [
      [-30, -19.8],
      [-24.8, -21.25],
      [-21, -22],
    ],
    [
      [-15.25, -23.12],
      [-8, -22.85],
      [-4, -21],
    ],
    [
      [-2.82, -20.45],
      [-2, -19.7],
      [-2, -19],
    ],
    [[-2, 17]],
    [[-4, 19]],
    [[-25, 19]],
    [[-31, 16]],
    [[-31, -17]],
  ],
  east: [
    [[1, -16]],
    [
      [1.4, -17.62],
      [3.25, -18.12],
      [6.4, -18.92],
    ],
    [
      [12.7, -20.36],
      [21.65, -19.56],
      [28, -16.5],
    ],
    [
      [29.72, -15.67],
      [31, -14.35],
      [31, -13],
    ],
    [[31, 14]],
    [[26, 17]],
    [[4, 17]],
    [[1, 15]],
    [[1, -16]],
  ],
};
const clamp = (n: number) => Math.max(0, Math.min(1, n));
export function fit(wing: Wing, [x, y]: Point2, width: number, depth: number): Point2 {
  return [
    wing === "west" ? x - (width / 2) * clamp((-24 - x) / 7) : x + (width / 2) * clamp((x - 18) / 13),
    y + (y > 0 ? depth : 0),
  ];
}
export function wingGuide(wing: Wing, width: number, depth: number): ModelGuide {
  const [start, ...segments] = layouts[wing].map((row) => row.map((p) => fit(wing, p, width, depth)));
  return {
    start: start[0],
    closed: true,
    segments: segments.map((row) => ({
      to: row.at(-1)!,
      ...(row.length === 3 && { controls: [row[0], row[1]] as [Point2, Point2] }),
    })),
  };
}
const sub = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const dot = (a: Point2, b: Point2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Point2, b: Point2) => a[0] * b[1] - a[1] * b[0];
const mix = (a: Point2, b: Point2, t: number): Point2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const next = (ring: Point2[], i: number) => ring[(i + 1) % ring.length];
const previous = (ring: Point2[], i: number) => ring[(i + ring.length - 1) % ring.length];
export function sampleWing(guide: ModelGuide, tolerance: number): Point2[] {
  const output = [guide.start];
  function cubic(row: Point2[], level: number) {
    const a = row[0],
      b = row.at(-1)!,
      chord = sub(b, a),
      length = Math.hypot(...chord);
    const flat = row
      .slice(1, -1)
      .every((p) =>
        length > 1e-12
          ? Math.abs(cross(sub(p, a), chord)) / length <= tolerance
          : Math.hypot(...sub(p, a)) <= tolerance,
      );
    if (flat) {
      output.push(b);
      return;
    }
    if (level >= 20 || output.length > 16384) throw Error("Teal wing exceeds curve sampling budget.");
    const left = [a],
      right = [b];
    while (row.length > 1) {
      row = row.slice(1).map((p, i) => mix(row[i], p, 0.5));
      left.push(row[0]);
      right.unshift(row.at(-1)!);
    }
    cubic(left, level + 1);
    cubic(right, level + 1);
  }
  for (const segment of guide.segments) {
    if (segment.controls) cubic([output.at(-1)!, ...segment.controls, segment.to], 0);
    else output.push(segment.to);
  }
  return output.slice(0, -1);
}

/** Remove the less significant endpoint of very short clipped edges, retaining portal corners. */
export function cleanOutline(points: Point2[]): Point2[] {
  const ring = points.slice();
  const departure = (i: number) => {
    const a = previous(ring, i),
      v = sub(next(ring, i), a),
      p = sub(ring[i], a);
    const t = dot(v, v) ? clamp(dot(p, v) / dot(v, v)) : 0;
    return Math.hypot(...sub(ring[i], mix(a, next(ring, i), t)));
  };
  while (ring.length > 3) {
    const i = ring.findIndex((p, i) => Math.hypot(...sub(p, next(ring, i))) < 0.02);
    if (i < 0) break;
    const j = (i + 1) % ring.length;
    ring.splice(departure(i) <= departure(j) ? i : j, 1);
  }
  return ring;
}
function inward(a: Point2, b: Point2): Point2 {
  const [x, y] = sub(b, a),
    length = Math.hypot(x, y);
  return [-y / length, x / length];
}
function offset(p: Point2, n: Point2, d: number): Point2 {
  return [p[0] + n[0] * d, p[1] + n[1] * d];
}

/** Clip this convex wing against every inset side, pruning sides shorter than the inset. */
export function insetWing(ring: Point2[], distance: number): Point2[] {
  let output = ring;
  for (let i = 0; i < ring.length; i++) {
    const from = ring[i],
      normal = inward(from, next(ring, i)),
      result: Point2[] = [];
    for (let j = 0; j < output.length; j++) {
      const a = output[j],
        b = next(output, j),
        da = dot(sub(a, from), normal) - distance,
        db = dot(sub(b, from), normal) - distance;
      const insideA = da >= 0, insideB = db >= 0;
      if (insideA) result.push(a);
      if (insideA !== insideB) result.push(mix(a, b, da / (da - db)));
    }
    output = result;
  }
  return cleanOutline(output);
}
/** At a 24 cm paving offset the four-segment circle leaves a chamfer at each convex turn. */
export function paving(ring: Point2[]): Point2[] {
  return cleanOutline(
    ring.flatMap((p, i) => {
      const a = inward(previous(ring, i), p),
        b = inward(p, next(ring, i));
      const turn = Math.atan2(cross(a, b), dot(a, b));
      const result = [offset(p, a, -0.24)];
      if (turn > Math.PI / 2 + 1e-12) result.push(offset(p, [-a[1], a[0]], -0.24));
      result.push(offset(p, b, -0.24));
      return result;
    }),
  );
}
export function entrance(ring: Point2[], left: number, right: number, back: number): Point2[] {
  const result: Point2[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i],
      b = next(ring, i);
    if (!(a[0] > left && a[0] < right && a[1] < back)) result.push(a);
    if (a[1] >= back || b[1] >= back || b[0] <= a[0]) continue;
    const at = (x: number): Point2 => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];
    if (a[0] <= left && b[0] > left) result.push(at(left), [left, back]);
    if (a[0] < right && b[0] >= right) result.push([right, back], at(right));
  }
  return cleanOutline(result);
}
