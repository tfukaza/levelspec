import { rounded, type PathSegment, type Point3 } from "./level-plan-source.ts";

export function planDistance(a: Point3, b: Point3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function interpolate(from: Point3, to: Point3, fraction: number): Point3 {
  return [
    from[0] + (to[0] - from[0]) * fraction,
    from[1] + (to[1] - from[1]) * fraction,
    from[2] + (to[2] - from[2]) * fraction,
  ];
}

/** The original node is the quadratic control, so both approaches stay tangent. */
export function connectWaypoints(points: readonly Point3[], setback: number): PathSegment[] {
  const segments: PathSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const corner = points[i];
    const after = points[i + 1];
    if (setback > 0 && after) {
      const before = points[i - 1];
      const approach = planDistance(before, corner);
      const departure = planDistance(corner, after);
      const cross = (corner[0] - before[0]) * (after[1] - corner[1])
        - (corner[1] - before[1]) * (after[0] - corner[0]);
      const inset = Math.min(setback, approach * 0.45, departure * 0.45);
      if (inset >= 0.005 && Math.abs(cross) > 0.001 * approach * departure) {
        const entry = interpolate(corner, before, inset / approach).map(rounded) as Point3;
        const exit = interpolate(corner, after, inset / departure).map(rounded) as Point3;
        segments.push({ to: entry }, { control: corner, to: exit });
        continue;
      }
    }
    segments.push({ to: corner });
  }
  return segments;
}

export function previewPath(start: Point3, segments: readonly PathSegment[]): Point3[] {
  const points = [start];
  let previous = start;
  for (const { to, control } of segments) {
    if (control) {
      for (let i = 1; i < 8; i++) {
        const fraction = i / 8;
        points.push(interpolate(interpolate(previous, control, fraction), interpolate(control, to, fraction), fraction));
      }
    }
    points.push(to);
    previous = to;
  }
  return points;
}
