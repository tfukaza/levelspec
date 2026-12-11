import type { Point, Edge, Floor, Wall, Opening, Site, Cell, Room, Seam, Section } from "./interior-types.ts";

import {
  add, bounds, contains, cross, distance, dot, edges, left, pointKey, polygonCorners,
  project, scale, sectionPoint, signedArea, snap, sortNumbers, straightSection, sub, unit,
} from "./geometry.ts";

const direction = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const sameBoundary = (a: Section, b: Section) => a.axis === b.axis && a.at === b.at;
const containsSection = (owner: Section, section: Section) => sameBoundary(owner, section) && owner.lo <= section.lo && owner.hi >= section.hi;

function traceLoops(sides: Edge[]) {
  const from = new Map<string, Edge[]>();
  for (const side of sides) {
    const key = pointKey(side[0]);
    if (!from.has(key)) from.set(key, []);
    from.get(key)!.push(side);
  }
  const available = new Set(sides), loops = [];
  while (available.size) {
    const initial = available.values().next().value!;
    let edge = initial;
    const loop = [];
    do {
      available.delete(edge);
      loop.push(edge[0]);
      const next = (from.get(pointKey(edge[1])) ?? []).filter(side => available.has(side) || side === initial);
      const incoming = unit(...edge);
      edge = next.sort((a, b) => {
        const rank = (side: Edge) => Math.atan2(cross(incoming, unit(...side)), dot(incoming, unit(...side)));
        return rank(b) - rank(a);
      })[0];
      if (!edge) throw new Error("The floor edges could not form a closed room.");
    } while (edge !== initial);
    loops.push(polygonCorners(loop));
  }
  return loops.sort((a, b) => signedArea(b) - signedArea(a));
}

function joinSeams(raw: Seam[]) {
  const groups = new Map<string, Seam[]>();
  for (const seam of raw) {
    const key = JSON.stringify([seam.axis, seam.at, seam.floors, seam.wall]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(seam);
  }
  return [...groups.values()].flatMap(list => {
    const result: Seam[] = [];
    for (const seam of list.sort((a, b) => a.lo - b.lo)) {
      const last = result.at(-1);
      if (last?.hi === seam.lo) last.hi = seam.hi;
      else result.push({ ...seam });
    }
    return result;
  }).map((seam, id) => ({ ...seam, id: `seam-${id + 1}`, a: sectionPoint(seam, seam.lo), b: sectionPoint(seam, seam.hi) }));
}

export function scaleSite(input: Site, factor: number) {
  if (factor === 1) return input;
  const origin = bounds(input.floors.flatMap(floor => floor.points)).min;
  const point = (p: Point): Point => add(origin, scale(sub(p, origin), factor)).map(snap) as Point;
  return {
    floors: input.floors.map(f => ({ ...f, points: f.points.map(point) })),
    walls: input.walls.map(w => ({ ...w, points: w.points.map(point) })),
    openings: input.openings.map(o => ({ ...o, at: point(o.at) })),
  };
}

/** Flood-fill orthogonal floor cells across full open edges at one finished level. */
export function roomTopology(input: Site, elevation: number) {
  const floors = input.floors.filter(f => f.elevation === elevation);
  if (!floors.length) throw new Error("The selected level has no floor polygons.");
  const walls = input.walls.filter(w => w.elevation === undefined || w.elevation === elevation);
  const structural = walls.flatMap(wall => wall.points.slice(1).map((p, i) => ({ ...straightSection(wall.points[i], p)!, wall })));
  const openings = input.openings.filter(g => g.elevation === undefined || g.elevation === elevation);
  const points = floors.flatMap(f => f.points).concat(walls.flatMap(w => w.points));
  const xs = sortNumbers(points.map(p => p[0])), ys = sortNumbers(points.map(p => p[1]));
  const width = xs.length - 1, height = ys.length - 1;
  if (width * height > 24000) throw new Error("This study is limited to 24,000 orthogonal floor cells.");
  const cells: Cell[] = Array.from({ length: width * height }, (_, i) => {
    const x = i % width, y = Math.floor(i / width);
    const ring: Point[] = [[xs[x], ys[y]], [xs[x + 1], ys[y]], [xs[x + 1], ys[y + 1]], [xs[x], ys[y + 1]]];
    const center = scale(add(ring[0], ring[2]), .5);
    const owners = floors.filter(f => contains(center, f.points));
    if (owners.length > 1) throw new Error(`Floors ${owners.map(f => f.id).join(", ")} overlap at this elevation.`);
    return { x, y, floor: owners[0], sides: edges(ring), center, area: (xs[x + 1] - xs[x]) * (ys[y + 1] - ys[y]), room: -1 };
  });
  const next = (cell: Cell, side: number) => {
    const [dx, dy] = direction[side], x = cell.x + dx, y = cell.y + dy;
    return x < 0 || y < 0 || x >= width || y >= height ? undefined : cells[y * width + x];
  };
  const wallAt = (section: Section) => structural.find(wall => containsSection(wall, section));
  const rooms: Room[] = [];
  for (const cell of cells) {
    if (!cell.floor?.indoors || cell.floor.theme === "exterior" || cell.room >= 0) continue;
    const room: Room = { loops: [], floors: [], partitions: [], area: 0, ceiling: "auto", ceilingConflict: false, id: `room-${rooms.length + 1}`, theme: cell.floor.theme, walls: [], gates: [], cells: [cell] };
    cell.room = rooms.length;
    for (const current of room.cells) {
      current.sides.forEach((side, i) => {
        const neighbor = next(current, i);
        if (!neighbor?.floor?.indoors || neighbor.floor.theme !== room.theme ||
            wallAt(straightSection(...side)!) || neighbor.room >= 0) return;
        neighbor.room = cell.room;
        room.cells.push(neighbor);
      });
    }
    rooms.push(room);
  }
  for (const [i, room] of rooms.entries()) {
    room.walls = room.cells.flatMap(cell => cell.sides.filter((_, side) => next(cell, side)?.room !== i));
    room.loops = traceLoops(room.walls);
    room.floors = [...new Set(room.cells.map(cell => cell.floor!.id))].sort();
    room.area = room.cells.reduce((area, cell) => area + cell.area, 0);
    const choices = [...new Set(room.cells.map(cell => cell.floor!))].sort((a, b) => a.id.localeCompare(b.id))
      .map(floor => floor.ceiling).filter(choice => choice && choice !== "auto");
    room.ceiling = choices[0] ?? "auto";
    room.ceilingConflict = new Set(choices).size > 1;
  }
  const rawSeams = [];
  for (const cell of cells) {
    if (!cell.floor) continue;
    for (const i of [1, 2]) {
      const neighbor = next(cell, i);
      if (!neighbor?.floor || neighbor.floor === cell.floor) continue;
      const section = straightSection(...cell.sides[i])!, sides = [cell, neighbor].sort((a, b) => a.floor!.id.localeCompare(b.floor!.id));
      rawSeams.push({ ...section, floors: sides.map(v => v.floor!.id), rooms: sides.map(v => v.room),
        wall: wallAt(section)?.wall.id ?? null, mergeable: sides.every(v => v.floor!.indoors) && sides[0].floor!.theme === sides[1].floor!.theme });
    }
  }
  const seams = joinSeams(rawSeams);
  for (const seam of seams) {
    if (seam.wall || seam.rooms[0] < 0 || seam.rooms[1] < 0 || seam.rooms[0] === seam.rooms[1]) continue;
    openings.push({ id: seam.id, kind: "threshold", at: scale(add(seam.a, seam.b), .5), width: Math.min(seam.hi - seam.lo, 1.8) });
  }
  for (const [index, room] of rooms.entries()) {
    // A partial partition can belong to a room on both sides. It still blocks a furnishing.
    room.partitions = room.cells.flatMap(cell => [1, 2].map(i => cell.sides[i])
      .filter((side, i) => next(cell, i + 1)?.room === index && wallAt(straightSection(...side)!)));
    for (const gate of openings) {
      const matches = ([a, b]: Edge) => distance(gate.at, project(gate.at, a, b).point) < .012;
      const on = room.walls.find(matches);
      if (on) room.gates.push({ ...gate, inward: left(unit(...on)) });
      else {
        const part = room.partitions.find(matches);
        if (part) room.gates.push({ ...gate, inward: left(unit(...part)), internal: true });
      }
    }
  }
  return { floors, walls, openings, rooms, seams, elevation };
}
