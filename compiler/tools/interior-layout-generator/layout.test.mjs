import assert from "node:assert/strict";
import test from "node:test";
import { generateLayout } from "./layout.mjs";
import { add, distance, edgeDistance, edges, fittedLoops, insideLoops, scale, segmentDistance } from "./geometry.mjs";
import { roomTopology } from "./topology.mjs";

const floor = (id, x0, y0, x1, y1, options = {}) => ({
  id, indoors: true, theme: "sculpted-white", elevation: 0, ceiling: "auto",
  points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ...options,
});
const site = (floors, walls = [], openings = []) => ({ floors, walls, openings });

test("same-theme indoor floors share an open edge at one level, with walls taking precedence", () => {
  const floors = [
    floor("left", 0, 0, 6, 6), floor("right", 6, 0, 12, 6),
    floor("point-contact", 12, 6, 15, 9), floor("outdoors", 0, 6, 6, 8, { indoors: false }),
    floor("upper", 0, 0, 6, 6, { elevation: 3.2 }), floor("lounge", 12, 0, 15, 6, { theme: "graphic-pop" }),
  ];
  const open = roomTopology(site(floors), 0);
  assert.deepEqual(open.rooms.map(room => room.floors), [["left", "right"], ["lounge"], ["point-contact"]]);
  assert.deepEqual(roomTopology(site(floors), 3.2).rooms[0].floors, ["upper"]);
  const wall = { id: "partition", points: [[6, 0], [6, 6]] };
  const closed = roomTopology(site(floors, [wall], [{ id: "door", kind: "door", at: [6, 2], width: 1.2 }]), 0);
  assert.equal(closed.rooms.length, 4);
  assert.equal(closed.rooms.filter(room => room.gates.some(g => g.id === "door")).length, 2);
  assert.equal(closed.seams.find(seam => seam.floors.join() === "left,right").wall, "partition");
  assert.equal(roomTopology(site(floors, [{ ...wall, points: [[6, 0], [6, 3]] }]), 0).rooms.length, 3);
});

test("a single slab can be partitioned and a reentrant reception corner gets a fitted interior arc", () => {
  const one = floor("large", 0, 0, 12, 10);
  const split = roomTopology(site([one], [{ id: "mid", points: [[7, 0], [7, 10]] }]), 0);
  assert.deepEqual(split.rooms.map(room => room.area), [70, 50]);
  const separateCeilings = generateLayout(site([one], [{ id: "mid", points: [[7, 0], [7, 10]] }]), {
    ceilings: { "room-2": "bars" },
  });
  assert.deepEqual(separateCeilings.rooms.map(room => room.ceiling.mode), ["cove", "bars"]);
  const plan = generateLayout(site([floor("west", 0, 0, 7, 10), floor("east", 7, 0, 14, 8.6)]));
  const reception = plan.rooms[0];
  const concave = reception.lining[0].corners.filter(c => c.turn < 0);
  assert.equal(concave.length, 1);
  assert.ok(concave[0].radius > .20);
  assert.ok(reception.lining[0].samples.every(p => insideLoops(p, reception.loops)));
  assert.equal(reception.tableCircle.points.length, 4);
  assert.ok(reception.furniture.some(f => f.kind === "stool"));
  assert.ok(reception.furniture.some(f => f.kind === "couch" &&
    Math.max(...f.path.map(p => p[0])) - Math.min(...f.path.map(p => p[0])) > 1 &&
    Math.max(...f.path.map(p => p[1])) - Math.min(...f.path.map(p => p[1])) > 1));
  assert.equal(reception.ceiling.mode, "cove");
});

test("table count shrinks in compact plans, while a lounge fits more chairs around clear approaches", () => {
  const compact = generateLayout(site([floor("compact", 0, 0, 4.8, 4.7)]));
  const tableCount = compact.rooms[0].furniture.filter(f => f.kind === "reception-table").length;
  assert.ok(tableCount > 0 && tableCount < 4, `Compact room fit ${tableCount} tables.`);
  const lounge = floor("lounge", 0, 0, 12, 8, { theme: "graphic-pop" });
  const doors = [{ id: "a", kind: "door", at: [1.5, 0], width: 1.2 }, { id: "b", kind: "door", at: [12, 1.8], width: 1.2 }];
  const plan = generateLayout(site([lounge], [], doors), { loungeSeats: 12 });
  const room = plan.rooms[0];
  assert.equal(room.furniture.filter(f => f.kind === "chair").length, 12);
  assert.equal(room.routes.length, 1);
  assert.ok(room.routes[0].clear);
  assert.equal(room.ceiling.mode, "bars");
  assert.ok(room.ceiling.pieces.length > 4);
  assert.equal(generateLayout(site([lounge]), { ceilings: { "room-1": "cove" } }).rooms[0].ceiling.mode, "cove");
});

test("Graphic Pop shelving takes the whole blank wall before a longer wall with a window or door", () => {
  const lounge = floor("lounge", 0, 0, 12, 8, { theme: "graphic-pop" });
  const plan = generateLayout(site([lounge], [], [
    { id: "entry", kind: "door", at: [2, 0], width: 1.2 },
    { id: "window", kind: "window", at: [2, 8], width: 2.2 },
  ]));
  const shelf = plan.rooms[0].furniture.find(f => f.kind === "display");
  assert.ok(shelf.fullWall);
  assert.equal(shelf.path[0][0], shelf.path[1][0]);
  assert.ok(Math.abs(distance(...shelf.path) - 7.89) < 1e-5);
  assert.ok(Math.min(...shelf.path.map(p => p[0])) < .30 || Math.max(...shelf.path.map(p => p[0])) > 11.70);
});

test("Graphic Pop shelving uses the widest clear span without covering windows when all walls have openings", () => {
  const lounge = floor("lounge", 0, 0, 12, 8, { theme: "graphic-pop" });
  const plan = generateLayout(site([lounge], [], [
    { id: "entry", kind: "door", at: [6, 0], width: 1.6 },
    { id: "picture-window", kind: "window", at: [2.4, 8], width: 4 },
    { id: "west-window", kind: "window", at: [0, 4], width: 2.5 },
    { id: "east-window", kind: "window", at: [12, 4], width: 2.5 },
  ]));
  const shelf = plan.rooms[0].furniture.find(f => f.kind === "display");
  assert.equal(shelf.fullWall, false);
  assert.ok(shelf.path.every(p => Math.abs(p[1] - 7.725) < 1e-5 && p[0] >= 4.55 - 1e-5));
  assert.ok(distance(...shelf.path) >= 7.38);
});

test("a circulation route with a landing blocked by a partial partition is flagged", () => {
  const room = generateLayout(site([floor("one", 0, 0, 8, 6)], [{ id: "block", points: [[1.16, .6], [1.16, 2.2]] }], [
    { id: "a", kind: "door", at: [0, 2], width: 1.2 },
    { id: "b", kind: "door", at: [8, 2], width: 1.2 },
    { id: "internal", kind: "door", at: [1.16, 1.4], width: 1.2 },
  ])).rooms[0];
  assert.equal(room.gates.find(g => g.id === "internal").internal, true);
  assert.equal(room.approaches.find(g => g.id === "a").clear, false);
  assert.equal(room.routes[0].clear, false);
});

test("the cove fits a smaller inset when an initial guess crosses neighbouring courtyard loops", () => {
  const outer = floor("one", 0, 0, 12, 9).points;
  const first = floor("first", 2, 2, 4, 4).points.reverse();
  const second = floor("second", 4.8, 2.2, 6.8, 4.2).points.reverse();
  const loops = fittedLoops([outer, first, second], [.66, .52, .36], .78, .40);
  assert.equal(loops?.length, 3);
  assert.equal(loops[0].inset, .36);
});

test("Blue Glass sizes paired conference rows to the floor and finds the long axis after a rotation", () => {
  const theme = "blue-glass";
  const conference = room => room.furniture.find(item => item.kind === "conference-table");
  const seats = room => room.furniture.filter(item => item.kind === "chair" && !item.station);
  const meeting = site([floor("blue", 0, 0, 10.8, 6.25, { theme })], [], [
    { id: "entry", kind: "door", at: [1.25, 0], width: 1.35 },
    { id: "staff", kind: "door", at: [0, 4.8], width: 1.25 },
    { id: "window", kind: "window", at: [10.8, 3.125], width: 5.15 },
  ]);
  const large = generateLayout(meeting).rooms[0];
  assert.equal(seats(large).length, 6);
  assert.deepEqual(conference(large).tangent, [1, 0]);
  assert.equal(seats(large).filter(seat => seat.at[1] < conference(large).at[1]).length, 3);
  assert.equal(seats(large).filter(seat => seat.at[1] > conference(large).at[1]).length, 3);
  assert.ok(large.furniture.find(item => item.kind === "window-desk").at[0] > 9.50);
  assert.ok(large.routes[0].clear);
  assert.equal(large.ceiling.mode, "cove");

  const slightlySmaller = generateLayout(meeting, { scale: .95 }).rooms[0];
  assert.equal(seats(slightlySmaller).length, seats(large).length);
  assert.ok(conference(slightlySmaller).length < conference(large).length);
  assert.ok(conference(slightlySmaller).width < conference(large).width);

  const expanded = generateLayout(meeting, { scale: 1.35 }).rooms[0];
  assert.equal(seats(expanded).length, 10);
  assert.ok(conference(expanded).length > conference(large).length);
  assert.ok(conference(expanded).width > conference(large).width);
  assert.ok(expanded.routes[0].clear);

  const compact = generateLayout(site([floor("compact", 0, 0, 5.1, 4.52, { theme })])).rooms[0];
  assert.equal(seats(compact).length, 4);
  assert.ok(conference(compact).length < conference(large).length);
  const tall = generateLayout(site([floor("rotated", 0, 0, 6.25, 10.8, { theme })])).rooms[0];
  assert.deepEqual(conference(tall).tangent, [0, 1]);

  const obstacle = { id: "partial", points: [[5, 3.38], [5.36, 3.38]] };
  const divided = generateLayout(site([floor("partitioned", 0, 0, 10.8, 6.25, { theme })], [obstacle])).rooms[0];
  const shifted = conference(divided);
  assert.ok(shifted);
  assert.notDeepEqual(shifted.at, conference(large).at);
  const half = shifted.tangent[0] ? [shifted.length / 2, shifted.width / 2] : [shifted.width / 2, shifted.length / 2];
  assert.ok(obstacle.points[1][0] < shifted.at[0] - half[0] || obstacle.points[0][0] > shifted.at[0] + half[0] ||
    Math.abs(obstacle.points[0][1] - shifted.at[1]) > half[1]);
});

test("Media Display keeps the seating, CRT console, and wrapped shelving joined while clearing openings", () => {
  const theme = "media-display-lounge";
  const openings = [
    { id: "entry", kind: "door", at: [4.15, 0], width: 1.25 },
    { id: "window", kind: "window", at: [0, 1.55], width: 1.55 },
  ];
  const room = generateLayout(site([floor("media", 0, 0, 8.4, 7.4, { theme })], [], openings)).rooms[0];
  const byKind = kind => room.furniture.find(item => item.kind === kind);
  const bench = byKind("media-banquette"), console = byKind("media-console");
  const shelf = byKind("media-shelves"), perch = byKind("listening-perch");
  assert.deepEqual(bench.path.at(-1), console.path[0]);
  assert.deepEqual(console.path.at(-1), shelf.path[0]);
  assert.deepEqual(shelf.path.at(-1), perch.path[0]);
  assert.ok(bench.seats > 3 && console.screens >= 3);
  assert.ok(shelf.path.some(p => Math.abs(p[0] - shelf.path[0][0]) > .8) &&
    shelf.path.some(p => Math.abs(p[1] - shelf.path[0][1]) > .8));
  const linedWall = edges(room.lining[0].samples);
  for (const zone of [bench, console, shelf, perch]) {
    assert.ok(zone.path.every(p => Math.abs(edgeDistance(p, linedWall) - zone.width / 2 - .025) < .008));
    assert.ok(zone.path.every(([x, y]) => x > 1 || y < .5 || y > 2.6));
    assert.ok(zone.path.every(([x, y]) => y > 1 || x < 3.35 || x > 4.95));
  }
  assert.deepEqual(room.furniture.filter(item => item.at).map(item => item.kind), ["media-table"]);
  assert.equal(room.ceiling.mode, "cove");

  const small = generateLayout(site([floor("small", 0, 0, 5, 5, { theme })], [], [
    { id: "entry", kind: "door", at: [2.5, 0], width: 1.25 },
  ])).rooms[0];
  assert.ok(small.furniture.find(item => item.kind === "media-console"));

  const divider = { id: "partial", points: [[2.055, 5.147], [5.6, 5.147]] };
  const obstructed = generateLayout(site([floor("media", 0, 0, 8.4, 7.4, { theme })], [divider], openings)).rooms[0];
  const table = obstructed.furniture.find(item => item.kind === "media-table");
  if (table) {
    const spine = [-1, 1].map(sign => add(table.at, scale(table.tangent, sign * (table.length - table.width) / 2)));
    assert.ok(segmentDistance(...spine, ...divider.points) > table.width / 2);
  }
});
