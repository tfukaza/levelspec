import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import survey from "./layout.json" with { type: "json" };

// Inspect the standalone boxes and building envelopes emitted by port.mjs.
// All use axis-aligned metres, including the rotated perimeter office.
const aml = readFileSync(new URL("scene.aml", import.meta.url), "utf8");
const envelopes = [...aml.matchAll(/<(building|box)\b([^>]+)\/>/g)].map(([, kind, attributes]) => {
  const a = Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]+)"/g)].map(m => m.slice(1)));
  const p = a.position.split(" ").map(Number);
  const yaw = Number(a.rotation?.split(" ")[2] ?? 0);
  assert.equal(Math.abs(yaw % 90), 0);
  const w = Number(a.width), d = Number(a.depth);
  const extent = [[w, d], [-d, w], [-w, -d], [d, -w]][((yaw / 90) % 4 + 4) % 4];
  const q = p.map((v, i) => Number((v + (extent[i] ?? Number(a.height))).toFixed(4)));
  return { ...a, kind, lo: p.map((v, i) => Math.min(v, q[i])), hi: p.map((v, i) => Math.max(v, q[i])) };
});
const byId = new Map(envelopes.map(e => [e.id, e]));
const factoryWalls = new Map([...aml.matchAll(/<visual-item id="([^"]+)" src="@standard\/industrial\/factory-wall-run\.item\.json" position="([^"]+)" rotation="0 0 (\d+)" parameters='([^']+)'\/>/g)]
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
  skip: !process.env.STOA_MANIFEST && "Set STOA_MANIFEST to the baked manifest.json",
};
let manifest;
function deliveredScene() {
  return manifest ??= JSON.parse(readFileSync(process.env.STOA_MANIFEST));
}

test("mobile probes cover placed Studio meshes and instance batches", staged, () => {
  const scene = deliveredScene();
  const receivers = [...scene.meshes, ...scene.batches].filter(m => m.visible)
    .map(({ objectId, bounds: [lo, hi] }) => ({ id: objectId, lo, hi }));
  for (const part of ["pendant-north", "pendant-south", "outlet-orange", "outlet-blue", "outlet-red", "outlet-gold"]) {
    assert.ok(receivers.some(m => m.id.startsWith(`item/upper-hall-${part}`)), `Expected ${part} in the assembled Studio scene`);
  }
  checkProbeCoverage(receivers);
});
const volume = (a, b) => a.lo.reduce((product, v, i) =>
  product * Math.max(0, Math.min(a.hi[i], b.hi[i]) - Math.max(v, b.lo[i])), 1);

test("collision preserves every surveyed brush, including hidden stairs and building proxies", () => {
  const physical = envelopes.filter(e => e.collidable !== "false");
  let count = 0;
  survey.brushes.forEach((b, i) => {
    if (b.deco || b.backdrop) return;
    const shape = byId.get(`brush-${i}`);
    assert.notEqual(shape.collidable, "false");
    assert.deepEqual(shape.lo, [b.minX, -b.maxZ || 0, b.minY], shape.id);
    assert.deepEqual(shape.hi, [b.maxX, -b.minZ || 0, b.maxY], shape.id);
    count++;
  });
  assert.equal(physical.length, count);
});

test("the four office blocks cover their surveyed solids exactly and keep the side passages open", () => {
  const solids = Array.from({ length: 14 }, (_, i) => byId.get(`brush-${761 + i}`));
  const shells = envelopes.filter(e => /^brush-\d+-(office|foundation|return-inner|return-outer)$/.test(e.id));
  assert.equal(shells.filter(e => e.kind === "building").length, 8);
  for (const e of solids) assert.equal(e.visible, "false");
  for (const [source, target] of [[solids, shells], [shells, solids]]) {
    for (const a of source) {
      for (const b of source) if (a !== b) assert.equal(volume(a, b), 0, a.id + " / " + b.id);
      assert.equal(target.reduce((sum, b) => sum + volume(a, b), 0), volume(a, a), a.id);
    }
  }
});

test("office footprints clear every exposed wall and step", () => {
  const visible = envelopes.filter(e => e.visible !== "false");
  for (const office of visible.filter(e => e.kind === "building")) {
    for (const e of visible) if (e !== office) assert.equal(volume(office, e), 0, office.id + " / " + e.id);
  }
});

const boundaryRuns = [
  { side: "west", brush: 758, face: "hi", line: -31, facadePart: "/ribbon/" },
  { side: "east", brush: 760, face: "lo", line: 31, facadePart: "/glass/" },
];

test("perimeter offices replace the continuous side walls between the spawn ends", () => {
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
  assert.equal(envelopes.filter(e => e.kind === "building").length, 10);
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

test("the east passage floor, parapets and bridge caps meet flush", () => {
  for (const [left, right] of [[110, "381-finish"], [113, "682-finish"],
    [95, 150], [150, 146], [96, 151], [151, 147]]) {
    assert.equal(byId.get(`brush-${left}`).hi[0], byId.get(`brush-${right}`).lo[0]);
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

test("compiled plaza preserves all gameplay solids, including stairs, and leaves spawns clear", native, () => {
  const doc = collisionExport();
  for (const [kind, positions] of [["attacker_spawn", survey.tSpawns], ["defender_spawn", survey.ctSpawns]]) {
    const spawns = doc.extras.superspec.architecture.metadata.filter(m => m.attributes.kind === kind);
    assert.deepEqual(spawns.map(m => m.attributes.position), positions.map(p => [p.x, -p.z, p.y]));
  }
  const remaining = new Map(envelopes.filter(e => e.collidable !== "false").map(e => [e.id, e]));
  for (const node of doc.nodes.filter(n => n.extras?.collidable)) {
    const id = node.extras.objectId;
    const expected = remaining.get(id);
    assert.ok(expected, `unexpected collision at ${id}`);
    remaining.delete(id);
    const primitives = doc.meshes[node.mesh].primitives;
    assert.equal(primitives.length, 1, id);
    const { min: lo, max: hi } = doc.accessors[primitives[0].attributes.POSITION];
    for (const [a, b] of [[lo, expected.lo], [hi, expected.hi]]) {
      assert.ok(a.every((n, i) => Math.abs(n - b[i]) <= epsilon), `${id} expected ${b}, got ${a}`);
    }
    for (const spawn of spawnBodies) assert.equal(volume(spawn, { lo, hi }), 0, spawn.id + " / " + id);
  }
  assert.deepEqual([...remaining.keys()], []);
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
  const surfaces = architecture.floors.filter(f => f.id.startsWith("plaza-") && f.id.endsWith("/ground"));
  const supports = envelopes.filter(e => e.id.endsWith("-support"));
  assert.equal(surfaces.length, 9);
  assert.equal(supports.length, 17);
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
    let covered = 0;
    for (const floor of surfaces) {
      const overlap = floor.triangles.reduce((sum, t) => sum + overlapArea(t.map(i => floor.points[i]), base), 0);
      if (overlap < 1e-8) continue;
      const slab = architecture.objects.find(o => o.id === floor.id);
      assert.ok(floor.points.every(p => p[2] === z), floor.id + " / " + reference.id);
      assert.equal(base.hi[2], z - slab.attributes.thickness, base.id);
      covered += overlap;
    }
    assert.ok(Math.abs(covered - area) < 1e-8, `${base.id} has ${covered} m² of plaza over ${area} m²`);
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
  const grounds = scene.architecture.floors.filter(f => f.id.startsWith("plaza-") && f.id.endsWith("/ground"));
  const seen = new Set();
  for (const { objectId, bounds: [lo, hi], visible } of [...scene.meshes, ...scene.batches]) {
    if (!visible) continue;
    if (objectId.startsWith("plaza-")) {
      const parcel = objectId.split("/")[0];
      const ground = grounds.find(f => f.id === parcel + "/ground");
      assert.ok(ground && hi[2] <= ground.points[0][2] + .02, objectId + " rises into a walk");
      seen.add(parcel);
    } else if (/^(item\/|bench-|tree-shrub-)/.test(objectId)) {
      obstacles.push({ id: objectId, lo, hi });
    }
  }
  assert.deepEqual(seen, new Set(grounds.map(f => f.id.split("/")[0])));
  checkEntrances(scene.architecture, obstacles);
});

test("baked glazing runs along the arena-facing side of both perimeter offices", staged, () => {
  const world = deliveredScene();
  for (const { side, line, facadePart } of boundaryRuns) {
    const panes = [...world.meshes, ...world.batches].filter(m => m.visible &&
      m.objectId.startsWith(`perimeter-${side}/facade/`) && m.objectId.includes(facadePart) &&
      m.objectId.endsWith("/pane") && m.bounds.every(point => Math.abs(point[0] - line) < 0.16));
    assert.equal(panes.length, 2, side);
    for (const { bounds: [lo, hi] } of panes) {
      assert.ok(lo[1] < -27 && hi[1] > 27, side);
    }
  }
});
