import { area, bounds, distance, edges, lerp, offset, rectangle, signedArea, type Point } from "./geometry.ts";

/** True for an inward corner, ignoring sub-millimeter noise at straight joints. */
export function hasNotch(ring: Point[]) {
  const turn = Math.sign(signedArea(ring));
  return ring.some((p, i) => {
    const a = ring.at(i - 1)!, b = ring[(i + 1) % ring.length];
    const cross = (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]);
    return turn * cross < -.001 * distance(a, b);
  });
}

/** Follow a broad splay. Reject acute tips, short returns and thin remnants. */
export function hasUsableCorners(ring: Point[]) {
  return ring.length >= 3 && ring.length <= 6 && !hasNotch(ring) && ring.every((p, i) => {
    const a = ring.at(i - 1)!, b = ring[(i + 1) % ring.length];
    const dot = (a[0] - p[0]) * (b[0] - p[0]) + (a[1] - p[1]) * (b[1] - p[1]);
    return distance(a, p) >= 1.8 && dot <= .6 * distance(a, p) * distance(b, p);
  });
}

/**
 * Fit a straight-sided plot inside a clipped cell. Sweep strips parallel to
 * the site frontage. Between vertex stations each wall is linear, so its
 * limiting height is at a strip end. Intersect those height ranges to find
 * full rectangles that leave the irregular remnants as paving.
 */
function inscribedBlock(ring: Point[], axis: number) {
  const local = ring.map(p => offset([0, 0], -axis, ...p));
  const { min, width } = bounds(local);
  const sides = edges(local);
  const stations = new Set(local.map(p => p[0]));
  // Extra cuts let us stop partway along a long diagonal wall.
  for (let i = 1; i < 12; i++) stations.add(min[0] + i * width / 12);
  const xs = [...stations].sort((a, b) => a - b).filter((x, i, all) => i === 0 || x - all[i-1] > 1e-7);
  const strips = xs.slice(1).map((right, i) => {
    const left = xs[i], middle = (left + right) / 2;
    const walls = sides.filter(([a, b]) => (a[0] > middle) !== (b[0] > middle)).map(([a, b]) => {
      const y = (x: number) => lerp(a, b, (x - a[0]) / (b[0] - a[0]))[1];
      return { start: y(left), end: y(right) };
    }).sort((a, b) => a.start + a.end - b.start - b.end);
    // A notch can split a strip. Never bridge the missing part.
    if (walls.length !== 2) return;
    return { low: Math.max(walls[0].start, walls[0].end), high: Math.min(walls[1].start, walls[1].end) };
  });
  let best: Point[] = [];
  let score = 0;
  for (const [i, left] of xs.entries()) {
    let bottom = -Infinity, top = Infinity;
    for (let j = i; j < strips.length; j++) {
      const strip = strips[j];
      if (!strip) break;
      top = Math.min(top, strip.high);
      bottom = Math.max(bottom, strip.low);
      const w = xs[j + 1] - left, h = top - bottom;
      if (h < 1.8) break;
      if (w < 1.8 || w * h <= score) continue;
      score = w * h;
      const center = offset([0, 0], axis, left + w / 2, bottom + h / 2);
      best = rectangle(center, axis, [w, h]);
    }
  }
  return best;
}

/** Keep the shortest side usable. Try the long face of a skew plot if needed. */
export function regularBlock(ring: Point[], frontage: number) {
  const aligned = inscribedBlock(ring, frontage);
  if (area(aligned) >= area(ring) * .64) return aligned;
  const [a,b] = edges(ring).sort((a,b) => distance(...b) - distance(...a))[0];
  const along = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const skew = inscribedBlock(ring, along);
  return area(skew) > area(aligned) ? skew : aligned;
}
