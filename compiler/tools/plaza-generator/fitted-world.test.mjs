import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import init, { Compiler } from "../../generated/wasm/superspec_wasm.js";
import { nativeExecutable } from "../native-executable.mjs";
import { fitPlazaParcel } from "./fitted-plaza.ts";
import { bounds, offset } from "./geometry.ts";

function sceneManifest(packet) {
  const bytes = Buffer.from(packet.buffer, packet.byteOffset, packet.byteLength);
  const manifest = JSON.parse(bytes.subarray(8, 8 + bytes.readUInt32LE(4)));
  assert.equal(manifest.success, true, JSON.stringify(manifest.diagnostics));
  return manifest;
}

function near(actual, expected, tolerance = .0015) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
}

test("native and web compilers preserve fitted garden surfaces, road, work pads, paint and split forklift collision", async t => {
  const elevation = 2.3;
  const {layout, aml} = fitPlazaParcel({
    id: "dock", program: "industrial", seed: 19, density: "standard", elevation,
    boundary: [[3,2],[24,2],[24,20],[3,20]], entrances: [[3,8],[24,8]], pathWidth: 3,
    keepClear: [[[23.84,9.845],[23.90,9.905]], [[3.10,5.345],[3.16,5.405]]],
  });
  const radians = 27*Math.PI/180;
  const garden = fitPlazaParcel({id:"park", program:"garden", gardenStyle:"lawn", seed:1, density:"standard",
    boundary:[[0,34],[25,34],[25,56],[0,56]], entrances:[[0,43],[25,43],[12,56]], pathWidth:2.6});
  const floor = garden.layout.regions.find(r => r.role === "lawn");
  const deck = garden.layout.regions.find(r => r.role === "timber-deck");
  assert.ok(floor && deck);
  const world = ([x,y]) => offset([0,0],radians,x,y);
  const source = `<architecture version="1" id="site" theme="modern-industrial">
    ${aml.replace('<group id="dock"','<group id="dock" rotation="0 0 27"')}
    ${garden.aml}
    <floor id="legacy" points="0 0;26 0;26 9;0 9" position="50 0 0" circulation="crossing" gates="0 1;26 1"
           path-width="2" keep-clear="0 5.1;26 9;8 2;9 5.1;17 2;18 5.1"/>
  </architecture>`;
  const dir = mkdtempSync(join(tmpdir(), "levelspec-fitted-world-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const file = join(dir, "dock.aml");
  writeFileSync(file, source);
  const native = sceneManifest(execFileSync(nativeExecutable("levelspec-compiler", process.env.RUST_CLI), ["scene", file],
    {maxBuffer: 64 * 1024 * 1024, windowsHide: true}));

  await init({module_or_path: readFileSync(new URL("../../generated/wasm/superspec_wasm_bg.wasm", import.meta.url))});
  const compiler = new Compiler();
  t.after(() => compiler.free());
  const images = new URL("../../crates/engine/src/materialspec/assets/images/", import.meta.url);
  for (const name of readdirSync(images).filter(name => name.endsWith(".png"))) {
    compiler.set_asset("superspec-material:"+name, readFileSync(new URL(name, images)));
  }
  const report = JSON.parse(compiler.validate(source, 1));
  assert.equal(report.success, true, JSON.stringify(report.diagnostics));
  assert.equal(report.navigationStatus, "sampled");
  const web = sceneManifest(compiler.compile(source, 1));

  for (const scene of [native, web]) {
    const mesh = id => {
      const result = scene.meshes.find(m => m.id === id);
      assert.ok(result, id);
      return result;
    };
    const ground = mesh("$collision/dock/base/ground");
    const grass = mesh("park/"+floor.id);
    const deckJoint = mesh("park/"+deck.id);
    const boards = scene.meshes.filter(m => m.id.startsWith("park/"+deck.id+"/pavers-"));
    assert.ok(boards.length > 1);
    for (const board of boards) {
      near(board.bounds[1][2],grass.bounds[1][2]);
      assert.ok(board.bounds[1][2] > deckJoint.bounds[1][2]);
    }
    const walk = mesh("park/arrival-walk");
    near(walk.bounds[0][0],0);
    near(walk.bounds[1][0],25);
    near(walk.bounds[1][1],56);
    assert.ok(scene.colliders.includes("$collision/park/base/ground"));
    assert.ok(!scene.colliders.some(name => /park\/(lawn-\d+|deck-\d+|arrival-walk)(\/pavers-\w+)?$/.test(name)));
    assert.ok(scene.colliders.some(name => name.includes("park/"+deck.id+"/cafe-table-1/collision/table")));
    near(ground.bounds[1][2], elevation);
    const road = mesh("dock/route");
    const roadCorners = layout.route.centerline.flatMap(([x,y]) =>
      [world([x, y-layout.route.width/2]), world([x, y+layout.route.width/2])]);
    near(road.bounds[0][0], Math.min(...roadCorners.map(p => p[0])));
    near(road.bounds[1][0], Math.max(...roadCorners.map(p => p[0])));
    near(road.bounds[1][1]-road.bounds[0][1], bounds(roadCorners).height);
    assert.ok(road.bounds[0][2] > ground.bounds[1][2]);
    for (const region of layout.regions.filter(r => r.role === "service-bay" || r.role === "staff-walk")) {
      const expected = bounds(region.polygon.map(world));
      const actual = mesh("dock/"+region.id).bounds;
      near(actual[1][0]-actual[0][0], expected.width);
      near(actual[1][1]-actual[0][1], expected.height);
    }
    const crossing = layout.markings.findIndex(m => m.role === "crosswalk");
    const marking = layout.markings[crossing];
    const paint = mesh(`dock/${marking.owner || "ground"}/crosswalk-${crossing}`);
    const paintBounds = bounds(marking.polygon.map(world));
    near(paint.bounds[1][0]-paint.bounds[0][0], paintBounds.width);
    near(paint.bounds[1][1]-paint.bounds[0][1], paintBounds.height);
    const forklift = layout.props.find(prop => prop.role === "forklift");
    const id = `$collision/dock/${forklift.region}/forklift-1/collision/`;
    assert.equal(scene.colliders.filter(name => name.startsWith(id.replace(/collision\/$/,""))).length,3);
    assert.equal(scene.colliders.filter(name => name.includes("/legacy/compact-loading/1/forklift/")).length,3);
    for (const part of ["vehicle", "left-fork", "right-fork"]) {
      assert.ok(scene.colliders.includes(id+part));
      assert.equal(mesh(id+part).visible, false);
    }
    const vehicle = mesh(id+"vehicle").bounds;
    const center = vehicle[0].map((n,axis) => (n+vehicle[1][axis])/2);
    const [cx,cy] = world(offset(forklift.center,forklift.rotationRadians,-.4975,0));
    near(center[0], cx, .004);
    near(center[1], cy, .004);
    near(vehicle[1][2]-vehicle[0][2], 2.26);
  }
});
