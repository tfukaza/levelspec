import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import survey from "./layout.json" with { type: "json" };
import { readFloorSurvey } from "./floor-survey.mjs";
import { compiledBounds } from "./compiled-bounds.mjs";

// Inspect the standalone boxes and building envelopes emitted by port.mjs.
// All use axis-aligned metres, including the rotated perimeter office.
const aml = readFileSync(new URL("scene.aml", import.meta.url), "utf8");
const externalStairBlock = "maintenance-office.prefab.json";
const envelopes = [...aml.matchAll(/<(building|box)\s+([^>]+)\/>/g)].map(([, kind, attributes]) => {
  const a = Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]+)"/g)].map(m => m.slice(1)));
  if (a.id.startsWith("court-office-") || a.src === externalStairBlock) return undefined;
  const p = a.position.split(" ").map(Number);
  const yaw = Number(a.rotation?.split(" ")[2] ?? 0);
  assert.equal(Math.abs(yaw % 90), 0);
  const w = Number(a.width), d = Number(a.depth);
  const extent = [[w, d], [-d, w], [-w, -d], [d, -w]][((yaw / 90) % 4 + 4) % 4];
  const q = p.map((v, i) => Number((v + (extent[i] ?? Number(a.height))).toFixed(4)));
  return { ...a, kind, lo: p.map((v, i) => Math.min(v, q[i])), hi: p.map((v, i) => Math.max(v, q[i])) };
}).filter(Boolean);
const byId = new Map(envelopes.map(e => [e.id, e]));
const stairs = new Map([...aml.matchAll(/<visual-item id="stair-([^"]+)" src="@standard\/tokyo-office\/stair\.geometry\.json" position="([^"]+)" rotation="0 0 (\d+)" parameters='([^']+)'\/>/g)]
  .map(([, id, position, rotation, parameters]) => [id, {
    position: position.split(" ").map(Number), rotation: Number(rotation), parameters: JSON.parse(parameters),
  }]));
const factoryWalls = new Map([...aml.matchAll(/<visual-item id="([^"]+)" src="@standard\/industrial\/factory-wall-run\.geometry\.json" position="([^"]+)" rotation="0 0 (\d+)" parameters='([^']+)'\/>/g)]
  .map(([, id, position, rotation, parameters]) => [id, {
    position: position.split(" ").map(Number), rotation: Number(rotation), parameters: JSON.parse(parameters),
  }]));

function checkProbeCoverage(receivers) {
  const { tiers } = JSON.parse(readFileSync(new URL(".superspec-graphics-delivery.json", import.meta.url)));
  const decks = new Set(["brush-794", "brush-795", "brush-796", "brush-797"]);
  for (const tier of ["low", "very-low"]) {
    const { min, max } = tiers[tier].probeBounds;
    for (const e of receivers) {
      if (decks.has(e.id)) continue;
      // Keep a cell clear of the horizontal edge fade. Z retains the whole baked grid.
      const margin = tiers[tier].lighting.probeSpacing;
      assert.ok(min.every((v, i) => v + (i < 2 ? margin : 0) <= e.lo[i]
        && max[i] - (i < 2 ? margin : 0) >= e.hi[i]), tier + " / " + e.id);
    }
  }
}

test("mobile probes cover the arena including the office roofs", () => {
  checkProbeCoverage(envelopes);
});

const staged = {
  skip: !(process.env.STOA_MANIFEST || process.env.STOA_COMPILED) && "Set STOA_COMPILED to the native visual interchange or STOA_MANIFEST to the published manifest",
};
let manifest;
function deliveredScene() {
  return manifest ??= process.env.STOA_COMPILED ? compiledBounds(process.env.STOA_COMPILED) : JSON.parse(readFileSync(process.env.STOA_MANIFEST));
}

test("mobile probes cover placed Studio meshes and instance batches", staged, () => {
  const scene = deliveredScene();
  const receivers = [...scene.meshes, ...scene.batches].filter(m => m.visible)
    .map(({ objectId, bounds: [lo, hi] }) => ({ id: objectId, lo, hi }));
  for (const side of ["north", "south"]) {
    for (const bay of ["west", "east"]) {
      for (const part of ["socket", "plug", "feed", "terminal"]) {
        const id = `hall-${part}-${side}-${bay}`;
        assert.ok(receivers.some(m => m.id === id || m.id.startsWith(`${id}/`)),
          `Expected ${id} in the assembled Studio scene`);
      }
    }
  }
  for (const name of stairs.keys()) {
    const id = `stair-${name}`;
    assert.ok(receivers.some(mesh => mesh.id === id || mesh.id.startsWith(`${id}/`)),
      `Expected ${id} in the assembled Studio scene`);
  }
  checkProbeCoverage(receivers);
});
const volume = (a, b) => a.lo.reduce((product, v, i) =>
  product * Math.max(0, Math.min(a.hi[i], b.hi[i]) - Math.max(v, b.lo[i])), 1);

const entryFlights = [
  { side: "north", first: 161, last: 192, west: -25.25, east: -22.95, south: 9, north: 13 },
  { side: "south", first: 462, last: 493, west: -27.70, east: -25.40, south: -13, north: -9 },
];

const clearedEastLots = new Set([762, 764, 770, 772, 774]);
const eastCourtGrade = new Map([
  [766, { retainedEdge: "north", ground: { lo: [16, 9, -4], hi: [19, 14, 0] } }],
  [769, { retainedEdge: "south", ground: { lo: [11, -14, -4], hi: [19, -9, 0] } }],
]);
const eastScreens = [
  ["north-inner", 14], ["north-outer", 18], ["south-inner", -14], ["south-outer", -19],
];

test("collision follows the survey and replaces the east court office volumes with grade", () => {
  const physical = envelopes.filter(e => e.collidable !== "false");
  let count = 0;
  survey.brushes.forEach((b, i) => {
    if (b.deco || b.backdrop) return;
    if ([55, 57, 58, 758].includes(i)) {
      assert.ok(!byId.has(`brush-${i}`));
      return;
    }
    const shape = byId.get(`brush-${i}`);
    const flight = entryFlights.find(({ first, last }) => first <= i && i <= last);
    const cut = eastCourtGrade.get(i);
    const south = cut?.retainedEdge === "south" ? cut.ground.hi[1] : -b.maxZ || 0;
    const north = cut?.retainedEdge === "north" ? cut.ground.lo[1] : -b.minZ || 0;
    assert.notEqual(shape.collidable, "false");
    assert.deepEqual(shape.lo, [flight?.west ?? b.minX, south, b.minY], shape.id);
    assert.deepEqual(shape.hi, [flight?.east ?? b.maxX, north, clearedEastLots.has(i) ? 0 : b.maxY], shape.id);
    count++;
  });
  const wings = [byId.get("brush-758-south"), byId.get("brush-758-north")];
  assert.deepEqual(wings.map(e => [e.lo, e.hi]), [
    [[-32, -32, -4], [-31, -9, 7]], [[-32, 9, -4], [-31, 32, 7]],
  ]);
  assert.ok(wings.every(e => e.collidable !== "false"));
  for (const [index, { ground: expected }] of eastCourtGrade) {
    const ground = byId.get(`brush-${index}-court-grade`);
    assert.deepEqual(ground.lo, expected.lo);
    assert.deepEqual(ground.hi, expected.hi);
    assert.notEqual(ground.collidable, "false");
  }
  for (const [name, y] of eastScreens) {
    const screen = byId.get(`east-service-${name}-screen`);
    assert.deepEqual(screen.lo, [17.48, y - .12, 0]);
    assert.deepEqual(screen.hi, [18.99, y + .12, 1.82]);
    assert.notEqual(screen.collidable, "false");
    assert.ok(aml.includes(`id="${screen.id}-finish" src="@standard/industrial/factory-wall-run.geometry.json"`));
  }
  assert.equal(physical.length, count + wings.length + eastCourtGrade.size + eastScreens.length);
});

test("catalog stairs preserve all seven surveyed finishes and tread datums", () => {
  const { stairs: flights } = readFloorSurvey();
  const colors = { white: "#bbbdbf", orange: "#b8794c", blue: "#4d6680", teal: "#5c8380", yellow: "#be9a55" };
  const directions = new Map([[0, [0, 1]], [90, [-1, 0]], [180, [0, -1]], [270, [1, 0]]]);
  assert.equal(stairs.size, 7);
  for (const flight of flights) {
    const placement = stairs.get(flight.id);
    assert.ok(placement, flight.id);
    const [x, y, z] = placement.position;
    const [dx, dy] = directions.get(placement.rotation);
    const { width, run, rise, steps, thickness, underside, treadFinish, bodyTint, endAccent, endTint } = placement.parameters;
    assert.equal(steps, flight.treads.length, flight.id);
    assert.equal(underside, "filled", flight.id);
    assert.equal(treadFinish, "cast", flight.id);
    const narrowed = entryFlights.find(entry => entry.first === flight.firstCollisionBrush);
    for (const [index, tread] of flight.treads.entries()) {
      const near = index * run / steps;
      const far = (index + 1) * run / steps;
      const actual = [Math.min(x + dx * near, x + dx * far) - Math.abs(dy) * width / 2,
        Math.min(y + dy * near, y + dy * far) - Math.abs(dx) * width / 2,
        Math.max(x + dx * near, x + dx * far) + Math.abs(dy) * width / 2,
        Math.max(y + dy * near, y + dy * far) + Math.abs(dx) * width / 2,
        z - thickness, z + (index + 1) * rise / steps];
      const expected = [narrowed?.west ?? tread.x, tread.y, narrowed?.east ?? tread.x + tread.w,
        tread.y + tread.h, tread.base, tread.z];
      assert.ok(actual.every((value, axis) => Math.abs(value - expected[axis]) < 0.00005), tread.id);
      const isEnd = index === 0 || index === steps - 1;
      assert.equal(endAccent && isEnd ? endTint : bodyTint, colors[tread.material], tread.id);
      assert.ok(!byId.has(tread.id), `replaced visual ${tread.id}`);
    }
    for (let i = flight.firstCollisionBrush; i <= flight.lastCollisionBrush; i++) {
      assert.equal(byId.get(`brush-${i}`).visible, "false", `retained movement slice ${i}`);
    }
  }
});

test("the courtyard balcony fences follow the surveyed guards and leave both center openings", () => {
  const fences = new Map([...aml.matchAll(/<visual-item id="([^"]+)" src="@standard\/industrial\/pipe-fence\.geometry\.json" position="([^"]+)" rotation="0 0 0" parameters='([^']+)'\/>/g)]
    .map(([, id, position, parameters]) => [id, { position: position.split(" ").map(Number), ...JSON.parse(parameters) }]));
  assert.equal(fences.size, 4);
  for (const id of [447, 448, 748, 749]) assert.ok(!byId.has(`brush-${id}`), `superseded guard cap ${id}`);
  for (const [side, front, returns, tint] of [
    ["north", [394, 395], [396, 397], "#b8794c"], ["south", [695, 696], [697, 698], "#4d6680"],
  ]) {
    const ends = ["west", "east"].map((end, index) => {
      const straight = byId.get(`brush-${front[index]}`);
      const turn = byId.get(`brush-${returns[index]}`);
      for (const guard of [straight, turn]) {
        assert.equal(guard.visible, "false");
        assert.notEqual(guard.collidable, "false");
      }
      const fence = fences.get(`hall-balcony-${side}-${end}-fence`);
      assert.equal(fence.tint, tint);
      assert.equal(fence.height, 1);
      assert.equal(fence.nodes.length, 3);
      const [start, bend, finish] = fence.nodes.map(node => node.map((axis, i) => axis + fence.position[i]));
      const inside = (point, bounds) => point.every((value, axis) => bounds.lo[axis] <= value && value <= bounds.hi[axis]);
      assert.ok(inside(start, turn));
      assert.ok(inside(bend, straight));
      assert.ok(inside(finish, straight));
      assert.equal(start[0], bend[0]);
      assert.equal(bend[1], finish[1]);
      return finish[0];
    });
    assert.ok(ends[0] <= -1 && ends[1] >= 1, `${side} opening stays 2 m clear`);
  }
});

test("the west quarters and both east cross-lane offices cover their surveyed solids", () => {
  const solids = Array.from({ length: 14 }, (_, i) => 761 + i)
    .filter(index => !clearedEastLots.has(index)).map(index => byId.get(`brush-${index}`));
  const shells = envelopes.filter(e => /^brush-\d+-(office|foundation|return-inner|return-outer)$/.test(e.id));
  assert.equal(shells.filter(e => e.kind === "building").length, 6);
  for (const e of solids) assert.equal(e.visible, "false");
  for (const pieces of [solids, shells]) {
    for (const [i, a] of pieces.entries()) {
      for (const b of pieces.slice(i + 1)) assert.equal(volume(a, b), 0, `${a.id} / ${b.id}`);
    }
  }
  for (const e of solids) {
    assert.ok(Math.abs(shells.reduce((sum, shell) => sum + volume(e, shell), 0) - volume(e, e)) < 1e-8, e.id);
  }
  for (const e of shells) {
    assert.ok(Math.abs(solids.reduce((sum, solid) => sum + volume(e, solid), 0) - volume(e, e)) < 1e-8, e.id);
  }
});

test("office footprints clear every exposed wall and step", () => {
  const visible = envelopes.filter(e => e.visible !== "false");
  for (const office of visible.filter(e => e.kind === "building")) {
    for (const e of visible) if (e !== office) assert.equal(volume(office, e), 0, office.id + " / " + e.id);
  }
});

const boundaryRuns = [
  // Original office geometry: west ribbon bays have 2.2 m end piers; east glass spans the full run.
  { side: "west-south", brush: "758-south", face: "hi", line: -31, ends: [-29.8, -11.2], facadePart: "/ribbon/" },
  { side: "west-north", brush: "758-north", face: "hi", line: -31, ends: [11.2, 29.8], facadePart: "/ribbon/" },
  { side: "east", brush: "760", face: "lo", line: 31, ends: [-32, 32], facadePart: "/glass/" },
];

test("perimeter offices face the arena on either side of the court office", () => {
  for (const { side, brush, face, line } of boundaryRuns) {
    const wall = byId.get(`brush-${brush}`);
    const office = byId.get(`perimeter-${side}`);
    const foundation = byId.get(`${office.id}-foundation`);
    assert.equal(wall.visible, "false");
    assert.notEqual(wall.collidable, "false");
    assert.equal(office.collidable, "false");
    assert.equal(office[face][0], line);
    assert.deepEqual([office.lo[1], office.hi[1]], [wall.lo[1], wall.hi[1]]);
    assert.equal(office.hi[2], wall.hi[2]);
    assert.deepEqual(foundation.lo, wall.lo);
    assert.deepEqual(foundation.hi, [wall.hi[0], wall.hi[1], office.lo[2]]);
  }
  for (let i = 776; i <= 793; i++) assert.ok(!byId.has(`brush-${i}`), `detached skyline building ${i}`);
  assert.equal(envelopes.filter(e => e.kind === "building").length, 9);
});

test("factory spawn walls follow the surveyed bounds and reserve service pipes for long cover runs", () => {
  function checkWall(id, source, bottom, top) {
    const { position: [x, y, z], rotation, parameters } = factoryWalls.get(id);
    const { length, depth, height } = parameters;
    const [dx, dy] = [[length, depth], [-depth, length], [-length, -depth], [depth, -length]][rotation / 90];
    const mm = value => Number(value.toFixed(4));
    assert.deepEqual([Math.min(x, x + dx), Math.min(y, y + dy), z].map(mm), [...source.lo.slice(0, 2), bottom], id);
    assert.deepEqual([Math.max(x, x + dx), Math.max(y, y + dy), z + height].map(mm), [...source.hi.slice(0, 2), top], id);
    assert.equal(source.visible, "false", source.id);
    return { rotation, parameters };
  }

  for (const [end, divider, first, last, side, tint, backFacing] of [
    [759, 422, 415, 428, "hi", "#b8794c", 180],
    [775, 723, 716, 729, "lo", "#4d6680", 0],
  ]) {
    const backing = byId.get(`brush-${end}`);
    assert.equal(byId.get(`brush-${divider}`)[side][1], backing[side === "hi" ? "lo" : "hi"][1]);
    const lower = checkWall(`${backing.id}-lower-wall`, backing, 0, 3.2);
    assert.equal(lower.rotation, backFacing);
    assert.equal(lower.parameters.trimTint, tint);
    const upper = checkWall(`${backing.id}-upper-wall`, backing, 3.2, 8);
    assert.equal(upper.parameters.finish, "charcoal-painterly");
    assert.equal(upper.parameters.services, "none");
    assert.equal(lower.parameters.services, "none");
    for (let i = first; i <= last; i++) {
      const id = `brush-${i}`;
      const wall = byId.get(id);
      const visual = checkWall(`${id}-factory-wall`, wall, 0, 3.2);
      assert.equal(visual.parameters.trimTint, tint);
      assert.equal(visual.parameters.services, [0, 2, 4].includes(i - first) ? "auto" : "none");
      if (i < first + 5) assert.equal(visual.rotation, 180 - backFacing);
    }
  }
});

test("the east passage meets the original landings and the bridge tread meets both decks", () => {
  for (const [left, right] of [[110, "381-finish"], [113, "682-finish"]]) {
    assert.equal(byId.get(`brush-${left}`).hi[0], byId.get(`brush-${right}`).lo[0]);
  }
  const tread = byId.get("hall-bridge-tread");
  const surveyed = byId.get("brush-65");
  assert.deepEqual(tread.lo.slice(0, 2), [byId.get("brush-63").hi[0], -1.5]);
  assert.deepEqual(tread.hi, [byId.get("brush-66").lo[0], 1.5, 3.5]);
  assert.equal(surveyed.visible, "false");
  assert.deepEqual(surveyed.hi, tread.hi);
  for (const [side, y] of [[0, 1.35], [1, -1.35]]) {
    for (const [bay, x] of [[0, 7], [1, 15]]) {
      const id = `hall-bridge-girder-${side}-${bay}`;
      const prefix = `id="${id}" src="@standard/industrial/steel-member.geometry.json" position="${x} ${y} 3.5" rotation="90 0 90" parameters='`;
      const placement = aml.split("\n").find(line => line.includes(prefix));
      assert.ok(placement, id);
      const { length, section } = JSON.parse(placement.split("'")[1]);
      assert.equal(length, 8);
      const signedArea = section.reduce((sum, [u, v], i) => {
        const [nextU, nextV] = section[(i + 1) % section.length];
        return sum + u * nextV - v * nextU;
      }, 0) / 2;
      assert.ok(signedArea > 0, `${id} section must run counterclockwise`);
    }
  }
});

const native = { skip: !process.env.RUST_CLI && "Set RUST_CLI to the native compiler" };
let compiled;
function collisionExport() {
  if (compiled) return compiled;
  const source = fileURLToPath(new URL("scene.aml", import.meta.url));
  const glb = execFileSync(process.env.RUST_CLI, ["glb", source, "--collision"], { maxBuffer: 32 * 1024 * 1024 });
  return compiled = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
}

// Allow for the exporter's millimetre rounding of fractional stair slices.
const epsilon = .001;
const spawnBodies = [...survey.tSpawns, ...survey.ctSpawns].map(({ x, y, z }) => ({
  id: `spawn at ${x},${-z},${y}`, lo: [x - .42, -z - .42, y + epsilon], hi: [x + .42, -z + .42, y + 1.82],
}));

test("both Tokyo maintenance stair blocks face east and meet street level", native, () => {
  const { objects } = collisionExport().extras.superspec.architecture;
  assert.equal(aml.split(externalStairBlock).length - 1, 2);
  for (const [brush, side] of [[764, 1], [769, -1]]) {
    const prefix = `brush-${brush}`;
    const id = `${prefix}-office`;
    const building = objects.find(object => object.id === id);
    assert.equal(building?.attributes["studiospec-prefab"], externalStairBlock, id);
    const stairs = objects.filter(object => object.id.startsWith(id + "/") &&
      object.attributes.src === "@standard/tokyo-office/external-stair-kit/ground-stair-approach.geometry.json");
    assert.equal(stairs.length, 1, id);
    const [stair] = stairs;
    assert.equal(stair.attributes["building-repeat-count"], 2);
    const [, localNorth, , origin] = stair.matrix;
    assert.ok(localNorth[0] < 0 && Math.abs(localNorth[1]) < epsilon, `${id} stairs face east`);
    assert.equal(origin[2], 0, `${id} starts at street level`);
    assert.ok(origin[1] * side > 9 && origin[1] * side < 20, `${id} remains in its survey quarter`);
    assert.ok(!objects.some(object => object.id === `${prefix}-podium` || object.id.startsWith(`${prefix}-service-deck`)),
      `${id} occupies the ground-level lot directly`);
  }
});

test("compiled collision preserves the survey, rounded courtyard corners and occupiable office rooms", native, () => {
  const doc = collisionExport();
  for (const [kind, positions] of [["attacker_spawn", survey.tSpawns], ["defender_spawn", survey.ctSpawns]]) {
    const spawns = doc.extras.superspec.architecture.metadata.filter(m => m.attributes.kind === kind);
    assert.deepEqual(spawns.map(m => m.attributes.position), positions.map(p => [p.x, -p.z, p.y]));
  }
  const remaining = new Map(envelopes.filter(e => e.collidable !== "false").map(e => [e.id, e]));
  const cornerBounds = [
    ["southwest", [-6.5, -8.5, 3.5], [-5.68, -7.68, 6.8]],
    ["southeast", [5.68, -8.5, 3.5], [6.5, -7.68, 6.8]],
    ["northeast", [5.68, 7.68, 3.5], [6.5, 8.5, 6.8]],
    ["northwest", [-6.5, 7.68, 3.5], [-5.68, 8.5, 6.8]],
  ];
  for (const [corner, lo, hi] of cornerBounds) {
    remaining.set(`hall-courtyard-corner-${corner}-collider`, { lo, hi });
  }
  const office = [];
  const eastBuildings = new Set();
  for (const node of doc.nodes.filter(n => n.extras?.collidable)) {
    const id = node.extras.objectId;
    const expected = remaining.get(id);
    const primitives = doc.meshes[node.mesh].primitives;
    assert.equal(primitives.length, 1, id);
    const { min: lo, max: hi } = doc.accessors[primitives[0].attributes.POSITION];
    if (/^court-office[-/]/.test(id)) {
      office.push(id);
    } else if (/^brush-(764|769)-office\/__root\/physics\//.test(id)) {
      eastBuildings.add(id.split("/")[0]);
      assert.ok(hi[0] <= byId.get("brush-6").lo[0], `${id} clears the east colonnade`);
    } else {
      assert.ok(expected, `unexpected collision at ${id}`);
      remaining.delete(id);
      for (const [a, b] of [[lo, expected.lo], [hi, expected.hi]]) {
        assert.ok(a.every((n, i) => Math.abs(n - b[i]) <= epsilon), `${id} expected ${b}, got ${a}`);
      }
    }
    for (const spawn of spawnBodies) assert.equal(volume(spawn, { lo, hi }), 0, spawn.id + " / " + id);
  }
  assert.deepEqual([...remaining.keys()], []);
  assert.deepEqual([...eastBuildings].sort(), ["brush-764-office", "brush-769-office"]);
  for (const side of ["north", "south"]) {
    assert.ok(office.some(id => id.includes(`${side}-meeting`)), `expected ${side} meeting room collision`);
  }
});

test("the full court office connects the stair entries through their meeting rooms", native, () => {
  const source = fileURLToPath(new URL("scene.aml", import.meta.url));
  const { report, diagnostics } = JSON.parse(execFileSync(process.env.RUST_CLI,
    ["validate", source, "--json"], { maxBuffer: 32 * 1024 * 1024 }));
  assert.ok(report.success, JSON.stringify(diagnostics));
  const architecture = collisionExport().extras.superspec.architecture;
  const floor = architecture.floors.find(f => f.id === "court-office-floor");
  assert.ok(floor, "expected a continuous office floor");
  const interior = { lo: [-31, -9, -2], hi: [-19, 9, -2] };
  const area = floor.triangles.reduce((sum, triangle) =>
    sum + overlapArea(triangle.map(i => floor.points[i]), interior), 0);
  assert.ok(Math.abs(area - 216) < epsilon, `office covers ${area} m² of the court`);
  assert.ok(floor.points.every(point => Math.abs(point[2] + 2) < epsilon));
  const routes = architecture.metadata.filter(o => o.kind === "route");
  for (const [side, name, destination] of [
    ["north", "north-entry-into-office", "north-meeting"],
    ["south", "south-entry-into-office", "south-meeting"],
    ["east", "east-hallway-into-office", "lobby"],
  ]) {
    const entry = routes.find(({ id }) => id === `court-office-${name}`);
    assert.ok(entry, `expected route from the ${side} approach`);
    assert.equal(entry.attributes.from, `court-office-${side}-approach`);
    assert.equal(entry.attributes.to, `court-office-${destination}`, `${side} entry arrives in ${destination}`);
    const sampled = report.routes.find(route => route.id === entry.id);
    assert.ok(sampled?.reachable, `${side} approach is disconnected`);
    if (side !== "east") {
      const direction = side === "north" ? 1 : -1;
      assert.ok(sampled.path.every(([, y]) => direction * y > 2), `${side} ingress reaches its meeting room before reception`);
    }
  }
  const lobbyRoutes = routes.filter(o => o.attributes.from === "court-office-lobby").map(o => o.attributes.to);
  assert.deepEqual(lobbyRoutes.sort(), ["court-office-central-hall", "court-office-north-meeting", "court-office-south-meeting"]);
  const reception = architecture.metadata.find(({ id }) => id === "court-office-lobby");
  assert.ok(Math.abs(reception.attributes.position[1]) < 2, "reception lies in the middle of the basement");
  for (const side of ["north", "south"]) {
    const room = architecture.metadata.find(({ id }) => id === `court-office-${side}-meeting`);
    assert.ok(room.attributes.position[1] * (side === "north" ? 1 : -1) > 2,
      `${side} meeting room lies on its side of reception`);
    const openings = architecture.objects.filter(({ kind, attributes }) =>
      kind === "opening" && attributes.mode === "notch" && attributes.host.startsWith(`court-office-${side}-meeting`));
    assert.equal(openings.length, 1, `${side} meeting room has one door`);
  }
  assert.ok(report.routes.every(route => route.reachable));

  const doc = collisionExport();
  for (const { side, west, east, south, north } of entryFlights) {
    const frontageId = `court-office-${side}-grade-frontage`;
    const streetDoor = architecture.objects.find(({ id }) => id === `court-office-${side}-grade-entry`);
    assert.equal(streetDoor?.attributes.host, frontageId, `${side} has a door through the exterior wall`);
    assert.equal(streetDoor.attributes.mode, "notch", `${side} street door has a walk-through opening`);
    assert.ok(streetDoor.attributes.width >= 1.5 && streetDoor.attributes.height >= 2.1,
      `${side} street door has a usable clear opening`);
    for (const office of ["west", "east"]) {
      const from = `court-office-${side}-grade-lobby`;
      const to = `court-office-${side}-grade-${office}-office`;
      const connection = routes.find(({ attributes }) => attributes.from === from && attributes.to === to);
      assert.ok(connection && report.routes.some(({ id, reachable }) => id === connection.id && reachable),
        `${side} lobby reaches the ${office} ground-floor office`);
    }

    const roofId = `court-office-${side}-grade-roof`;
    const roof = doc.nodes.find(node => node.extras?.objectId === roofId && node.extras?.collidable);
    assert.ok(roof, `${side} stair has a physical overhead slab`);
    const bounds = doc.accessors[doc.meshes[roof.mesh].primitives[0].attributes.POSITION];
    assert.ok(bounds.min[0] <= west && bounds.max[0] >= east && bounds.min[1] <= south && bounds.max[1] >= north,
      `${side} roof covers the full stair footprint`);
    assert.ok(bounds.min[2] >= 3.2 - epsilon, `${side} stair has 3.2 m of clearance at the upper landing`);

    for (const [edge, fromX, toX] of [["west", -31, west], ["east", east, -19]]) {
      const id = `court-office-${side}-${edge}-grade`;
      const plateau = doc.nodes.find(node => node.extras?.objectId === id && node.extras?.collidable);
      assert.ok(plateau, id);
      const primitive = doc.meshes[plateau.mesh].primitives[0];
      const { min, max } = doc.accessors[primitive.attributes.POSITION];
      assert.ok(min.every((v, i) => Math.abs(v - [fromX, south, -4][i]) < epsilon), id);
      assert.ok(max.every((v, i) => Math.abs(v - [toX, north, 0][i]) < epsilon), id);
    }
  }
});

// Clip the compiled surface polygon against an axis-aligned gameplay brush.
function overlapArea(points, { lo, hi }) {
  for (const axis of [0, 1]) {
    for (const [limit, sign] of [[lo[axis], 1], [hi[axis], -1]]) {
      const clipped = [];
      for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        const a = sign * (p[axis] - limit), b = sign * (q[axis] - limit);
        if (a >= 0) clipped.push(p);
        if (a * b < 0) clipped.push(p.map((v, k) => v + (q[k] - v) * a / (a - b)));
      }
      points = clipped;
    }
  }
  return Math.abs(points.reduce((sum, p, i) => {
    const q = points[(i + 1) % points.length];
    return sum + p[0] * q[1] - q[0] * p[1];
  }, 0)) / 2;
}

function profileInWorld(architecture, part) {
  const profile = architecture.declarations.find(p => p.id === part.attributes.profile);
  const [x, y, z, origin] = part.matrix;
  return profile.attributes.points.map(p => origin.map((v, i) => v + p[0] * x[i] + p[1] * y[i] + p[2] * z[i]));
}

test("compiled asphalt clears the spawn points, stairs, cover and walls", native, () => {
  const architecture = collisionExport().extras.superspec.architecture;
  const roads = architecture.objects.filter(o => o.attributes.material === "builtin:asphalt" && o.id.endsWith("/route"));
  const obstacles = envelopes.filter(e => e.collidable !== "false").concat(spawnBodies);
  assert.equal(roads.filter(o => o.id.startsWith("plaza-")).length, 3);
  for (const road of roads) {
    const points = profileInWorld(architecture, road);
    for (const target of obstacles) {
      if (target.hi[2] <= .02 || target.lo[2] >= 1.82) continue;
      assert.ok(overlapArea(points, target) < 1e-8, road.id + " crosses " + target.id);
    }
  }
});

test("freight asphalt and painted edges continue across both colonnade joints", native, () => {
  const architecture = collisionExport().extras.superspec.architecture;
  for (const [yard, y] of [["north", 20], ["south", -20]]) {
    for (const part of ["route", "route/left-line-0", "route/right-line-0"]) {
      function ends(parcel) {
        const id = `plaza-${parcel}/${part}`;
        const object = architecture.objects.find(o => o.id === id);
        assert.ok(object, id);
        const joint = profileInWorld(architecture, object).filter(p => Math.abs(p[1] - y) < 1e-6 && p[0] > 19);
        assert.ok(joint.length >= 2, `${id} stops before y=${y}`);
        const xs = joint.map(p => p[0]);
        return [Math.min(...xs), Math.max(...xs)];
      }
      const a = ends(yard + "-freight-yard"), b = ends("east-colonnade");
      const tolerance = part === "route" ? .01 : epsilon;
      assert.ok(a.every((x, i) => Math.abs(x - b[i]) <= tolerance), `${part} joint at y=${y}: ${a} vs ${b}`);
    }
  }
});

test("each hidden outdoor slab has one flush visual foundation and a continuous plaza surface", native, () => {
  const architecture = collisionExport().extras.superspec.architecture;
  const surfaces = architecture.floors.filter(f => /^plaza-[^/]+\/ground(?:\/|$)/.test(f.id));
  const footprints = [...aml.matchAll(/<floor\s+id="plaza-[^"]+"([^>]+)\/>/g)].map(([, attributes]) => {
    const origin = attributes.match(/position="([^"]+)"/)[1].split(" ").map(Number);
    return attributes.match(/points="([^"]+)"/)[1].split(";").map(point =>
      point.trim().split(/\s+/).map((value, axis) => Number(value) + origin[axis]));
  });
  const supports = envelopes.filter(e => e.id.endsWith("-support") && e.id !== "brush-5-support");
  assert.equal(new Set(surfaces.map(f => f.id.split("/")[0])).size, 8);
  assert.equal(supports.length, 16);
  assert.ok(surfaces.some(f => f.id === "plaza-lower-hall-and-passages/ground"));
  for (const id of ["brush-1-support", "brush-4-support"]) {
    const slab = byId.get(id);
    const floor = surfaces.find(f => f.id === "plaza-lower-hall-and-passages/ground");
    const area = floor.triangles.reduce((sum, t) => sum + overlapArea(t.map(i => floor.points[i]), slab), 0);
    assert.ok(Math.abs(area - (slab.hi[0] - slab.lo[0]) * (slab.hi[1] - slab.lo[1])) < epsilon, id);
  }
  for (const base of supports) {
    const reference = byId.get(base.id.slice(0, -"-support".length));
    assert.equal(reference.visible, "false", reference.id);
    assert.deepEqual(base.lo, reference.lo);
    assert.deepEqual(base.hi.slice(0, 2), reference.hi.slice(0, 2));
    const z = reference.hi[2];
    const area = (base.hi[0] - base.lo[0]) * (base.hi[1] - base.lo[1]);
    const surveyed = footprints.reduce((sum, ring) => sum + overlapArea(ring, base), 0);
    assert.ok(Math.abs(surveyed - area) < 1e-8, `${base.id} has ${surveyed} m² of surveyed plaza over ${area} m²`);
    let covered = 0;
    let cutPieces = 0;
    for (const floor of surfaces) {
      const overlap = floor.triangles.reduce((sum, t) => sum + overlapArea(t.map(i => floor.points[i]), base), 0);
      if (overlap < 1e-8) continue;
      const slab = architecture.objects.find(o => o.id === floor.id);
      assert.ok(floor.points.every(p => p[2] === z), floor.id + " / " + reference.id);
      assert.equal(base.hi[2], z - slab.attributes.thickness, base.id);
      covered += overlap;
      if (/\/ground\//.test(floor.id)) cutPieces++;
    }
    // The plaza cutter drops rounding fragments below 10 mm² at a seam.
    const cutResidue = cutPieces * 1e-5;
    assert.ok(Math.abs(covered - area) < 1e-8 + cutResidue, `${base.id} has ${covered} m² of plaza over ${area} m²`);
  }
});

function checkEntrances(architecture, obstacles) {
  const { objects } = architecture;
  for (const office of envelopes.filter(e => e.kind === "building")) {
    const z = office.lo[2];
    const doors = objects.filter(o => o.assemblies.includes(office.id)
      && o.attributes.src?.includes("glazed-entry-frame") && Math.abs(o.matrix[3][2] - z) < .12);
    if (office.id.startsWith("perimeter-")) {
      assert.equal(doors.length, 0, "the side wall has no apparent exit");
      continue;
    }
    assert.equal(doors.length, 1, office.id);
    const [along, inward, , origin] = doors[0].matrix;
    const width = JSON.parse(doors[0].attributes.parameters).width;
    const axis = Math.abs(inward[0]) > .9 ? 0 : 1;
    const face = inward[axis] > 0 ? office.lo[axis] : office.hi[axis];
    if (office.id.endsWith("-office")) {
      const court = Math.min(Math.abs(office.lo[1]), Math.abs(office.hi[1])) >= 9;
      assert.equal(axis, court ? 0 : 1, office.id);
      assert.equal(Math.abs(face), court ? 10 : 2, office.id);
    }
    // Start at the building line, outside any recess. Include visible
    // obstacles and the game's hidden, finer collision slices.
    const a = origin.slice(0, 2);
    a[axis] = face;
    const b = a.map((v, i) => v + along[i] * width - inward[i] * 1.5);
    const lo = a.map((v, i) => Math.min(v, b[i]) + .001);
    const hi = a.map((v, i) => Math.max(v, b[i]) - .001);
    const area = { lo: [...lo, z + .12], hi: [...hi, z + 2.1] };
    for (const e of obstacles) assert.equal(volume(area, e), 0, office.id + " / " + e.id);
    const deck = envelopes.some(e => e.kind === "box" && Math.abs(e.hi[2] - z) < .12
      && lo.every((v, i) => v >= e.lo[i] - epsilon && hi[i] <= e.hi[i] + epsilon));
    assert.ok(deck, office.id + " needs a level landing");
  }
}

test("compiled entrances face the walks with full-width level approaches clear of steps", native, () => {
  checkEntrances(collisionExport().extras.superspec.architecture, envelopes);
});

test("plaza furniture and shrubs stay inside the surveyed seats and planter beds", staged, () => {
  const scene = deliveredScene();
  const seen = new Set();
  for (const m of [...scene.meshes, ...scene.batches]) {
    const match = /^(?:bench|tree-shrub)-(\d+)/.exec(m.objectId);
    if (!match) continue;
    const b = survey.brushes[Number(match[1])], [lo, hi] = m.bounds;
    assert.ok(lo[0] >= b.minX - epsilon && hi[0] <= b.maxX + epsilon
      && lo[1] >= -b.maxZ - epsilon && hi[1] <= -b.minZ + epsilon, m.id + " protrudes into a walk");
    if (m.visible) seen.add(m.objectId);
    for (const spawn of spawnBodies) assert.equal(volume(spawn, { lo, hi }), 0, spawn.id + " / " + m.id);
  }
  const expected = [...aml.matchAll(/ id="((?:bench|tree-shrub)-[^"]+)"/g)].map(m => m[1]);
  assert.ok(expected.length > 0);
  assert.deepEqual(seen, new Set(expected));
});

test("assembled plaza finishes, props and entrances keep gameplay routes clear", staged, () => {
  const scene = deliveredScene();
  const obstacles = [...envelopes];
  const props = new Set([...aml.matchAll(/<object\s+id="([^"]+)"/g)].map(match => match[1]));
  const grounds = scene.architecture.floors.filter(f => f.id.startsWith("plaza-") && f.id.endsWith("/ground"));
  const seen = new Set();
  for (const { objectId, bounds: [lo, hi], visible } of [...scene.meshes, ...scene.batches]) {
    if (!visible) continue;
    if (objectId.startsWith("plaza-")) {
      const parcel = objectId.split("/")[0];
      const ground = grounds.find(f => f.id === parcel + "/ground");
      assert.ok(ground && hi[2] <= ground.points[0][2] + .02, objectId + " rises into a walk");
      seen.add(parcel);
    } else if (props.has(objectId.split("/")[0]) || /^(bench-|tree-shrub-)/.test(objectId)) {
      obstacles.push({ id: objectId, lo, hi });
    }
  }
  assert.deepEqual(seen, new Set(grounds.map(f => f.id.split("/")[0])));
  checkEntrances(scene.architecture, obstacles);
});

test("baked glazing runs along the arena-facing side of both perimeter offices", staged, () => {
  const world = deliveredScene();
  for (const { side, line, ends, facadePart } of boundaryRuns) {
    const panes = [...world.meshes, ...world.batches].filter(m => m.visible &&
      m.objectId.startsWith(`perimeter-${side}/facade/`) && m.objectId.includes(facadePart) &&
      m.objectId.endsWith("/pane") && m.bounds.every(point => Math.abs(point[0] - line) < 0.16));
    assert.equal(panes.length, 2, side);
    for (const { bounds: [lo, hi] } of panes) {
      assert.ok(Math.abs(lo[1] - ends[0]) < epsilon && Math.abs(hi[1] - ends[1]) < epsilon, side);
    }
  }
});
