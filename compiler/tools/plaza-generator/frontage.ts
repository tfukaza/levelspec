import type { BridgeLanding, GardenContext, GardenForm, GardenPlanting, Walk } from "./garden-types.ts";
import type { Point, Edge } from "./geometry.ts";
import {
  distance,
  lerp,
  offset,
  overlaps,
  polyline,
  project,
  raySpan,
  segmentDistance,
  signedArea,
  simpleRing,
  simplify,
} from "./geometry.ts";

const heading = (a: Point, b: Point) => Math.atan2(b[1] - a[1], b[0] - a[0]);
export function terraceGardens(site: Edge[], treatment: BridgeLanding, context: GardenContext, planting: GardenPlanting) {
  const { landing, bridge, landingWidth, bridgeWidth, thresholdLength } = treatment;
  const origin = landing[0];
  const unit = ([a, b]: Edge): Point => [(b[0] - a[0]) / distance(a, b), (b[1] - a[1]) / distance(a, b)];
  const u = unit(bridge);
  const v = unit(landing);
  const point = ([x, y]: Point): Point => [origin[0] + u[0] * x + v[0] * y, origin[1] + u[1] * x + v[1] * y];
  const local = (p: Point, axis: Point) => (p[0] - origin[0]) * axis[0] + (p[1] - origin[1]) * axis[1];
  const gate = site.find(
    ([a, b]) =>
      distance(origin, project(origin, a, b).point) < 0.02 && Math.abs(local(a, v) - local(b, v)) < 0.02,
  );
  if (!gate) return false;
  const head = context.inset;
  const left = Math.min(...gate.map((p) => local(p, u))) + head;
  const right = Math.max(...gate.map((p) => local(p, u))) - head;
  const back = raySpan(origin, heading(...landing), site) - head;
  if (!Number.isFinite(back)) return false;
  const bridgeAt = local(bridge[0], v);
  const depth = Math.min(context.depth, -left - landingWidth * 0.83, right - landingWidth * 0.83);
  if (depth < 0.85 || bridgeAt < thresholdLength + depth || back - bridgeAt < depth + bridgeWidth) return false;
  const notch = Math.min(depth * 0.3, 0.55);
  const innerL = left + depth,
    innerR = right - depth;
  const flare = Math.max(
    0,
    Math.min(depth * 0.45, -innerL - landingWidth * 0.71, innerR - landingWidth * 0.71),
  );
  const upperEnd = bridgeAt - bridgeWidth / 2 - head;
  const lowerStart = bridgeAt + bridgeWidth / 2 + head;
  const seatHeight = Math.max(head + 0.5, thresholdLength - flare);
  // Terminate at the bridge abutments with a flat sill and a clipped corner;
  // the continuous rear bed returns around a three-sided, chamfered landing.
  const upper = (end: number): Point[] => [
    [left, head],
    [left, end],
    [innerL - notch, end],
    [innerL, end - notch],
    [innerL, seatHeight + flare],
    [innerL + flare, seatHeight],
    [innerL + flare, head],
  ];
  const lower: Point[] = [
    [right, head],
    [right, back],
    [left, back],
    [left, lowerStart],
    [innerL - notch, lowerStart],
    [innerL, lowerStart + notch],
    [innerL, back - depth - notch],
    [innerL - notch, back - depth],
    [innerR + notch, back - depth],
    [innerR, back - depth - notch],
    [innerR, seatHeight + flare],
    [innerR - flare, seatHeight],
    [innerR - flare, head],
  ];
  const form = (outline: Point[], rows: Point[][]): GardenForm => ({
    kind: "edge",
    depth,
    polygon: simplify(outline.map(point), 0.001),
    treeRows: rows.map((row) => row.map(point)),
  });
  const flankL = left + depth / 2,
    flankR = right - depth / 2;
  const rear = form(lower, [
    [
      [flankR, head],
      [flankR, back - depth / 2],
      [flankL, back - depth / 2],
      [flankL, lowerStart],
    ],
  ]);
  if (!simpleRing(rear.polygon) || !planting.fits(rear.polygon)) return false;
  for (let retreat = 0; retreat <= landingWidth; retreat += 0.15) {
    const end = upperEnd - retreat;
    if (end - notch <= seatHeight + flare) break;
    const front = form(upper(end), [
      [
        [flankL, head],
        [flankL, end],
      ],
    ]);
    if (simpleRing(front.polygon) && planting.fits(front.polygon) && !overlaps(front.polygon, rear.polygon)) {
      planting.add(front);
      planting.add(rear);
      return true;
    }
  }
  return false;
}

// Fillet the actual two garden frontages. Their straight offsets, tangent points
// and meeting point belong to the bed; the traffic radius is a separate decision.
function cornerFrontage(start: Point, end: Point, approach: number, departure: number, targetRadius: number, minimumDepth: number, back: Point[], fits: (polygon: Point[]) => boolean) {
  const cross = (a: Point, b: Point) => a[0] * b[1] - a[1] * b[0];
  const u: Point = [Math.cos(approach), Math.sin(approach)];
  const v: Point = [Math.cos(departure), Math.sin(departure)];
  const det = cross(u, v);
  const turn = Math.atan2(det, u[0] * v[0] + u[1] * v[1]);
  if (Math.abs(det) < 0.5) return null;
  const gap: Point = [end[0] - start[0], end[1] - start[1]];
  const runIn = cross(gap, v) / det;
  const runOut = cross(u, gap) / det;
  const corner = offset(start, approach, runIn, 0);
  const tangent = Math.tan(Math.abs(turn) / 2);
  const maxRadius = Math.min(targetRadius, (Math.min(runIn, runOut) - 0.5) / tangent);
  const wall = back.slice(1).map((b, i) => [back[i], b]);
  // Reduce the radius when a reentrant site corner would pinch the rooted soil.
  for (let radius = maxRadius; radius >= 1.35; radius *= 0.84) {
    const reach = radius * tangent;
    const a = offset(corner, approach, -reach, 0);
    const b = offset(corner, departure, reach, 0);
    const center = offset(a, approach, 0, Math.sign(turn) * radius);
    const angle0 = heading(center, a);
    const count = Math.max(6, Math.ceil(Math.abs(turn) / (2 * Math.acos(1 - 0.012 / radius))));
    const arc = Array.from({ length: count + 1 }, (_, i) =>
      i === 0 ? a : i === count ? b : offset(center, angle0 + (turn * i) / count, radius, 0),
    );
    const depthOK = arc
      .slice(1)
      .every((p, i) => wall.every(([c, d]) => segmentDistance(arc[i], p, c, d) >= minimumDepth));
    const face = [start, ...arc, end];
    if (depthOK && fits(face)) return face;
  }
  return null;
}

export function parallelGardens(site: Edge[], line: Walk, pavingWidth: number, context: GardenContext, planting: GardenPlanting) {
  const path = [line.segments[0].a, ...line.segments.map((s) => s.b)];
  const normal = (a: Point, b: Point): Point => [(a[1] - b[1]) / distance(a, b), (b[0] - a[0]) / distance(a, b)];
  const shift = (point: Point, a: Point, b: Point, amount: number): Point => {
    const divisor = 1 + a[0] * b[0] + a[1] * b[1];
    if (divisor < 0.1) return point;
    return [point[0] + (amount * (a[0] + b[0])) / divisor, point[1] + (amount * (a[1] + b[1])) / divisor];
  };
  const siteNormals = site.map(([a, b]) => normal(a, b));
  const routeNormals = line.segments.map(({ a, b }) => normal(a, b));
  const last = path.length - 1;
  const gates = [path[0], path[last]].map((gate, i) =>
    site.findIndex(
      ([a, b]) =>
        distance(gate, project(gate, a, b).point) < 0.02 &&
        Math.abs(Math.cos(heading(a, b) - line.at(i * line.length).angle)) < 0.015,
    ),
  );
  if (gates.includes(-1) || gates[0] === gates[1]) return false;
  const winding = Math.sign(signedArea(site.map(([p]) => p)));
  const mod = (i: number) => (i + site.length) % site.length;
  const forms: GardenForm[] = [];
  for (const step of [-1, 1]) {
    const back: Point[] = [];
    let i = mod(gates[0] + (step > 0 ? 1 : 0));
    const end = mod(gates[1] + (step > 0 ? 0 : 1));
    for (;;) {
      back.push(shift(site[i][0], siteNormals[mod(i - 1)], siteNormals[i], winding * context.inset));
      if (i === end) break;
      i = mod(i + step);
    }
    if (back.length < 2) return false;
    const sideOfGate = (p: Point, i: number) => {
      const n = i === 0 ? routeNormals[0] : routeNormals.at(-1)!;
      return (p[0] - path[i][0]) * n[0] + (p[1] - path[i][1]) * n[1];
    };
    const startSpan = sideOfGate(back[0], 0),
      endSpan = sideOfGate(back.at(-1)!, last);
    if (startSpan * endSpan <= 0) return false;
    const bend = Math.sin(line.at(line.length).angle - line.at(0).angle);
    const insideTurn = bend * Math.sign(startSpan) > 0.5;
    const approach = line.at(0).angle;
    const departure = line.at(line.length).angle;
    const faceFits = (f: Point[]) => {
      const polygon = [...back, ...f.slice().reverse()];
      return (
        simpleRing(polygon) && planting.fits(polygon) && forms.every((form) => !overlaps(polygon, form.polygon))
      );
    };
    let face;
    // A single turning sweep has no reversal of curvature. Leave composite or
    // winding imported routes to the general boundary-following fit below.
    const turns = routeNormals.slice(1).map((n, i) => routeNormals[i][0] * n[1] - routeNormals[i][1] * n[0]);
    if (Math.abs(bend) > 0.5 && turns.every((t) => t * Math.sign(bend) >= -1e-6)) {
      const side = Math.sign(startSpan);
      const spacing = (s: number) => Math.min(Math.abs(s) - context.depth, pavingWidth / 2 + (insideTurn ? 5.7 : 2.55));
      const front = offset(path[0], approach, context.inset, side * spacing(startSpan));
      const rear = offset(path[last], departure, -context.inset, side * spacing(endSpan));
      face = cornerFrontage(
        front,
        rear,
        approach,
        departure,
        pavingWidth * (insideTurn ? 1.32 : 1.38),
        Math.min(context.depth * 0.43, 1.25),
        back,
        faceFits,
      );
      if (!face) return false;
    } else {
      const setback = Math.min(Math.abs(startSpan), Math.abs(endSpan)) - context.depth;
      if (setback <= pavingWidth / 2 + 0.8) return false;
      const distanceToCurb = Math.sign(startSpan) * setback;
      face = path.map((p, i) =>
        shift(p, routeNormals[Math.max(0, i - 1)], routeNormals[Math.min(last - 1, i)], distanceToCurb),
      );
      face[0] = offset(face[0], approach, context.inset, 0);
      face[last] = offset(face[last], departure, -context.inset, 0);
      if (!faceFits(face)) return false;
    }
    const polygon = [...back, ...face.slice().reverse()];
    const outside = polyline(back),
      inside = polyline(face);
    const steps = Math.ceil(outside.length / 1.4);
    const row = Array.from({ length: steps + 1 }, (_, j) =>
      lerp(outside.at((outside.length * j) / steps).point, inside.at((inside.length * j) / steps).point, 0.5),
    );
    forms.push({ kind: "edge", polygon, depth: context.depth, treeRows: [row] });
  }
  for (const form of forms) planting.add(form);
  return true;
}
