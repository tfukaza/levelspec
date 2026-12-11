import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Scene } from "three";
import { World } from "../../studiospec/src/world.ts";
import { BuildRegistry, ObjectEdit } from "../../studiospec/src/build.ts";
import { BoxScene } from "../../studiospec/three/box-scene.ts";
import { buildFramedOffice, framedOfficeGenerator } from "./framed-office.ts";
import { proceduralKitId, proceduralKits } from "./catalog.ts";
import { generators } from "../generators.ts";
import { buildFramedWindow } from "./framed-window.ts";
import { modelSources } from "../../studiospec/src/model.ts";

const registry = new BuildRegistry(new Map([[framedOfficeGenerator, buildFramedOffice]]));
const build = (parameters: Record<string, unknown>) => registry.build({ generator: framedOfficeGenerator, parameters });

test("shipped Framed Window exteriors and authored room companions rebuild from the same generator", async () => {
  const generate = (parameters: Record<string, unknown>, context: Record<string, unknown> = {}, seed = 0) =>
    buildFramedWindow({parameters, context, seed, signal:new AbortController().signal});
  const fixtures = [
    ["studiospec/assets/tokyo-office/framed-window-office.prefab.json", generate({floors:4})],
    ["studiospec/assets/tokyo-office/framed-window-office-courses.prefab.json", generate({floors:4,lod:"street-courses"})],
    ["construction/fixtures/framed-ground.prefab.json", generate({width:14.4,depth:10.4,floors:3,shell:"ground-access",planter:"reception",roofUnit:"paired-vents"},{amlInterior:true},1)],
    ["construction/fixtures/framed-upper.prefab.json", generate({width:14.4,depth:10.4,floors:3,shell:"upper-storeys",roofUnit:"paired-vents"})],
  ] as const;
  for (const [path, prefab] of fixtures) {
    assert.deepEqual(prefab, JSON.parse(await readFile(new URL("../../crates/engine/src/"+path,import.meta.url),"utf8")));
  }
  const ground = fixtures[2][1].root;
  const layout = ground.components!.find(c => c.id === "floorplan")!.config!.parameters as {seed:number};
  assert.equal(layout.seed,1);
  assert(!ground.children!.some(node => node.id === "collision" || node.id === "wall-street-ground"));
  const planter = ground.children!.find(n => n.id === "entry-planter")!;
  assert(Math.abs(planter.transform!.position![1] + 0.567 - (-5.222)) < 1e-9);
  const disabled = generate({lodDistance:0});
  assert(!disabled.root.children!.some(node => node.id === "terminal-shell"));
  assert.throws(() => generate({width:14.45}));
  assert.throws(() => generate({shell:"solid"}, {amlInterior:true}));
  assert.throws(() => generate({shell:"ground-access",door:"open"}, {amlInterior:true}));
});

test("authored Framed Window parts keep course, glazing, lobby, threshold and roof seats", () => {
  for (const shell of ["solid","ground-access","upper-storeys"]) {
    const office = buildFramedWindow({parameters:{shell,width:17.18,floors:6,...(shell === "ground-access" ? {door:"open"} : {})},
      context:{},seed:1,signal:new AbortController().signal});
    const children = office.root.children!;
    const part = (id: string) => children.find(n => n.id === id);
    assert.deepEqual(part("roof-deck")?.transform?.position,[-7.225,-5.225,26.83]);
    assert.deepEqual(part("office-6-pane-9")?.transform?.position,[4.665,-4.7005,21.535]);
    assert.equal(!!part("entry-lobby"),shell === "solid");
    assert.equal(!!part("entry-recessed-drain"),shell !== "upper-storeys");
    assert.equal(!!part("wall-west-ground"),shell !== "upper-storeys");
    assert.equal(part("terminal-shell")?.components?.[0].config?.parameters &&
      (part("terminal-shell")!.components![0].config!.parameters as {upperOnly:boolean}).upperOnly,shell !== "solid");
    const near = office.root.components![0].config!.near as string[];
    assert.equal(near.includes("office-5-pane-7"), true);
    assert.equal(near.includes("terminal-shell"), false);
    assert.equal(near.includes("entry-cast-stair"), shell === "solid");
    assert(modelSources(office).size < children.length / 2);
    if (shell !== "ground-access") continue;
    const geometry = new BoxScene(new Scene());
    const world = new World(new Map(geometry.providers).set("render.model", () => ({})));
    try {
      world.spawn("office", office); geometry.sync();
      assert(!geometry.containsPoint([-1,-4.75,1.4]),"open door");
      assert(geometry.containsPoint([-2.285,-4.12,1.4]),"swung leaf");
      assert(geometry.containsPoint([-3.1,-4.75,1.4]),"fixed sidelight");
      assert(!geometry.containsPoint([-1,-5.756+0.53,0.34]),"worn step upper surface");
      assert(geometry.containsPoint([-1,-5.756+0.53,0.334]),"sloped wearing course");
    } finally { world.dispose(); geometry.dispose(); }
  }
});

test("street course LOD groups replace pane and frame details, retaining the hybrid podium and fascia", () => {
  const office = buildFramedWindow({parameters:{lod:"street-courses",width:15.79,depth:11.7,floors:2,shell:"upper-storeys"},
    context:{},seed:0,signal:new AbortController().signal});
  assert.equal(office.root.components!.length,2);
  for (const [i,lod] of office.root.components!.entries()) {
    const row = `office-${i+1}`, parts = office.root.children!;
    const near = lod.config!.near as string[];
    assert.equal(lod.config!.distance,40);
    assert.equal(lod.config!.far,row+"-course-proxy");
    assert.equal(near.length,9);
    assert(near.every(id => id === row+"-frame" || id.startsWith(row+"-pane-")));
    const model = (id: string) => parts.find(node => node.id === id)!.components![0].config!;
    assert.deepEqual(model(row+"-mullion-1").repeat,{count:7,step:[1.39,0,0]});
    assert.deepEqual(model(row+"-course-proxy").parameters,{bays:8,finish:i ? "Blue" : "Umber",paneSetback:i ? 0 : 0.0295});
  }
});

test("Framed Window office preserves the stock grid, height and entrance as dimensions change", async () => {
  const geometry = new BoxScene(new Scene());
  const world = new World(geometry.providers);
  try {
    const prefab = await build({ shell: "ground-access", floors: 4 });
    const resized = await build({ shell: "ground-access", width: 15.79, depth: 11.7, floors: 5 });
    for (const [source, east, roof] of [[prefab, 7.2, 20.11], [resized, 8.59, 23.47]] as const) {
      // Exchange JSON with a player process that has only mesh and collider providers.
      world.spawn("office", JSON.parse(JSON.stringify(source)));
      geometry.sync();
      assert.equal(world.get("office/east")!.transform.position[0], east);
      assert.equal(geometry.containsPoint([east - 0.2, 0, 1]), true);
      assert.equal(geometry.containsPoint([east + 0.2, 0, 1]), false);
      assert.equal(geometry.containsPoint([0, 0, roof + 0.12]), true);
      assert.equal(geometry.containsPoint([-1.25, -4.74, 1]), false, "open 2.18 m entrance");
      assert.equal(geometry.containsPoint([-3, -4.74, 1]), true, "fixed sidelight");
      world.despawn("office");
    }
    world.spawn("rotated", prefab, { rotation: [0, 0, 90], position: [10, -1, 0] });
    geometry.sync();
    assert.equal(geometry.containsPoint([14.74, -2.25, 1]), false);
    assert.equal(geometry.containsPoint([14.74, -4, 1]), true);
  } finally { world.dispose(); geometry.dispose(); }
});

test("solid and upper-storey shells retain independent canonical collision", async () => {
  for (const shell of ["upper-storeys", "solid"]) {
    const geometry = new BoxScene(new Scene());
    const world = new World(geometry.providers);
    try {
      world.spawn("office", await build({ shell }));
      geometry.sync();
      assert.equal(geometry.containsPoint([0, 0, 2]), shell === "solid");
      assert.equal(geometry.containsPoint([0, 0, 4]), true);
      assert.equal(geometry.containsPoint([0, 0, 20.2]), false);
    } finally { world.dispose(); geometry.dispose(); }
  }
});

test("invalid edits retain the accepted office, with both ends of its modular ranges available", async () => {
  const session = new ObjectEdit(registry);
  let installations = 0;
  await session.update({ generator: framedOfficeGenerator, parameters: { width: 22.74, depth: 16.9, floors: 9 } }, () => installations++);
  const accepted = session.accepted;
  for (const parameters of [{ width: 14.41 }, { depth: "12" }, { floors: 1.5 }, { floors: null }, { shell: "other" }, { height: 112 }]) {
    await assert.rejects(session.update({ generator: framedOfficeGenerator, parameters }, () => installations++));
    assert.equal(session.accepted, accepted);
  }
  assert.equal(installations, 1);
  await build({ width: 14.4, depth: 10.4, floors: 2 });
});

test("all eight plan kits reproduce the CLI prefab and the visual-only envelope has no solids", async () => {
  const cli = new BuildRegistry(generators);
  assert.equal(Object.keys(proceduralKits).length, 8);
  for (const [name, kit] of Object.entries(proceduralKits)) {
    assert.equal(proceduralKitId(kit.id), name);
    const parameters = { width: kit.width.min, depth: kit.depth.min, floors: kit.floors.min };
    const expected = await cli.build({ generator: kit.id, parameters, seed: 123 });
    assert.deepEqual(kit.build({parameters, seed: 123, context: {}, signal: new AbortController().signal}), expected, name);
  }
  const geometry = new BoxScene(new Scene());
  const world = new World(geometry.providers);
  try {
    for (const shell of ["solid", "ground-access", "upper-storeys"]) {
      const prefab = await build({ shell, collidable: false });
      assert(prefab.root.children!.some(child => child.components?.some(c => c.type === "render.boxes")));
      world.spawn("office", prefab);
      geometry.sync();
      assert(!geometry.containsPoint([7.0, 0, 8]));
      world.despawn("office");
    }
  } finally { world.dispose(); geometry.dispose(); }
  await assert.rejects(build({ collidable: "false" }), /boolean collidable/);
});
