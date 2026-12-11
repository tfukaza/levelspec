import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Scene, Vector3 } from "three";
import { BuildRegistry } from "../../studiospec/src/build.ts";
import { modelSources } from "../../studiospec/src/model.ts";
import { World } from "../../studiospec/src/world.ts";
import { BoxScene } from "../../studiospec/three/box-scene.ts";
import { modelProvider } from "../../studiospec/three/models.ts";
import { buildNarrowStepped, narrowSteppedGenerator } from "./narrow-stepped.ts";

const host = new BuildRegistry(new Map([[narrowSteppedGenerator, buildNarrowStepped]]));
const build = (parameters: Record<string, unknown>) => host.build({ generator: narrowSteppedGenerator, parameters });

test("published stock and native variant fixtures are exact generator outputs", async () => {
  for (const [file,parameters] of [
    ["assets/tokyo-office/narrow-stepped-midrise.prefab.json",{floors:8}],
    ["fixtures/narrow/tall.prefab.json",{floors:11,roofUnit:"paired-vents"}],
    ["fixtures/narrow/upper.prefab.json",{floors:6,shell:"upper-storeys"}],
  ] as const) {
    const url = new URL("../../crates/engine/src/studiospec/"+file, import.meta.url);
    assert.deepEqual(JSON.parse(await readFile(url,"utf8")),await build(parameters));
  }
});

test("repeating a compiled course shares draw geometry and preserves its nested model frame", () => {
  const scene = new Scene(), binding = new BoxScene(scene), source = new Group();
  const geometry = new BoxGeometry(), material = new MeshBasicMaterial();
  const node = new Mesh(geometry, material);
  node.position.set(1, 2, 3);
  source.add(node);
  const world = new World(new Map(binding.providers).set("render.model", modelProvider(binding,
    new Map([[JSON.stringify(["course.glb", {}]), source]]))));
  try {
    world.spawn("tower", {format: "studiospec-prefab", version: 1, root: {id: "course", components: [{
      id: "model", type: "render.model", config: {src: "course.glb", repeat: {count: 8, step: [0, 0, 3.2]}},
    }]}});
    binding.sync();
    const draws: InstancedMesh[] = [];
    scene.traverse(n => { if (n instanceof InstancedMesh) draws.push(n); });
    assert.equal(draws.length, 1);
    assert.equal(draws[0].count, 8);
    assert.equal(draws[0].geometry, geometry);
    const instance = new Matrix4();
    draws[0].getMatrixAt(7, instance);
    const center = new Vector3().setFromMatrixPosition(draws[0].matrixWorld.clone().multiply(instance));
    assert(center.distanceTo(new Vector3(1, 24.4, 3)) < 1e-5);
  } finally { world.dispose(); binding.dispose(); material.dispose(); geometry.dispose(); }
});

test("changing Narrow Stepped floor count reuses stock prototypes, realigning the complete roof", async () => {
  const stock = await build({ floors: 8 }), tall = await build({ floors: 11 });
  assert.equal(modelSources(stock).size, 16);
  assert.deepEqual([...modelSources(stock).keys()], [...modelSources(tall).keys()]);
  for (const [tower, floors, roof] of [[stock, 8, 31.01], [tall, 11, 40.61]] as const) {
    assert.equal(tower.root.children!.find(n => n.id === "roof-deck")!.transform!.position![2], roof);
    for (const [part, count] of [["upper-course", floors], ["upper-spandrel-course", floors - 1]] as const) {
      const n = tower.root.children!.find(n => n.id === part)!;
      assert.deepEqual(n.components![0].config?.repeat, { count, step: [0, 0, 3.2] });
      assert.deepEqual(n.transform?.position, [0, 0, 3.75]);
    }
  }
  assert.deepEqual(await build({ height: 28.1 }), await build({ floors: 6 }));
  await assert.rejects(build({ height: 28.16 }));
});

test("the fitted podium, service recesses, handrail and optional roof unit retain their physical profiles", async () => {
  for (const unit of ["equipment", "paired-vents"]) {
    const geometry = new BoxScene(new Scene());
    const world = new World(new Map(geometry.providers).set("render.model", () => ({})));
    try {
      world.spawn("tower", await build({ roofUnit: unit }));
      geometry.sync();
      for (const [y,z] of [[-6,0.19], [-5.73,0.341], [-5.38,0.49], [-4.80,0.49]]) {
        assert.equal(geometry.containsPoint([2.53, y, z + 0.01]), false);
        assert.equal(geometry.containsPoint([2.53, y, z - 0.01]), true);
      }
      for (const [x,y,z,hit] of [[2.53,-5.06,1.6,true], [2.53,-4.9,1.6,false], [4.25,-5.68,1.243,true],
        [-6.52,3.7,1.4,false], [-6.38,3.7,1.4,true], [-4.1,5.17,1.4,false], [-4.1,5.06,1.4,true],
        [3,2,31.5,unit === "equipment"], [1.94,0.65,31.5,true]] as const) {
        assert.equal(geometry.containsPoint([x,y,z]), hit, String([x,y,z]));
      }
    } finally { world.dispose(); geometry.dispose(); }
  }
});
