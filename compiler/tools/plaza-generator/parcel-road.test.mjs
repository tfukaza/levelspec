import assert from "node:assert/strict";
import test from "node:test";
import { parcelMapAml } from "./aml-output.mjs";
import { distance } from "./geometry.mjs";
import { readParcelManifest } from "./parcel-input.mjs";
import { splitParcelRoad } from "./parcel-road.mjs";

const floor = (id, left, right, elevation = 0) => ({
  id, placement: [left, -7, elevation],
  boundary: [[0,0],[right-left,0],[right-left,21],[0,21]],
});
const fromLocal = (floor, p) => p.map((v, i) => v + floor.placement[i]);
const datum = { worldOrigin: [7, -3], rotationRadians: .3 };
const frame = { unit: "meter", up: "Z", boundary: "parcel-local" };
const road = (centerline, elevation = 0) => ({ elevation, width: 3.2, centerline });

test("one curve crosses three rotated parcels in travel order and skips the deck above", () => {
  const angle = .51;
  const move = ([x,y]) => [40 + x * Math.cos(angle) - y * Math.sin(angle),
    32 + x * Math.sin(angle) + y * Math.cos(angle)];
  const sides = [
    floor("east", 27, 46), floor("deck", 0, 46, 4), floor("west", 0, 12), floor("middle", 12, 27),
  ].map(p => {
    const origin = move(p.placement);
    return {
      ...p, placement: [...origin, p.placement[2]],
      boundary: p.boundary.map(v => move(fromLocal(p, v)).map((w,i) => w - origin[i])),
    };
  });
  const sample = x => 3 + 3 * Math.sin((x - 19) / 10);
  const xs = [0, 5, 9, 12, 15, 18, 21, 24, 26, 29, 33, 38, 46];
  const path = xs.map(x => move([x, sample(x)]));
  const pieces = splitParcelRoad(sides, road(path));
  assert.deepEqual([...pieces.keys()], ["west", "middle", "east"]);
  const inWorld = (id, v) => fromLocal(sides.find(p => p.id === id), v);
  const middleY = sample(26) + (sample(29) - sample(26)) / 3;
  for (const [left, right, gate] of [["west","middle",move([12,sample(12)])],
    ["middle","east",move([27,middleY])]]) {
    const a = pieces.get(left), b = pieces.get(right);
    assert.ok(distance(inWorld(left,a.gates[1]),gate) < 1e-9);
    assert.ok(distance(inWorld(right,b.gates[0]),gate) < 1e-9);
    assert.ok(distance(inWorld(left,a.centerline.at(-1)),gate) > .1);
    assert.ok(distance(inWorld(right,b.centerline[0]),gate) > .1);
  }
  const aml = parcelMapAml({ parcels:sides, pavingDatum:datum, roads:[road(path)] });
  const byId = new Map([...aml.matchAll(/<floor id="([^"]+)"[\s\S]*?\/>/g)].map(m => [m[1],m[0]]));
  const onMap = (id, kind) => {
    const node = byId.get(id), pair = str => str.split(" ").map(Number);
    const position = pair(node.match(/position="([^"]+)"/)[1]);
    return node.match(new RegExp(kind+'="([^"]+)"'))[1].split("; ").map(str =>
      pair(str).map((v,i) => Math.round((v + position[i]) * 1000)));
  };
  for (const [left,right] of [["west","middle"],["middle","east"]]) {
    assert.deepEqual(onMap(left,"gates")[1], onMap(right,"gates")[0]);
    const a = onMap(left,"points"), b = onMap(right,"points");
    assert.deepEqual([a[1],a[2]], [b[0],b[3]]);
  }
});

test("the map AML exporter writes floor-local gates on a diagonal shared edge", () => {
  const parcels = [
    { id:"west", placement:[0,0,0], boundary:[[0,0],[12,0],[15,10],[18,20],[0,20]],
      paving:"quay-stripe", keepClear:[[1,1],[2,2]] },
    { id:"east", placement:[12,0,0], boundary:[[0,0],[18,0],[18,20],[6,20]] },
    { id:"upper", placement:[0,0,4], boundary:[[0,0],[30,0],[30,20],[0,20]], density:"none" },
  ];
  const manifest = readParcelManifest(JSON.stringify({
    version:1, frame, pavingDatum:datum, parcels, roads:[road([[0,10],[30,10]])],
  }));
  const aml = parcelMapAml(manifest);
  const [west,east,upper] = [...aml.matchAll(/<floor [\s\S]*?\/>/g)].map(m => m[0]);
  assert.match(west, /gates="0 10; 15 10"/);
  assert.match(west, /points="0 0; 12 0; 18 20; 0 20"/);
  assert.match(east, /gates="3 10; 18 10"/);
  assert.match(west, /keep-clear="1 1; 2 2"/);
  assert.match(west, /paving-origin="7 -3"/);
  const paint = (floor, origin) => floor.match(/walk-gates="([^"]+)"/)[1].split("; ")
    .map(p => p.split(" ").map(Number)).map(([x,y]) => [Math.round((x + origin)*1000),Math.round(y*1000)])
    .sort((a,b) => a[1]-b[1]);
  assert.equal(paint(west,0).length,4);
  assert.deepEqual(paint(west,0),paint(east,12));
  assert.match(upper, /circulation="open"/);
  assert.doesNotMatch(upper, /centerline=/);
  assert.throws(() => parcelMapAml({ ...manifest, roads:[...manifest.roads, ...manifest.roads] }),
    /Parcel west can receive one crossing/);
});

test("a reservation at an exterior seam keeps the corresponding walk opening out of both floors", () => {
  const parcels = [floor("west",0,20),floor("east",20,40)];
  parcels[0].keepClear = [[16,0],[20,5]];
  const aml = parcelMapAml({parcels,pavingDatum:datum,roads:[road([[0,4],[40,4]])]});
  const gates = [...aml.matchAll(/walk-gates="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(gates,["20 18.92; 20 17.48","0 18.92; 0 17.48"]);
});

test("a narrow parcel does not leave an unmatched gate in its wider neighbour", () => {
  const parcels = [
    {id:"short", placement:[0,0,0], boundary:[[0,0],[20,0],[20,12],[0,12]]},
    {id:"deep", placement:[0,0,0], boundary:[[20,0],[40,0],[40,26],[20,12]]},
  ];
  const aml = parcelMapAml({parcels,pavingDatum:datum,roads:[road([[0,8],[40,8]])]});
  assert.doesNotMatch(aml,/walk-gates=/);
});

test("parcel road rejects gaps, overlaps, boundary runs, and repeated visits", () => {
  const pair = [floor("west",0,12),floor("east",12,26)];
  const path = road([[0,4],[26,9]]);
  assert.throws(() => splitParcelRoad([pair[0],floor("east",13,26)],path), /gap between parcels/);
  assert.throws(() => splitParcelRoad([pair[0],floor("east",11,26)],path), /overlapping parcels/);
  assert.throws(() => splitParcelRoad(pair,road([[12,-7],[12,14]])), /follows a parcel boundary/);
  assert.throws(() => splitParcelRoad(pair,road([[1,4],[26,9]])), /needs boundary gates/);
  assert.throws(() => splitParcelRoad(pair,road([[0,0],[20,0],[20,10],[0,10]])), /enters west more than once/);
  const touching = { ...floor("east",12,24), placement:[12,14,0] };
  assert.throws(() => splitParcelRoad([pair[0],touching],road([[0,6],[24,22]])), /must cross a common edge/);
  const short = [floor("west",0,12),floor("east",12,12.3)];
  assert.throws(() => splitParcelRoad(short,road([[0,-3],[12.3,9]])), /more continuation/);
});
