import type { Point,Edge } from "./geometry.ts";
type Frame = NonNullable<ReturnType<typeof portalFrame>>;
type ClearGate = (position:Point)=>boolean;
import { bounds, contains, distance, edges, epsilon, lerp, project, segmentDistance, signedArea } from "./geometry.ts";
import { arcSegments, roadExcursions, shiftedFrontages } from "./road-shapes.ts";

function clearOf(a: Point, b: Point, boundary: Edge[], clearance: number) {
  const minX = Math.min(a[0], b[0]) - clearance;
  const minY = Math.min(a[1], b[1]) - clearance;
  const maxX = Math.max(a[0], b[0]) + clearance;
  const maxY = Math.max(a[1], b[1]) + clearance;
  return boundary.every(([c, d]) => Math.max(c[0], d[0]) <= minX || Math.max(c[1], d[1]) <= minY ||
    Math.min(c[0], d[0]) >= maxX || Math.min(c[1], d[1]) >= maxY ||
    segmentDistance(a, b, c, d) >= clearance - epsilon);
}

function insideSegment(a: Point, b: Point, boundary: Edge[]) {
  // Entrance leads start on the boundary. Split at every contact so a lead
  // cannot leave and re-enter a concave site between its endpoints.
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const cuts = [0, 1];
  for (const [c, d] of boundary) {
    const [ex, ey] = [d[0] - c[0], d[1] - c[1]];
    const [sx, sy] = [c[0] - a[0], c[1] - a[1]];
    const divisor = dx * ey - dy * ex;
    if (Math.abs(divisor) <= epsilon) {
      if (Math.abs(sx * dy - sy * dx) <= epsilon) cuts.push(project(c, a, b).fraction, project(d, a, b).fraction);
      continue;
    }
    const t = (sx * ey - sy * ex) / divisor;
    const u = (sx * dy - sy * dx) / divisor;
    if (t > epsilon && t < 1 - epsilon && u >= -epsilon && u <= 1 + epsilon) cuts.push(t);
  }
  cuts.sort((p, q) => p - q);
  return cuts.every((t, i) => {
    if (i === 0 || t - cuts[i - 1] <= epsilon) return true;
    const mid = lerp(a, b, (t + cuts[i - 1]) / 2);
    return contains(mid, boundary) && clearOf(mid, mid, boundary, epsilon * 2);
  });
}

function trimAtEntrance(boundary: Edge[], center: Point, openingRadius: number): Edge[] {
  return boundary.flatMap(([a, b]) => {
    const length = distance(a, b);
    const dx = (b[0] - a[0]) / length;
    const dy = (b[1] - a[1]) / length;
    const [sx, sy] = [center[0] - a[0], center[1] - a[1]];
    const offset = sx * dy - sy * dx;
    if (Math.abs(offset) >= openingRadius) return [[a, b]];
    const along = sx * dx + sy * dy;
    const half = Math.sqrt(openingRadius ** 2 - offset ** 2);
    const enter = (along - half) / length;
    const exit = (along + half) / length;
    if (enter >= 1 || exit <= 0) return [[a, b]];
    const pieces: Edge[] = [];
    if (enter > epsilon) pieces.push([a, lerp(a, b, enter)]);
    if (exit < 1 - epsilon) pieces.push([lerp(a, b, exit), b]);
    return pieces;
  });
}

const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1];
const delta = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]];
const routeLength = (path: Point[]) => path.slice(1).reduce((sum, point, i) => sum + distance(path[i], point), 0);
const orthogonalNeighbors = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const neighbors = [...orthogonalNeighbors, [1, 1], [-1, 1], [-1, -1], [1, -1]];

function inwardNormal(point: Point, boundary: Edge[], inward: number): Point {
  const edgeGap = ([a, b]: Edge) => distance(point, project(point, a, b).point);
  const [a, b] = boundary.reduce((best, side) => edgeGap(side) < edgeGap(best) ? side : best);
  const span = distance(a, b);
  return [(a[1] - b[1]) * inward / span, (b[0] - a[0]) * inward / span];
}

function uniqueLevels(values: number[]) {
  return values.sort((a, b) => a - b).filter((value, i) => !i || value - values[i - 1] > epsilon);
}

function guideLevels(walls: number[], end: number, half: number) {
  walls = uniqueLevels(walls);
  const levels = walls.flatMap((wall, i) => i
    ? [wall - half, wall + half, (walls[i - 1] + wall) / 2]
    : [wall + half]);
  return uniqueLevels([...levels, 0, end]);
}

function portalFrame(ring: Point[], a: Point, b: Point, boundary: Edge[]) {
  const inward = Math.sign(signedArea(ring));
  const normal = inwardNormal(a, boundary, inward);
  const tangent: Point = [-normal[1], normal[0]];
  const normalB = inwardNormal(b, boundary, inward);
  const normalComponents = [dot(normalB, normal), dot(normalB, tangent)];
  const axisB = Math.abs(normalComponents[0]) > Math.abs(normalComponents[1]) ? 0 : 1;
  if (Math.abs(normalComponents[1 - axisB]) > epsilon) return null;
  // Use a guide grid only where the footprint overwhelmingly shares the gate axes.
  let length = 0;
  let alignedLength = 0;
  for (const [u, v] of boundary) {
    const segment = delta(v, u);
    const span = Math.hypot(...segment);
    length += span;
    if (Math.min(Math.abs(dot(segment, normal)), Math.abs(dot(segment, tangent))) <= span * 0.025) {
      alignedLength += span;
    }
  }
  if (alignedLength < length * 0.82) return null;
  const projectToFrame = (point: Point): Point => [dot(delta(point, a), normal), dot(delta(point, a), tangent)];
  return {
    vertices: ring.map(projectToFrame),
    finish: projectToFrame(b),
    axisB,
    directionB: Math.sign(normalComponents[axisB]),
    toWorld: (x: number, y: number): Point => [a[0] + x * normal[0] + y * tangent[0], a[1] + x * normal[1] + y * tangent[1]],
  };
}

function sharedTrunk(frame: Frame, levels: number[], boundary: Edge[], width: number, clearGateA: ClearGate, clearGateB: ClearGate) {
  const [endX, endY] = frame.finish;
  const half = width / 2;
  if (frame.axisB !== 0 || frame.directionB !== 1 || Math.abs(endY) < width) return null;
  const firstDepth = Math.max(0, endX);
  const targetRoom = Math.min(width * 1.8, Math.abs(endY) * 0.58);
  let best = null;
  let bestCost = Infinity;
  for (const station of uniqueLevels([...levels, firstDepth + targetRoom, firstDepth + width])) {
    if (station < firstDepth + half - epsilon) continue;
    const first = frame.toWorld(station, 0);
    const last = frame.toWorld(station, endY);
    if (!clearGateA(first) || !clearGateB(last)) continue;
    const room = Math.min(...boundary.map(([a, b]) => segmentDistance(first, last, a, b)));
    if (room < half - epsilon) continue;
    const cost = station * 2 - endX + Math.abs(endY) + 3 * Math.max(0, targetRoom - room);
    if (cost >= bestCost) continue;
    best = [first, last];
    bestCost = cost;
  }
  return best;
}

function portalGraph(frame: Frame, xs: number[], ys: number[], boundary: Edge[], width: number, clearGateA: ClearGate, clearGateB: ClearGate) {
  const half = width / 2;
  const size = xs.length * ys.length;
  if (size > 4500) return null;
  const index = (x: number, y: number) => y * xs.length + x;
  const axes = [xs, ys];
  const locate = (values: number[], goal: number) => values.findIndex((value) => Math.abs(value - goal) < epsilon);
  const aGrid:Point = [locate(xs, 0), locate(ys, 0)];
  const bGrid:Point = [locate(xs, frame.finish[0]), locate(ys, frame.finish[1])];
  const point = Array.from({ length: size }, (_, i) => frame.toWorld(xs[i % xs.length], ys[Math.floor(i / xs.length)]));
  const usable = new Int8Array(size);
  const isOpen = (i: number) => {
    if (!usable[i]) usable[i] = contains(point[i], boundary) && clearOf(point[i], point[i], boundary, half) ? 1 : -1;
    return usable[i] > 0;
  };
  const leads = (gate: Point, axis: number, direction: number, clearGate: ClearGate) => {
    const result = new Map<number,number>();
    for (let i = gate[axis] + direction; i >= 0 && i < axes[axis].length; i += direction) {
      const run = Math.abs(axes[axis][i] - axes[axis][gate[axis]]);
      const node = axis === 0 ? index(i, gate[1]) : index(gate[0], i);
      if (run >= half - epsilon && isOpen(node) && clearGate(point[node])) result.set(node, run);
    }
    return result;
  };
  const starts = leads(aGrid, 0, 1, clearGateA);
  const goals = leads(bGrid, frame.axisB, frame.directionB, clearGateB);
  if (!starts.size || !goals.size) return null;

  // The incoming axis is part of the state because a corner has a cost.
  const open = new Set<number>();
  const prev = new Int32Array(size * 2).fill(-1);
  const cost = new Float64Array(size * 2).fill(Infinity);
  const estimate = point.map((_, i) =>
    Math.abs(xs[i % xs.length] - frame.finish[0]) + Math.abs(ys[Math.floor(i / xs.length)] - frame.finish[1]));
  const turnCost = width * 0.8;
  for (const [node, run] of starts) {
    open.add(node * 2);
    cost[node * 2] = run;
  }
  let winner = -1;
  let best = Infinity;
  while (open.size) {
    let current = -1;
    let score = best;
    for (const state of open) {
      const bound = cost[state] + estimate[Math.floor(state / 2)];
      if (bound < score - epsilon) {
        score = bound;
        current = state;
      }
    }
    if (current === -1) break;
    open.delete(current);
    const node = Math.floor(current / 2);
    const axis = current % 2;
    if (goals.has(node)) {
      const found = cost[current] + goals.get(node)! + (axis === frame.axisB ? 0 : turnCost);
      if (found < best) {
        best = found;
        winner = current;
      }
    }
    const x = node % xs.length;
    const y = Math.floor(node / xs.length);
    for (const [dx, dy] of orthogonalNeighbors) {
      const u = x + dx;
      const v = y + dy;
      if (u < 0 || u >= xs.length || v < 0 || v >= ys.length) continue;
      const other = index(u, v);
      const nextAxis = dx === 0 ? 1 : 0;
      const state = other * 2 + nextAxis;
      const run = Math.abs(xs[u] - xs[x]) + Math.abs(ys[v] - ys[y]);
      const accumulated = cost[current] + run + (nextAxis === axis ? 0 : turnCost);
      if (accumulated >= cost[state] - epsilon || !isOpen(other) ||
          !clearOf(point[node], point[other], boundary, half)) continue;
      open.add(state);
      cost[state] = accumulated;
      prev[state] = current;
    }
  }
  if (winner === -1) return null;
  const reversed = [];
  for (let i = winner; i >= 0; i = prev[i]) reversed.push(point[Math.floor(i / 2)]);
  return reversed.reverse();
}

function guidedRoute(a: Point, b: Point, frame: Frame | null, boundary: Edge[], width: number, fromA: Edge[], fromB: Edge[]) {
  if (!frame) return null;
  const half = width / 2;
  const levels = [0, 1].map(axis => guideLevels(frame.vertices.map(point => point[axis]), frame.finish[axis], half));
  const clearGate = (gate: Point, lead: Point, trimmed: Edge[]) => contains(lead, boundary) &&
    clearOf(lead, lead, boundary, half) && insideSegment(gate, lead, boundary) && clearOf(gate, lead, trimmed, half);
  const gateA = (lead:Point) => clearGate(a, lead, fromA);
  const gateB = (lead:Point) => clearGate(b, lead, fromB);
  const waypoints = sharedTrunk(frame, levels[0], boundary, width, gateA, gateB) ??
    portalGraph(frame, levels[0], levels[1], boundary, width, gateA, gateB);
  if (!waypoints) return null;
  const path = [a, ...waypoints, b];
  return path.filter((point, i) => !i || i === path.length - 1 ||
    distance(path[i - 1], point) + distance(point, path[i + 1]) - distance(path[i - 1], path[i + 1]) > epsilon);
}

/** Connect two gates, or one gate and an interior junction which needs no exit lead. */
export function findRoute(ring: Point[], entrances: Point[], width: number, interiorEnd = false) {
  const boundary = edges(ring);
  const [a, b] = entrances;
  const half = width / 2;
  if (distance(a, b) <= (interiorEnd ? half : width)) return null;
  const fromA = trimAtEntrance(boundary, a, 1.5 * half);
  const fromB = interiorEnd ? boundary : trimAtEntrance(boundary, b, 1.5 * half);
  const inward = Math.sign(signedArea(ring));
  if (interiorEnd) {
    const normal = inwardNormal(a, boundary, inward);
    const lead: Point = [a[0] + normal[0] * half, a[1] + normal[1] * half];
    if (insideSegment(a, lead, boundary) && clearOf(a, lead, fromA, half) && clearOf(lead, b, boundary, half)) {
      return [a, lead, b];
    }
  } else if (insideSegment(a, b, boundary) && clearOf(a, b, trimAtEntrance(fromA, b, 1.5 * half), half)) {
    return alignToEntrances([a, b], boundary, inward, width);
  }
  const frame = interiorEnd ? null : portalFrame(ring, a, b, boundary);
  let formal: Point[] | null | undefined;
  const findFormal = () => {
    if (interiorEnd) return null;
    if (formal === undefined) formal = guidedRoute(a, b, frame, boundary, width, fromA, fromB);
    return formal;
  };
  // Adjacent gate approaches naturally lead into a transverse walk. The
  // guide stations include the center of a channel even if a raster misses it.
  if (frame?.axisB === 0 && frame.directionB === 1 && findFormal()) return formal;

  const { min, width: spanX, height: spanY } = bounds(ring);
  const step = Math.max(0.4, Math.max(spanX, spanY) / 110);
  const columns = Math.ceil(spanX / step);
  const rows = Math.ceil(spanY / step);
  const size = columns * rows;
  const samples = Array.from({ length: size }, (_, i): Point =>
    [min[0] + (i % columns + 0.5) * step, min[1] + (Math.floor(i / columns) + 0.5) * step]);
  const flags = new Int8Array(size);
  const useNode = (i: number) => {
    const point = samples[i];
    if (flags[i] === 0) flags[i] = contains(point, boundary) && clearOf(point, point, boundary, half) ? 1 : -1;
    return flags[i] === 1;
  };
  const leads = (gate: Point, trimmed: Edge[]) => {
    const nearby: [number,number][] = [];
    for (let i = 0; i < size; i++) {
      const point = samples[i];
      const gap = distance(gate, point);
      if (gap <= half * 3 + step * 2 && useNode(i) &&
          insideSegment(gate, point, boundary) && clearOf(gate, point, trimmed, half)) {
        nearby.push([i, gap]);
      }
    }
    return nearby;
  };
  const starts = leads(a, fromA);
  const ends = new Map(leads(b, fromB));
  if (!starts.length || !ends.size) return findFormal();

  const open = new Set<number>();
  const previous = new Int32Array(size).fill(-1);
  const costs = new Float64Array(size).fill(Infinity);
  const heuristics = samples.map((point) => distance(point, b));
  for (const [i, gap] of starts) {
    costs[i] = gap;
    open.add(i);
  }
  let bestEnd = -1;
  let bestCost = Infinity;
  while (open.size) {
    let current = -1;
    let score = Infinity;
    for (const i of open) {
      const estimate = costs[i] + heuristics[i];
      if (estimate < score) {
        score = estimate;
        current = i;
      }
    }
    if (score >= bestCost - epsilon) break;
    open.delete(current);
    if (ends.has(current)) {
      bestEnd = current;
      bestCost = costs[current] + ends.get(current)!;
      continue;
    }
    const col = current % columns;
    const row = Math.floor(current / columns);
    for (const [dx, dy] of neighbors) {
      const x = col + dx;
      const y = row + dy;
      if (x < 0 || x >= columns || y < 0 || y >= rows) continue;
      const other = y * columns + x;
      const cost = costs[current] + step * Math.hypot(dx, dy);
      if (cost >= costs[other] - epsilon || !useNode(other) ||
          !clearOf(samples[current], samples[other], boundary, half)) continue;
      costs[other] = cost;
      previous[other] = current;
      open.add(other);
    }
  }
  if (bestEnd < 0) return findFormal();
  const reversed = [];
  for (let i = bestEnd; i >= 0; i = previous[i]) reversed.push(samples[i]);
  const path = [a, ...reversed.reverse(), b];
  // Keep each short entrance lead and simplify only the full-width interior.
  const result = [a, path[1]];
  for (let index = 1; index < path.length - 2;) {
    let next = path.length - 2;
    while (next > index + 1 && !clearOf(path[index], path[next], boundary, half)) next--;
    result.push(path[next]);
    index = next;
  }
  result.push(b);
  if (interiorEnd) return result;
  const aligned = alignToEntrances(result, boundary, inward, width);
  if (aligned !== result) return aligned;
  const alternative = findFormal();
  if (alternative && routeLength(alternative) <= routeLength(result) * 1.42) return alternative;
  return result;
}

function alignToEntrances(path: Point[], boundary: Edge[], inward: number, width: number) {
  const a = path[0];
  const b = path.at(-1)!;
  const [ax, ay] = inwardNormal(a, boundary, inward);
  const [bx, by] = inwardNormal(b, boundary, inward);
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const cross = ax * by - ay * bx;
  const normals = ax * bx + ay * by;
  const fromA = (run: number): Point => [a[0] + run * ax, a[1] + run * ay];
  const fromB = (run: number): Point => [b[0] + run * bx, b[1] + run * by];
  const candidates = [];
  if (Math.abs(cross) >= 0.97) {
    const alongA = (dx * by - dy * bx) / cross;
    const alongB = (dx * ay - dy * ax) / cross;
    if (Math.min(alongA, alongB) >= width) candidates.push([fromA(alongA)]);
  } else if (normals < -0.97 && Math.abs(dx * ay - dy * ax) >= width * 0.9) {
    const separation = dx * ax + dy * ay;
    for (const station of [0.5, 0.35, 0.65]) {
      const runA = separation * station;
      const runB = (runA - separation) / normals;
      if (Math.min(runA, runB) >= width) candidates.push([fromA(runA), fromB(runB)]);
    }
  }
  if (!candidates.length) return path;
  const baseline = routeLength(path);
  const gateClears = (gate: Point, lead: Point) => insideSegment(gate, lead, boundary) &&
    clearOf(gate, lead, trimAtEntrance(boundary, gate, width * 0.75), width / 2);
  for (const bends of candidates) {
    if (!bends.every((point) => contains(point, boundary) && clearOf(point, point, boundary, width / 2))) continue;
    const first = bends[0];
    const last = bends.at(-1)!;
    if (distance(a, first) + distance(first, last) + distance(last, b) <= 1.42 * baseline &&
        clearOf(first, last, boundary, width / 2) && gateClears(a, first) && gateClears(b, last)) {
      return [a, ...bends, b];
    }
  }
  return path;
}

export function shapeRoute(ring: Point[], path: Point[], width: number, promenade = false) {
  const boundary = edges(ring);
  const rounded = [path[0]];
  for (let i = 1; i < path.length - 1; i++) {
    const [previous, corner, next] = path.slice(i - 1, i + 2);
    const before = distance(previous, corner);
    const after = distance(next, corner);
    const u = [(corner[0] - previous[0]) / before, (corner[1] - previous[1]) / before];
    const v = [(next[0] - corner[0]) / after, (next[1] - corner[1]) / after];
    const turn = Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
    if (Math.abs(turn) < Math.PI / 45) {
      rounded.push(corner);
      continue;
    }
    const tangent = Math.tan(Math.abs(turn) / 2);
    const room = promenade ? Math.min(...boundary.map(([a, b]) => distance(corner, project(corner, a, b).point))) : 0;
    const radiusTarget = room > width * 1.9 ? Math.max(width * 1.7, room) : width * 1.7;
    const minimumRadius = width / 2 + .1;
    let radius = Math.min(radiusTarget, Math.min(before, after) * 0.43 / tangent);
    let blend;
    while (radius >= minimumRadius) {
      const reach = radius * tangent;
      const a = lerp(corner, previous, reach / before);
      const b = lerp(corner, next, reach / after);
      const direction = Math.sign(turn);
      const center = [a[0] - direction * u[1] * radius, a[1] + direction * u[0] * radius];
      const startAngle = Math.atan2(a[1] - center[1], a[0] - center[0]);
      const steps = arcSegments(turn, radius, width);
      const curve = Array.from({ length: steps + 1 }, (_, step):Point => {
        if (step === 0) return a;
        if (step === steps) return b;
        const angle = startAngle + turn * step / steps;
        return [center[0] + radius * Math.cos(angle), center[1] + radius * Math.sin(angle)];
      });
      if (curve.every((point, k) => k === 0 || clearOf(curve[k - 1], point, boundary, width / 2))) {
        blend = curve;
        break;
      }
      if (radius === minimumRadius) break;
      radius = Math.max(minimumRadius, radius * .65);
    }
    rounded.push(...(blend ?? [corner]));
  }
  rounded.push(path.at(-1)!);
  return rounded;
}

function roadFits(path: Point[], boundary: Edge[], width: number, gateWalls: Edge[][]) {
  const half = width / 2;
  // The first and last straights meet their gate squarely, with a flat cap
  // right on the wall. Every intervening chord clears the entire boundary.
  if (!clearOf(path[0], path[1], gateWalls[0], half) ||
      !clearOf(path.at(-2)!, path.at(-1)!, gateWalls[1], half)) return false;
  for (let i = 1; i < path.length - 2; i++) {
    if (!clearOf(path[i], path[i + 1], boundary, half)) return false;
  }
  let travel = 0;
  const previous = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    for (const part of previous) {
      if (travel - part.end < width * 2) break;
      if (segmentDistance(a, b, part.a, part.b) < width - epsilon) return false;
    }
    travel += distance(a, b);
    previous.push({ a, b, end: travel });
  }
  return true;
}

export function planRoad(ring: Point[], entrances: Point[], width: number, plaza: boolean, style = "direct", authored?: Point[]) {
  if (authored) {
    const boundary = edges(ring);
    if (authored.length < 2 || authored.length > 4096 || authored.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)))
      throw Error("The authored road must join both parcel entrances.");
    const [first,last] = entrances.map(gate => authored.findIndex(p=>distance(gate,p) <= .001));
    if (first < 0 || last <= first || [...authored.slice(0,first),...authored.slice(last+1)].some(p=>contains(p,boundary)))
      throw Error("The authored road must join both parcel entrances.");
    const path = authored.slice(first,last+1);
    const gateWalls = entrances.map(gate=>boundary.filter(([a,b])=>distance(project(gate,a,b).point,gate) > .001));
    const closed = boundary.filter(edge=>gateWalls.every(walls=>walls.includes(edge)));
    const fits = path.slice(1).every((b, i) => distance(path[i], b) > epsilon && insideSegment(path[i], b, boundary));
    // An oblique survey can cross its wall over several short chords. Removing only the
    // two receiving edges still enforces full clearance along all side walls and notches.
    if (!fits || !roadFits(path,closed,width,[closed,closed]))
      throw Error("The authored road cannot maintain its width between the parcel entrances.");
    return { centerline: path, fittedStyle: "authored", surveyCenterline: authored };
  }
  if (!["direct", "sweep", "offset"].includes(style)) throw new Error("Choose a road alignment.");
  const path = findRoute(ring, entrances, width);
  if (!path) return null;
  const centerline = shapeRoute(ring, path, width, plaza);
  const direct = { centerline, fittedStyle: "direct" };
  if (style === "direct") return direct;
  const boundary = edges(ring);
  const inward = Math.sign(signedArea(ring));
  const normals = entrances.map(gate => inwardNormal(gate, boundary, inward));
  const square = entrances.every((gate, i) => {
    const lead = i ? centerline.at(-2)! : centerline[1];
    return dot(delta(lead, gate), normals[i]) >= distance(lead, gate) * (1 - epsilon);
  });
  if (!square) return direct;
  // Open just the receiving wall over the real gate span. A nearby return
  // (or a second wall inside a notch) still has to clear the whole road.
  const openGate = (walls: Edge[], i: number, half: number): Edge[] => walls.flatMap(edge => {
    const gate = entrances[i];
    const onGateWall = edge.every(p => Math.abs(dot(delta(p, gate), normals[i])) < epsilon);
    return onGateWall ? trimAtEntrance([edge], gate, half) : [edge];
  });
  const gateWalls = entrances.map((_, i) => openGate(boundary, i, width / 2));
  const outside = width / 2 + .75;
  const shoulders = openGate(openGate(boundary, 0, outside), 1, outside);
  const clearShoulder = (curve: Point[]) => curve.slice(1).every((p, i) => clearOf(curve[i], p, shoulders, outside));
  if (style === "offset") {
    for (const shifted of shiftedFrontages(path, width)) {
      const spine = shapeRoute(ring, shifted, width, plaza);
      if (clearShoulder(spine.slice(1, -1)) && roadFits(spine, boundary, width, gateWalls)) {
        return { centerline: spine, fittedStyle: style };
      }
    }
  }
  for (const compact of style === "offset" ? [false, true] : [false]) {
    for (const candidate of roadExcursions(centerline, width, style, compact)) {
      if (clearShoulder(candidate.curve) && roadFits(candidate.centerline, boundary, width, gateWalls)) {
        return { centerline: candidate.centerline, fittedStyle: style };
      }
    }
  }
  return direct;
}
