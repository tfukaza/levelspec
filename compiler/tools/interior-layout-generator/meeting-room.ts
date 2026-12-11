import type { Point, RoomFit, Circle } from "./interior-types.ts";
type Table = ReturnType<typeof meetingTable>;

import { add, distance, dot, edges, left, sampleSegment, scale, sub, unit } from "./geometry.ts";
import { addObject, blocked, clearWallSpans, wallOpenings } from "./furniture-fit.ts";

const along = (center: Point, tangent: Point, long: number, cross = 0) => add(center, add(scale(tangent, long), scale(left(tangent), cross)));

function crossesFootprint(segment: Point[], center: Point, tangent: Point, length: number, width: number) {
  const local = segment.map(point => sub(point, center));
  return ([[tangent, length], [left(tangent), width]] as const).every(([axis, size]) => {
    const [a, b] = local.map(point => dot(point, axis));
    return Math.min(a, b) <= size / 2 && Math.max(a, b) >= -size / 2;
  });
}

function footprintFits(context: RoomFit, center: Point, tangent: Point, length: number, width: number) {
  return context.fits(center, .025) &&
    !context.sides.some(side => crossesFootprint(side, center, tangent, length + .05, width + .05));
}

function footprintGap(point: Point, center: Point, tangent: Point, length: number, width: number) {
  const delta = sub(point, center);
  const x = Math.max(0, Math.abs(dot(delta, tangent)) - length / 2);
  const y = Math.max(0, Math.abs(dot(delta, left(tangent))) - width / 2);
  return Math.hypot(x, y);
}

function worktop(context: RoomFit, center: Point, tangent: Point, length: number, depth: number) {
  if (!footprintFits(context, center, tangent, length, depth)) return null;
  if (context.occupied.some(region => footprintGap(region.at, center, tangent, length, depth) < region.r + .09)) return null;
  const radius = depth / 4;
  const circles = [-radius, radius].flatMap(side => sampleSegment(
    along(center, tangent, -length / 2 + radius, side), along(center, tangent, length / 2 - radius, side), .16)
    .map(at => ({ at, r: radius + .02 })));
  return circles;
}

const seatRadius = .31, chairOffset = .40, mainAisle = 1.10;
const minLength = 1.60, minWidth = .90;

function sizeSteps(target: number, minimum: number) {
  const last = Math.ceil(minimum * 20);
  const first = Math.floor(target * 20 + 1e-8);
  return Array.from({ length: Math.max(0, first - last + 1) }, (_, i) => (first - i) / 20);
}

function aisleFootprint(length: number, width: number, aisle: number) {
  return { length: length + 2 * aisle, width: width + 2 * (chairOffset + seatRadius) + aisle + mainAisle };
}

function aisleCenter(context: RoomFit, center: Point, tangent: Point, footprint: {width: number; length: number}, aisle: number) {
  const offset = (mainAisle - aisle) / 2;
  return [offset, -offset].map(side => along(center, tangent, 0, side))
    .find(point => footprintFits(context, point, tangent, footprint.length, footprint.width));
}

function tableCandidates(context: RoomFit, aisle: number) {
  const { width, height } = context.frame;
  const directions: {tangent: Point; span: number; across: number}[] = [{ tangent: [1, 0], span: width, across: height }, { tangent: [0, 1], span: height, across: width }];
  const minimum = aisleFootprint(minLength, minWidth, aisle);
  return directions.flatMap(({ tangent, span, across }) => {
    const availableLength = span - 2 * aisle - .05;
    const availableWidth = across - (minimum.width - minWidth) - .05;
    if (availableLength < minLength || availableWidth < minWidth) return [];
    const centers = context.trials.filter(point => aisleCenter(context, point, tangent, minimum, aisle));
    if (!centers.length) return [];
    // Size the top for the room, then step down in 50 mm increments around obstructions.
    const targetLength = Math.min(6.4, Math.max(minLength, span * .33), availableLength);
    const targetWidth = Math.min(1.60, Math.max(minWidth, across * .19), availableWidth);
    return sizeSteps(targetLength, minLength).flatMap(length =>
      sizeSteps(Math.min(targetWidth, length * .72), minWidth).map(width => ({ tangent, centers, length, width })));
  }).sort((a, b) => b.length * b.width - a.length * a.width || b.length - a.length);
}

function conferenceSeats(center: Point, tangent: Point, length: number, width: number) {
  const count = Math.max(1, Math.round(length / 1.05));
  const pitch = count > 1 ? Math.min(1.08, (length - .64) / (count - 1)) : 0;
  return [-1, 1].flatMap(side => Array.from({ length: count }, (_, i) => ({
    kind: "chair", at: along(center, tangent, (i - (count - 1) / 2) * pitch, side * (width / 2 + chairOffset)),
    radius: seatRadius, seats: 1, facing: Math.atan2(-side * tangent[0], side * tangent[1]),
  })));
}

function meetingTable(context: RoomFit) {
  for (const aisle of [mainAisle, .82]) {
    for (const { tangent, centers, length, width } of tableCandidates(context, aisle)) {
      const footprint = aisleFootprint(length, width, aisle);
      for (const center of centers) {
        const walkaround = aisleCenter(context, center, tangent, footprint, aisle);
        if (!walkaround) continue;
        const chairs = conferenceSeats(center, tangent, length, width);
        if (chairs.some(chair => blocked(context, chair.at, seatRadius, .11))) continue;
        const circles = worktop(context, center, tangent, length, width);
        if (!circles) continue;
        addObject(context, { kind: "conference-table", at: center, tangent, length, width }, circles);
        for (const chair of chairs) addObject(context, chair, [{ at: chair.at, r: seatRadius }]);
        return { tangent, center: walkaround, ...footprint };
      }
    }
  }
  return null;
}

function cobaltPanels(context: RoomFit, table: Table) {
  const width = .105;
  const spans = context.room.loops.flatMap(edges).flatMap(side => {
    const tangent = unit(...side), length = distance(...side), openings = wallOpenings(context.room, side, tangent);
    return clearWallSpans(length, openings, { scribe: .075, reveal: .16, minimum: 1.40 }).map(([a, b]) => ({
      path: [along(side[0], tangent, a, .078), along(side[0], tangent, b, .078)],
      score: b - a + (openings.length ? 0 : 3) + (table ? 2 * Math.abs(dot(tangent, table.tangent)) : 0),
    }));
  }).filter(({ path }) => !table || !crossesFootprint(path, table.center, table.tangent, table.length + width, table.width + width))
    .sort((a, b) => b.score - a.score);
  if (spans.length) addObject(context, { kind: "cobalt-panels", path: spans[0].path, width });
}

function windowWorkstation(context: RoomFit, table: Table) {
  const length = 1.70, depth = .60, radius = .31;
  const windows = context.room.gates.filter(gate => gate.kind === "window" && !gate.internal && gate.width >= length)
    .sort((a, b) => b.width - a.width);
  for (const window of windows) {
    const tangent = left(window.inward);
    const offset = Math.max(0, (window.width - length) / 2 - .14);
    for (const shift of [0, -offset, offset]) {
      const center = add(window.at, add(scale(window.inward, .58), scale(tangent, shift)));
      const chairAt = add(center, scale(window.inward, depth / 2 + .42));
      if (blocked(context, chairAt, radius, .12)) continue;
      const circles = worktop(context, center, tangent, length, depth);
      if (!circles) continue;
      if (table && [...circles, { at: chairAt, r: radius }].some(region =>
        footprintGap(region.at, table.center, table.tangent, table.length, table.width) < region.r)) continue;
      addObject(context, { kind: "window-desk", at: center, tangent, length, width: depth }, circles);
      addObject(context, { kind: "chair", at: chairAt, radius, seats: 1, station: "window-desk",
        facing: Math.atan2(-window.inward[1], -window.inward[0]) }, [{ at: chairAt, r: radius }]);
      return;
    }
  }
}

export function arrangeMeetingRoom(context: RoomFit) {
  const table = meetingTable(context);
  cobaltPanels(context, table);
  windowWorkstation(context, table);
}
