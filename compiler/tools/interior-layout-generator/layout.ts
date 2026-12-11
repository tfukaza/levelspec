import type { Point, Edge, Room, RoomFit, Site, Lining, Circle, LayoutOptions } from "./interior-types.ts";
type GroupMember = Circle & { kind: string; seats?: number; facing?: number };

import { add, bounds, distance, edgeDistance, edges, fittedLoops, insideLoops, left, project, sampleSegment, scale, unit } from "./geometry.ts";
import { addObject, blocked, clearWallSpans, fittedRuns, pad, slicePath, stations, wallOpenings } from "./furniture-fit.ts";
import { arrangeMediaLounge } from "./media-lounge.ts";
import { arrangeMeetingRoom } from "./meeting-room.ts";
import { themes } from "./themes.ts";
import { roomTopology, scaleSite } from "./topology.ts";

const WALK = 1.10;
const at = (p: Point, r: number, t: number) => add(p, [r * Math.cos(t), r * Math.sin(t)]);

function roomContext(room: Room, lining: Lining[] | null): RoomFit {
  const boundary = lining?.map(loop => loop.samples) ?? room.loops;
  const sides = boundary.flatMap(edges).concat(room.partitions);
  const center = scale(room.cells.reduce<Point>((point, cell) => add(point, scale(cell.center, cell.area)), [0, 0]), 1 / room.area);
  const frame = bounds(room.loops[0]);
  const margin = (point: Point) => edgeDistance(point, sides);
  const fits = (point: Point, radius: number) => insideLoops(point, boundary) && margin(point) >= radius - 1e-6;
  const trials = [center];
  const pitch = Math.max(.36, Math.sqrt(room.area / 850), Math.max(frame.width, frame.height) / 80);
  for (let y = frame.min[1] + pitch / 2; y < frame.max[1]; y += pitch) {
    for (let x = frame.min[0] + pitch / 2; x < frame.max[0]; x += pitch) {
      if (fits([x, y], .28)) trials.push([x, y]);
    }
  }
  trials.sort((a, b) => distance(a, center) - distance(b, center));
  return { room, frame, fits, sides, trials, occupied: [], furniture: [], approaches: [], routes: [] };
}

function routeGrid(context: RoomFit) {
  const { min, width, height } = context.frame;
  const step = Math.max(.23, width / 95, height / 95);
  const columns = Math.ceil(width / step), rows = Math.ceil(height / step);
  const points = Array.from({ length: columns * rows }, (_, index) =>
    add(min, [(index % columns + .5) * step, (Math.floor(index / columns) + .5) * step]));
  const valid = points.map(point => context.fits(point, WALK / 2));
  const connects = (a: Point, b: Point) => sampleSegment(a, b, .14).every(point => context.fits(point, WALK / 2));
  const nearest = (point: Point) => {
    let best = -1, d = .95;
    points.forEach((p, i) => {
      const gap = distance(point, p);
      if (valid[i] && gap < d && connects(point, p)) { best = i; d = gap; }
    });
    return best;
  };
  return { points, valid, nearest, columns, connects };
}

function findRoute(grid: ReturnType<typeof routeGrid>, start: Point, end: Point) {
  const { points, valid, nearest, columns, connects } = grid;
  const from = nearest(start), to = nearest(end);
  if (from < 0 || to < 0) return null;
  const queue = [from], visited = new Map([[from, -1]]);
  for (const index of queue) {
    if (index === to) {
      const result = [end];
      for (let i = index; i !== -1; i = visited.get(i)!) result.push(points[i]);
      return [...result, start].reverse();
    }
    const x = index % columns;
    for (const next of [index - columns, index + columns, x ? index - 1 : -1, x + 1 < columns ? index + 1 : -1]) {
      if (!valid[next] || visited.has(next) || !connects(points[index], points[next])) continue;
      visited.set(next, index);
      queue.push(next);
    }
  }
  return null;
}

function reserveCirculation(context: RoomFit) {
  const gates = context.room.gates.filter(gate => gate.kind !== "window" && !gate.internal);
  for (const gate of gates) {
    const landing = add(gate.at, scale(gate.inward, 1.16));
    const clear = Math.max(WALK / 2, gate.width / 2 + .12);
    const clearApproach = gate.width >= WALK && context.fits(landing, WALK / 2) &&
      sampleSegment(gate.at, landing).every(p => edgeDistance(p, context.room.partitions) >= WALK / 2);
    context.approaches.push({ id: gate.id, from: gate.at, to: landing, width: clear * 2, openingWidth: gate.width, clear: clearApproach });
    context.occupied.push(...sampleSegment(gate.at, landing).map(at => ({ at, r: clear })));
  }
  if (gates.length < 2) return;
  const grid = routeGrid(context);
  for (const [index, approach] of context.approaches.slice(1).entries()) {
    const prior = context.approaches[0];
    const path = prior.clear && approach.clear ? findRoute(grid, prior.to, approach.to) : null;
    if (!path) {
      context.routes.push({ id: `route-${index + 1}`, from: prior.id, to: approach.id, width: WALK, clear: false });
      continue;
    }
    context.routes.push({ id: `route-${index + 1}`, from: prior.id, to: approach.id, path, width: WALK, clear: true });
    context.occupied.push(...path.slice(1).flatMap((point, i) =>
      sampleSegment(path[i], point, .14).slice(1).map(at => ({ at, r: WALK / 2 }))));
  }
}

function wallSeating(context: RoomFit) {
  const paths = fittedLoops(context.room.loops, [.72, .61, .51, .43], .72, .39);
  if (!paths) return;
  const radius = .33;
  for (const { samples } of paths) {
    for (const run of fittedRuns(samples, point => !blocked(context, point, radius), true)) {
      const measures = stations(run), length = measures.at(-1)!;
      if (length < 1.16) continue;
      let cursor = 0;
      const couch = (end: number) => {
        if (end - cursor < 1.02) return;
        const path = slicePath(run, measures, cursor, end);
        addObject(context, { kind: "couch", path, width: radius * 2, seats: Math.max(2, Math.round((end - cursor) / .63)) },
          path.map(at => ({ at, r: radius })));
      };
      for (let station = 3.5; station < length - 1.55; station += 4.55) {
        const [start, ...rest] = slicePath(run, measures, station - .46, station + .46);
        const end = rest.at(-1)!;
        if (distance(start, end) < .89) continue;
        const middle = scale(add(start, end), .5);
        if (blocked(context, middle, .28, .05)) continue;
        couch(station - .45);
        addObject(context, { kind: "stool", at: middle, radius: .28, seats: 1 }, [{ at: middle, r: .28 }]);
        cursor = station + .45;
      }
      couch(length);
    }
  }
}

function fitsGroup(context: RoomFit, shapes: Circle[]) {
  return shapes.every((shape, i) => !blocked(context, shape.at, shape.r, .12) &&
    shapes.slice(0, i).every(other => distance(shape.at, other.at) >= shape.r + other.r + .08));
}

function tableGroup(point: Point, angle: number, count: number, radius: number, kind: string) {
  const group: GroupMember[] = [{ kind, at: point, r: radius }];
  for (let i = 0; i < count; i++) {
    const position = at(point, radius + .42, angle + i * 2 * Math.PI / count);
    group.push({ kind: "chair", at: position, r: .32, seats: 1, facing: Math.atan2(point[1] - position[1], point[0] - position[0]) });
  }
  return group;
}

function placeGroups(context: RoomFit, groups: GroupMember[][]) {
  for (const group of groups) for (const { r, ...record } of group) {
    addObject(context, { ...record, radius: r }, [{ at: record.at, r }]);
  }
}

function receptionTables(context: RoomFit, limit: number) {
  for (let count = limit; count >= 1; count--) {
    for (const center of context.trials) {
      if (blocked(context, center, count === 1 ? .43 : .30, .01)) continue;
      for (const orbit of count === 1 ? [0] : [1.75, 2.05, 1.53, 2.32]) {
        for (const rotation of [0, Math.PI / 4, Math.PI / 6]) {
          const points = Array.from({ length: count }, (_, i) => at(center, orbit, rotation + 2 * Math.PI * i / count));
          const groups = points.map((point, i) => tableGroup(point, rotation + 2 * Math.PI * i / count + Math.PI / 2, 2, .43, "reception-table"));
          if (!fitsGroup(context, groups.flat())) continue;
          placeGroups(context, groups);
          return { center, radius: orbit, points };
        }
      }
    }
  }
  return null;
}

function loungeDisplay(context: RoomFit) {
  const depth = .50, backGap = .025;
  const candidates = context.room.loops.flatMap(edges).flatMap(side => {
    const length = distance(...side), tangent = unit(...side), normal = left(tangent);
    const openings = wallOpenings(context.room, side, tangent);
    const at = (station: number, offset: number) => add(side[0], add(scale(tangent, station), scale(normal, offset)));
    const fits = (point: Point) => {
      const back = add(point, scale(normal, -depth / 2)), front = add(point, scale(normal, depth / 2));
      return [back, point, front].every(p => context.fits(p, .012)) &&
        context.occupied.every(region => distance(region.at, project(region.at, back, front).point) >= region.r + pad);
    };
    return clearWallSpans(length, openings, { scribe: .055, reveal: .15, minimum: 1.75 }).flatMap(([start, end]) => {
      const stations = sampleSegment(at(start, backGap + depth / 2), at(end, backGap + depth / 2), .08);
      return fittedRuns(stations, fits).flatMap(run => {
        const spanLength = distance(run[0], run.at(-1)!);
        if (spanLength < 1.75) return [];
        const fullWall = !openings.length && run.length === stations.length;
        return [{ run, spanLength, fullWall, blankWall: !openings.length }];
      });
    });
  });
  const display = candidates.sort((a, b) => Number(b.fullWall) - Number(a.fullWall) ||
    Number(b.blankWall) - Number(a.blankWall) || b.spanLength - a.spanLength)[0];
  if (display) {
    const { run, fullWall } = display;
    addObject(context, { kind: "display", path: [run[0], run.at(-1)!], width: depth, fullWall },
      run.map(at => ({ at, r: depth / 2 })));
  }
}

function loungeChairs(context: RoomFit, target: number) {
  if (!target) return;
  const { min, width, height } = context.frame;
  const along = width >= height ? 0 : 1;
  const other = 1 - along, size = [width, height];
  const modules = Math.min(Math.ceil(target / 4), Math.max(1, Math.floor((size[along] - .48) / 2.82)));
  const centers: Point[] = [], axis = along === 0 ? 0 : Math.PI / 2;
  const locations = [.62, .29, .83, .46].flatMap(fraction => {
    return Array.from({ length: modules }, (_, index) => {
      const point: Point = [...min];
      point[along] += size[along] / 2 + (index - (modules - 1) / 2) * 2.86;
      point[other] += size[other] * fraction;
      return point;
    });
  });
  let remaining = target;
  const seatCluster = (trials: Point[], minimumSpacing: number) => {
    const positions = trials.filter(point => centers.every(center => distance(point, center) >= minimumSpacing));
    for (let count = Math.min(4, remaining); count > 0; count--) {
      for (const point of positions) {
        const group = tableGroup(point, axis + Math.PI / 4, count, .44, "lounge-table");
        if (!fitsGroup(context, group)) continue;
        placeGroups(context, [group]);
        centers.push(point);
        remaining -= count;
        return;
      }
    }
  };
  for (const point of locations) {
    if (!remaining) break;
    seatCluster([point, ...context.trials.filter(trial => distance(trial, point) < .65)], 2.71);
  }
  // A sheltered wing can admit a group even when it misses the regular station grid.
  for (let i = 0; i < Math.ceil(target / 4) && remaining; i++) {
    const previous = remaining;
    seatCluster(context.trials, 2.41);
    if (previous === remaining) break;
  }
}

function barLights(context: RoomFit) {
  const { min, width, height } = context.frame;
  const along = width >= height ? 0 : 1, other = 1 - along, dimensions = [width, height];
  const rows = Math.max(1, Math.ceil(dimensions[other] / 2.45));
  const pieces = [];
  for (let row = 0; row < rows; row++) {
    const point = (station: number) => {
      const p: Point = [...min];
      p[along] += station;
      p[other] += dimensions[other] * (row + .5) / rows;
      return p;
    };
    for (let next = .75; next + .58 < dimensions[along]; next += 2.31) {
      const a = point(next), b = point(Math.min(next + 1.79, dimensions[along] - .55));
      if (sampleSegment(a, b).every(p => context.fits(p, .50))) pieces.push([a, b]);
    }
  }
  return pieces;
}

function roundedLining(room: Room, radius: number) {
  const edgesByAxis = [0, 1].flatMap(axis => {
    const lines = [...new Set(room.loops.flat().map(p => p[axis]))].sort((a, b) => a - b);
    return lines.slice(1).map((p, i) => p - lines[i]);
  });
  const narrowReturn = Math.min(.02, Math.min(...edgesByAxis) / 4);
  return fittedLoops(room.loops, [.30, .22, .15, .08, .04, narrowReturn], radius, .30);
}

function decorate(room: Room, options: Required<Pick<LayoutOptions, "ceilings" | "tableLimit" | "loungeSeats">>) {
  const reception = room.theme === "sculpted-white", media = room.theme === "media-display-lounge";
  const { width, height } = bounds(room.loops[0]);
  const mediaRadius = Math.min(1.58, Math.max(.68, (Math.min(width, height) - 2.2) / 2));
  const lining = reception || media ? roundedLining(room, media ? mediaRadius : .34) : null;
  const context = roomContext(room, lining);
  reserveCirculation(context);
  let tableCircle = null;
  if (reception) {
    wallSeating(context);
    tableCircle = receptionTables(context, options.tableLimit);
  } else if (room.theme === "graphic-pop") {
    loungeDisplay(context);
    loungeChairs(context, options.loungeSeats);
  } else if (room.theme === "blue-glass") {
    arrangeMeetingRoom(context);
  } else if (media) {
    arrangeMediaLounge(context, lining?.[0]);
  }
  const choice = options.ceilings[room.id] ?? room.ceiling;
  const mode = choice === "auto" ? themes[room.theme].ceiling : choice;
  const cove = mode === "cove"
    ? fittedLoops(room.loops, [.66, .52, .36, .24, .14], media ? mediaRadius - .36 : .78, .40) : null;
  const ceiling = cove ? { choice, mode: "cove", loops: cove } : { choice, mode: "bars", pieces: barLights(context), fallback: mode === "cove" };
  const { cells, walls, ...record } = room;
  return { ...record, lining, tableCircle, ceiling, furniture: context.furniture, routes: context.routes, approaches: context.approaches };
}

export function generateLayout(input: Site, options: LayoutOptions = {}) {
  const { scale: factor = 1, elevation = 0, tableLimit = 4, loungeSeats = 12, ceilings = {} } = options;
  const map = roomTopology(scaleSite(input, factor), elevation);
  return { version: 1, units: "m", ...map,
    rooms: map.rooms.map(room => decorate(room, { tableLimit, loungeSeats, ceilings })),
    warnings: [...(input.warnings ?? [])] };
}
