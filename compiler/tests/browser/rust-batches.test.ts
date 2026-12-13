import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { batchAttribute, batchAttributeRecord, decodePacket, PLACEMENT_FLOATS, type Manifest } from "../../browser/model/packet.ts";
import { SceneUpdates } from "../../browser/model/updates.ts";
import { Box3, BoxGeometry, BufferGeometry, Frustum, Group, InstancedMesh, Matrix4, MeshBasicMaterial, PerspectiveCamera, Vector3, Vector4, type WebGLRenderer } from "three";
import { batchGeometry, batchInstances, instancedBatch } from "../../browser/renderer/batch.ts";
import { bindMeshAttributes, carryMeshAttributes, matchesMeshAttributes } from "../../browser/renderer/mesh-attributes.ts";
import { batchAttributeDeclarations } from "../../adapters/three/src/geometryAttribute.ts";
import { BATCH_INPUTS } from "../../generated/contracts/index.ts";
import { FoliageVisibility } from "../../browser/renderer/foliage-visibility.ts";
import { FoliageView } from "../../browser/renderer/foliage.ts";
import { publishPacketMeshes } from "../../browser/renderer/packet-meshes.ts";
import { retainedPlants } from "../../browser/renderer/plant-reuse.ts";
import { blurCanopyCards, sprigAtlasRgba, sprigAtlasSize, sprigGrid } from "../../browser/renderer/canopy-paint.ts";

test("paint spreads through dense shaded sprigs and preserves isolated, exposed and highlight cards", () => {
  const weights = (count: number) => {
    const origins: number[] = [], shades: number[] = [], tones: number[] = [];
    for (let i = 0; i < count; i++) {
      origins.push(3 + 0.01 * (i % 3), 2, 4, 0.2);
      shades.push(0, 0, 1, i === count - 1 ? 0.15 : 0.95);
      tones.push(0.8, 0.45, i === count - 2 ? 0.24 : 0);
    }
    return blurCanopyCards(origins, shades, tones, 0.2);
  };
  assert.ok(weights(9).every(w => w === 0), "one isolated whorl stays sharp");
  const crowded = weights(52);
  assert.ok(crowded.slice(0, -2).every(w => w > 0.85));
  assert.deepEqual(crowded.slice(-2), [0, 0], "highlight and exposed sprigs keep the fine brush");

  const atlas = sprigAtlasRgba(), cell = sprigAtlasSize / sprigGrid;
  for (let y = 0; y < sprigAtlasSize; y++) for (let x = 0; x < sprigAtlasSize; x++) {
    if ([0, cell - 1].includes(x % cell) || [0, cell - 1].includes(y % cell)) {
      assert.equal(atlas[4 * (y * sprigAtlasSize + x) + 3], 0, "soft tails cannot cross into the next brush");
    }
  }
  for (let sprig = 0; sprig < sprigGrid; sprig++) {
    const profile = (brush: number) => {
      let edgeEnergy = 0, feather = 0;
      for (let y = 1; y < cell; y++) for (let x = 1; x < cell; x++) {
        const i = 4 * ((sprig * cell + y) * sprigAtlasSize + brush * cell + x) + 3, a = atlas[i];
        edgeEnergy += (a - atlas[i - 4]) ** 2 + (a - atlas[i - 4 * sprigAtlasSize]) ** 2;
        if (a > 12 && a < 243) feather++;
      }
      return { edgeEnergy, feather };
    };
    const fine = profile(0), broad = profile(sprigGrid - 1);
    assert.ok(broad.edgeEnergy < fine.edgeEnergy * 0.25, "dense shade merges individual leaflet edges");
    assert.ok(broad.feather > fine.feather * 3, "broad paint retains a substantial feathered transition");
  }
});

test("editable foliage resolves project, authored and capped representations in the tile's world bounds", () => {
  const box = new Box3(new Vector3(-1,-1,-1),new Vector3(1,1,1));
  const tiles = new FoliageVisibility(new Map([[0, box]]), [[0,0],[3,24],[8,100]], 200);
  const camera = new PerspectiveCamera(65, 1, .1, 200);
  const transform = new Matrix4().makeTranslation(0,0,-30);
  camera.updateMatrixWorld();
  const f = new Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  const policy = {mode:"distance" as const, distances:[0,8,16,24,32,40,48,56,64]};
  const detail = { camera, transform, viewport:1080, ceiling:0, policy, definition:{} };
  tiles.update(f, camera.position, 1, detail);
  assert.equal(tiles.chosen.get(0),3);
  camera.fov = 20; camera.updateProjectionMatrix();
  tiles.update(f, camera.position, 1, detail);
  assert.equal(tiles.chosen.get(0),3,"metres are independent of zoom");
  tiles.update(f, camera.position, 1, {...detail,ceiling:6});
  assert.equal(tiles.chosen.get(0),8,"a sparse chain obeys its explicit ceiling");
  tiles.update(f, camera.position, 1, {...detail,definition:{hint:{kind:"distance",values:[0,50,100]}}});
  assert.equal(tiles.chosen.get(0),0,"local thresholds win");
  tiles.update(f, camera.position, 1, {...detail,policy:{mode:"screen",screenCoverage:[.1,0]}});
  assert.equal(tiles.chosen.get(0),0,"zoomed tile fills enough of the viewport");
  camera.fov = 95; camera.updateProjectionMatrix();
  tiles.update(f, camera.position, 1, {...detail,policy:{mode:"screen",screenCoverage:[.1,0]}});
  assert.equal(tiles.chosen.get(0),3,"shrinking the projected tile selects its next available representation");
});

test("a canonical foliage shadow proxy keeps off-camera instances across representation changes", () => {
  const foliage = new FoliageView({ shadowMap: {} } as WebGLRenderer, null);
  const group = new Group(), camera = new PerspectiveCamera(65,1,.1,200);
  const make = (family: string, level: number) => {
    const mesh = new InstancedMesh(new BoxGeometry(),new MeshBasicMaterial(),1);
    mesh.setMatrixAt(0,new Matrix4().makeTranslation(0,0,-8));
    mesh.userData.foliage = { family, level, patch:"one", far:100, distance:level*10, keep:1 };
    mesh.userData.foliageLevel = { msFoliageLevel:{value:new Vector4()}, msFoliageFar:{value:0} };
    mesh.castShadow = family === "shadow";
    group.add(mesh);
    return mesh;
  };
  const fine = make("leaves",0), coarse = make("hull",1), shadow = make("shadow",0);
  foliage.prepare(shadow, {
    ...shadow.userData.foliage, profile:"lit", bend:{angle:0,randomness:0},
    wind:{azimuth:0,angle:0,scale:1,speed:0,bias:0,flutter:0},
    rejection:{boundary:0,fill:0,grazing:0,grazingKeep:1}, tip:{lift:0,highlight:[1,1,1],amount:0,start:1}
  });
  assert.ok(shadow.layers.test(camera.layers), "WebGL admits shadow casters through the view camera's layer mask");
  assert.equal(shadow.material.colorWrite || shadow.material.depthWrite,false);
  assert.equal(shadow.material.userData.materialSpec?.shadowOnly,true);
  const original = shadow.instanceMatrix.array.slice();
  const frame = (ceiling: number) => {
    camera.updateMatrixWorld();
    foliage.update(group,camera,undefined,true,1,() => {},{viewport:1080,ceiling});
    assert.deepEqual(shadow.instanceMatrix.array,original);
    assert.equal(shadow.count,1);
    assert.equal(shadow.visible,true);
  };
  try {
    frame(0); assert.equal(fine.count,1);
    frame(1); assert.equal(coarse.count,1);
    camera.rotation.y = Math.PI; frame(1);
    assert.equal(fine.count+coarse.count,0,"offscreen color copies leave their buffers");
    publishPacketMeshes(group, []);
    assert.equal(foliage.update(group, camera, undefined, false, 1, () => {}), false);
    assert.deepEqual(foliage.meshes(), [], "removed patches leave the live view");
    const newLeaves = make("leaves", 0);
    publishPacketMeshes(group, [newLeaves]);
    camera.rotation.y = 0;
    camera.updateMatrixWorld();
    foliage.update(group, camera, undefined, false, 1, () => {});
    assert.deepEqual(foliage.meshes().map(mesh => mesh.uuid), [newLeaves.uuid]);
  } finally { foliage.dispose(); }
});

test("foliage patch culling preserves tile levels across distance, view exits and reentry", () => {
  const tiles = new Map<number, Box3>();
  for (let x = 0; x < 256; x++) tiles.set(x, new Box3(new Vector3(x, 0, 0), new Vector3(x + 0.5, 0.5, 0.5)));
  const visibility = new FoliageVisibility(tiles, [[0, 0], [2, 8]], 24);
  const frustum = new Frustum().setFromProjectionMatrix(new Matrix4());
  let checks = 0;
  const intersects = Frustum.prototype.intersectsBox.bind(frustum);
  frustum.intersectsBox = box => { checks++; return intersects(box); };
  const eye = new Vector3();
  // Identity clip space sees the first two tiles, including the box touching its right plane.
  assert.equal(visibility.update(frustum, eye), true);
  assert.deepEqual([...visibility.chosen.values()], [0, 0, ...Array(254).fill(-1)]);
  assert.equal(visibility.update(frustum, eye), false);
  eye.x = -8;
  assert.equal(visibility.update(frustum, eye), true);
  assert.deepEqual([...visibility.chosen.values()].slice(0, 2), [2, 2]);
  assert.equal(visibility.update(frustum, eye, 1.4), true);
  assert.deepEqual([...visibility.chosen.values()].slice(0, 2), [0, 0], "quality can retain detail with the same view");
  assert.equal(visibility.update(frustum, eye, 1), true);
  assert.deepEqual([...visibility.chosen.values()].slice(0, 2), [2, 2]);
  eye.x = -23;
  assert.equal(visibility.update(frustum, eye), true);
  assert.deepEqual([...visibility.chosen.values()].slice(0, 2), [2, -1]);
  assert.equal(visibility.update(frustum, eye, false), true);
  assert.deepEqual([...visibility.chosen.values()].slice(0, 2), [0, -1], "canonical detail preserves the authored far cutoff");
  eye.x = -24;
  checks = 0;
  assert.equal(visibility.update(frustum, eye), true);
  assert.equal(visibility.update(frustum, eye), false);
  assert.equal(checks, 2, "one bounds check per frame for the whole distant patch");
  assert.ok([...visibility.chosen.values()].every(level => level === -1));
  eye.x = 0;
  frustum.setFromProjectionMatrix(new Matrix4().makeTranslation(4, 0, 0));
  checks = 0;
  assert.equal(visibility.update(frustum, eye), false);
  assert.equal(checks, 1, "one bounds check for the whole offscreen patch");
  frustum.setFromProjectionMatrix(new Matrix4());
  assert.equal(visibility.update(frustum, eye), true);
  assert.deepEqual([...visibility.chosen.values()], [0, 0, ...Array(254).fill(-1)]);
});

/**
 * Instanced batches in scene packets. The packets are assembled here, from the layout `Scene::packet` documents, so
 * the decoder is checked against the format rather than against the encoder; when the Rust exporter's fixtures exist
 * (`BATCH_FIXTURE_OUTPUT=generated/batches cargo test -p superspec-export --test batches`) they are decoded too.
 */

const source = { line: 1, column: 1, offset: 0 };
const half = Math.SQRT1_2;

/** A packet of one ordinary triangle, two batches and one asset, laid out by hand. */
function packet(change: (manifest: Manifest, numbers: { floats: number[]; indices: number[]; instances: number[]; meshInputs: number[] }) => void = () => {}, magic = "LSP1"): ArrayBuffer {
  const batch = (id: string, start: { vertex: number; index: number; instance: number }, count: number, extra: object) => ({
    id, objectId: id, source, material: null, visible: true, collision: "none" as const,
    vertexStart: start.vertex, vertexCount: 3, indexStart: start.index, indexCount: 3, instanceStart: start.instance, instanceCount: count,
    localBounds: [[0, 0, 0], [1, 1, 0]] as [number[], number[]], bounds: [[0, 0, 0], [9, 9, 9]] as [number[], number[]], ...extra,
  });
  const manifest: Manifest = {
    schemaVersion: 1, revision: 1, success: true, id: "scene", name: "Scene", units: "meters", axes: "right-handed-z-up",
    geometryValidation: "not-run", navigationValidation: "not-run", diagnostics: [], materials: [],
    assets: [{ id: "image", mime: "image/png", byteStart: 0, byteLength: 5 }], assetByteCount: 5,
    meshes: [{ id: "mesh", objectId: "mesh", source, material: null, visible: true, vertexStart: 0, vertexCount: 3, indexStart: 0, indexCount: 3, bounds: [[0, 0, 0], [1, 1, 0]] }],
    colliders: [], vertexCount: 3, indexCount: 3,
    batches: [batch("a", { vertex: 0, index: 0, instance: 0 }, 2, { tintStart: 0 }), batch("b", { vertex: 3, index: 3, instance: 2 }, 1, { valueStart: 0, tintStart: 2, template: "model/bolt" })],
    batchCounts: { vertices: 6, indices: 6, instances: 3, values: 1, tints: 3 },
  };
  // Positions, normals, UVs and colors of the two batch meshes, then their indices, then placements, values and tints.
  const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0], up = [0, 0, 1, 0, 0, 1, 0, 0, 1], uv = [0, 0, 1, 0, 0, 1], white = Array(9).fill(1);
  const numbers = {
    meshInputs: [] as number[],
    floats: [...triangle, ...triangle.map(value => value * 2), ...up, ...up, ...uv, ...uv, ...white, ...white],
    indices: [0, 1, 2, 0, 2, 1],
    instances: [
      1, 2, 3, 0, 0, 0, 1, 1, 1, 1,
      4, 5, 6, 0, 0, half, half, 2, 2, 2,
      7, 8, 9, half, 0, 0, half, 1, 1, 3,
      0.25, 0.5, 0.75, 1,
      1, 1, 1, 0.5, 0.5, 0.5, 2, 0, 0,
    ],
  };
  change(manifest, numbers);
  let json = new TextEncoder().encode(JSON.stringify(manifest));
  const padded = new Uint8Array(Math.ceil(json.length / 4) * 4).fill(32);
  padded.set(json); json = padded;
  const mesh = [...triangle, ...up, ...uv, ...white];
  const length = 8 + json.length + mesh.length * 4 + 12 + (numbers.meshInputs.length + numbers.floats.length + numbers.indices.length + numbers.instances.length) * 4 + 5;
  const bytes = new Uint8Array(length), view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode(magic)); view.setUint32(4, json.length, true); bytes.set(json, 8);
  let at = 8 + json.length;
  const floats = (values: number[]) => { for (const value of values) { view.setFloat32(at, value, true); at += 4; } };
  const integers = (values: number[]) => { for (const value of values) { view.setUint32(at, value, true); at += 4; } };
  floats(mesh); integers([0, 1, 2]);
  floats(numbers.meshInputs);
  floats(numbers.floats); integers(numbers.indices); floats(numbers.instances);
  bytes.set([9, 8, 7, 6, 5], at);
  return bytes.buffer;
}

test("a packet's batches lie between its indices and its assets and decode into their own buffers", () => {
  const scene = decodePacket(packet());
  const batches = scene.batches!;
  assert.equal(scene.manifest.batches!.length, 2);
  assert.deepEqual([...batches.positions.slice(9, 15)], [0, 0, 0, 2, 0, 0]);
  assert.deepEqual([...batches.indices], [0, 1, 2, 0, 2, 1]);
  assert.equal(batches.placements.length, 3 * PLACEMENT_FLOATS);
  assert.deepEqual([...batches.placements.slice(10, 13)], [4, 5, 6]);
  assert.deepEqual([...batches.values], [0.25, 0.5, 0.75, 1]);
  assert.deepEqual([...batches.tints.slice(6)], [2, 0, 0]);
  assert.equal(scene.manifest.batches![1].template, "model/bolt");
  // The scene's own mesh and the asset after the batch section are untouched.
  assert.deepEqual([...scene.positions], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual([...scene.assets], [9, 8, 7, 6, 5]);
  assert.equal(scene.manifest.colliders.length, 0, "a batch is never listed among the colliders");
});

test("ordinary named vertex inputs bind scalar and vector rows without changing batches or assets", () => {
  const scalar = [-0, 0.5, 1], vector = [...Array(12).keys()].map(i => i / 8);
  const scene = decodePacket(packet((manifest, data) => {
    manifest.meshAttributes = { mesh: { _WIND: { components: 4 }, _CABLE_STATION: { components: 1 } } };
    data.meshInputs.push(...scalar, ...vector);
  }));
  const inputs = scene.meshAttributes!.get("mesh")!;
  assert.deepEqual(inputs.map(input => input.name), ["_CABLE_STATION", "_WIND"]);
  const geometry = new BufferGeometry();
  bindMeshAttributes(geometry, inputs);
  assert.deepEqual([...geometry.getAttribute("_cable_station").array], scalar);
  assert.deepEqual([...geometry.getAttribute("_wind").array], vector);
  assert.equal(geometry.getAttribute("_wind").itemSize, 4);
  assert(matchesMeshAttributes(geometry, inputs));
  assert(!matchesMeshAttributes(geometry, [{ ...inputs[0], values: Float32Array.of(0, 0.5, 1) }, inputs[1]]));
  assert(!matchesMeshAttributes(geometry, [inputs[0]]));
  assert.deepEqual([...scene.batches!.indices], [0, 1, 2, 0, 2, 1]);
  assert.deepEqual([...scene.assets], [9, 8, 7, 6, 5]);
  const atlas = new BufferGeometry();
  carryMeshAttributes(geometry, atlas, ["_cable_station", "_wind"], Uint32Array.of(2, 0, 1, 0));
  assert.deepEqual([...atlas.getAttribute("_cable_station").array], [1, -0, 0.5, -0]);
  assert.deepEqual([...atlas.getAttribute("_wind").array], [2, 0, 1, 0].flatMap(i => vector.slice(i * 4, (i + 1) * 4)));
  atlas.dispose();
  geometry.dispose();
  assert.throws(() => decodePacket(packet((manifest, data) => {
    manifest.meshAttributes = { mesh: { _OTHER: { components: 1 } } };
    data.meshInputs.push(1, Infinity, 2);
  })), /named mesh input values/i);
  assert.throws(() => decodePacket(packet(manifest => {
    manifest.meshAttributes = { mesh: { _Foo: { components: 1 }, _FOO: { components: 1 } } };
  })), /ambiguous/i);
});

test("foliage binds a named value independently in each domain and uses the receiver's fallback when absent", () => {
  const scene = decodePacket(packet((manifest, data) => {
    manifest.batchCounts!.attributes = 5;
    manifest.batches![0].attributes = [
      { domain: "instance", name: "random", components: 1, start: 0 },
      { domain: "vertex", name: "random", components: 1, start: 2 },
    ];
    data.instances.push(0.25, 0.75, 0.125, 0.25, 0.5);
  }));
  const [batch] = scene.manifest.batches!;
  assert.equal(batchAttributeRecord(batch, BATCH_INPUTS.instance.random)?.start, 0);
  assert.equal(batchAttributeRecord(batch, BATCH_INPUTS.vertex.random)?.start, 2);
  assert.equal(batchAttributeRecord(batch, { ...BATCH_INPUTS.vertex.random, components: 3 }), undefined);
  const geometry = batchGeometry(scene, batch);
  instancedBatch(geometry, new MeshBasicMaterial(), batchInstances(scene, batch));
  const lines: string[] = [];
  const named = batchAttributeDeclarations(new Set(Object.keys(geometry.attributes)), new Set(), lines);
  const instance = named(BATCH_INPUTS.instance.random, "0.0");
  const vertex = named(BATCH_INPUTS.vertex.random, "0.0");
  named(BATCH_INPUTS.vertex.heightRatio, "clamp(uv.y, 0.0, 1.0)");
  assert.deepEqual([...geometry.getAttribute(instance).array], [0.25, 0.75]);
  assert.deepEqual([...geometry.getAttribute(vertex).array], [0.125, 0.25, 0.5]);
  assert.deepEqual(lines, [
    "attribute float msInstance_random;",
    "attribute float msVertex_random;",
    "#define msVertex_heightRatio (clamp(uv.y, 0.0, 1.0))",
  ]);
});

test("tree reuse keeps an entire unchanged patch and rejects a changed LOD, canopy parameter or instance transform", () => {
  const pair = () => {
    const scene = decodePacket(packet());
    for (const [index, batch] of scene.manifest.batches!.entries()) {
      batch.foliage = { patch: "tree", family: index ? "shadow" : "bark",
        ...(index ? { mass: { sites: [[1, 2, 3, 0.4]] } } : {}) } as typeof batch.foliage;
    }
    return scene;
  };
  const old = pair(), sourceEdit = pair();
  sourceEdit.manifest.batches![0].source.offset = 82;
  assert.deepEqual([...retainedPlants(old, sourceEdit, () => true)], ["a", "b"]);
  for (const edit of [(s: ReturnType<typeof pair>) => { s.batches!.normals[0] = 0.4; },
    (s: ReturnType<typeof pair>) => { s.batches!.placements[20] += 1; },
    (s: ReturnType<typeof pair>) => { s.manifest.batches![1].foliage!.mass!.sites[0][3] *= 2; }]) {
    const changed = pair(); edit(changed);
    assert.equal(retainedPlants(old, changed, () => true).size, 0);
  }
  assert.equal(retainedPlants(old, sourceEdit, batch => batch.id !== "b").size, 0);
});

test("template placement provenance has one source ID per instance in each declared group", () => {
  const scene = decodePacket(packet(m => { m.batchPlacementOwners = { b: ["city/b"] }; }));
  assert.deepEqual(scene.manifest.batchPlacementOwners, { b: ["city/b"] });
  assert.throws(() => decodePacket(packet(m => { m.batchPlacementOwners = { b: [] }; })), /placement owners/);
  assert.throws(() => decodePacket(packet(m => { m.batchPlacementOwners = { a: ["unknown"] }; })), /Unknown template/);
});

test("packets without batches decode as before and state none", () => {
  const scene = decodePacket(packet((manifest, numbers) => {
    delete manifest.batches; delete manifest.batchCounts;
    numbers.floats = []; numbers.indices = []; numbers.instances = [];
  }));
  assert.equal(scene.batches, undefined);
  assert.deepEqual([...scene.assets], [9, 8, 7, 6, 5]);
});

test("malformed batches are refused before anything is uploaded", () => {
  const refused = (change: Parameters<typeof packet>[0], expected: RegExp) => assert.throws(() => decodePacket(packet(change)), expected);
  refused(manifest => { manifest.batches!.reverse(); }, /batch range or identity/i);
  refused(manifest => { manifest.batches![1].id = "mesh"; }, /batch range or identity/i);
  refused(manifest => { manifest.batches![1].instanceCount = 2; }, /batch range or identity/i);
  refused(manifest => { manifest.batches![0].material = "missing"; }, /batch range or identity/i);
  refused(manifest => { (manifest.batches![0] as { collision: string }).collision = "sometimes"; }, /batch range or identity/i);
  refused(manifest => { manifest.batches![1].valueStart = 1; }, /batch range or identity/i);
  refused(manifest => { delete manifest.batchCounts; }, /scene batches/i);
  refused(manifest => { manifest.batchCounts!.instances = 4; }, /lengths/i);
  refused(manifest => { manifest.batches!.pop(); }, /cover/i);
  refused((_, numbers) => { numbers.indices[5] = 3; }, /index exceeds/i);
  refused((_, numbers) => { numbers.instances[6] = 2; }, /placement/i);
  refused((_, numbers) => { numbers.instances[17] = 0; }, /placement/i);
  refused((_, numbers) => { numbers.instances[28] = -1; }, /placement/i);
  refused((_, numbers) => { numbers.instances[0] = Infinity; }, /numeric/i);
  refused((_, numbers) => { numbers.instances[34] = -0.5; }, /numeric/i);
  assert.throws(() => decodePacket(packet().slice(0, -4)), /length/);
});

test("a batch's foliage look is decoded when it is one the viewer can draw, and refused otherwise", () => {
  // The look as `superspec_types::batch::Foliage` serializes it with every default stated.
  const look = {
    family: "grass", patch: "lawn", level: 1, distance: 7, keep: 0.5, far: 22, material: "painted-grass", profile: "painted",
    bend: { angle: 0, randomness: 0.4 }, wind: { azimuth: 30, angle: 14, scale: 2.5, speed: 1.2, bias: 0.6, flutter: 2 },
    rejection: { boundary: 0.22, fill: 0, grazing: 15, grazingKeep: 0.5 }, tip: { lift: 1.08, highlight: [0.62, 0.72, 0.28], amount: 0.35, start: 0.55 },
  };
  const scene = decodePacket(packet(manifest => { manifest.batches![0].foliage = structuredClone(look) as never; }));
  assert.deepEqual(scene.manifest.batches![0].foliage, look);
  assert.equal(scene.manifest.batches![1].foliage, undefined);
  const refused = (change: (foliage: Record<string, unknown>) => void) => assert.throws(() => decodePacket(packet(manifest => {
    const foliage = structuredClone(look) as Record<string, unknown>;
    change(foliage);
    manifest.batches![0].foliage = foliage as never;
  })), /foliage look/i);
  refused(foliage => { foliage.family = "custom"; });
  refused(foliage => { foliage.far = 5; });
  refused(foliage => { foliage.profile = "toon"; });
  refused(foliage => { (foliage.wind as Record<string, number>).scale = 0; });
  refused(foliage => { (foliage.tip as Record<string, unknown>).highlight = [1, 1]; });
});

const fixtures = resolve("generated/batches");
function encodeUpdate(header: object, payload: ArrayBufferView[]) {
  const json = new TextEncoder().encode(JSON.stringify(header)), size = Math.ceil(json.length / 4) * 4;
  const bytes = new Uint8Array(8 + size + payload.reduce((n, a) => n + a.byteLength, 0));
  bytes.set(new TextEncoder().encode("LSU1")); new DataView(bytes.buffer).setUint32(4, size, true);
  bytes.fill(32, 8, 8 + size); bytes.set(json, 8);
  let cursor = 8 + size;
  for (const value of payload) { bytes.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), cursor); cursor += value.byteLength; }
  return bytes.buffer;
}

test("batch deltas patch exact spans while retaining old channels and recovering from malformed spans", () => {
  const scene = decodePacket(packet()), b = scene.batches!;
  const decoder = new SceneUpdates();
  const first = decoder.decode(encodeUpdate({ manifest: scene.manifest, meshes: [null], assets: [null], baseRevision: null },
    [scene.positions, scene.normals, scene.uvs, scene.colors, scene.indices, scene.assets,
      b.positions, b.normals, b.uvs, b.colors, b.indices, b.placements, b.values, b.tints, b.attributes]));
  const spans = Array.from({ length: 9 }, () => [0, 0]);
  const header = { manifest: { ...scene.manifest, revision: 2 }, meshes: [0], assets: [0], baseRevision: 1, batchSpans: spans };
  spans[5] = [b.placements.length, 1];
  assert.throws(() => decoder.decode(encodeUpdate(header, [new Float32Array([8])])), /batch spans/);
  spans[5] = [10, 1];
  assert.throws(() => decoder.decode(encodeUpdate(header, [])), /payload/);
  const next = decoder.decode(encodeUpdate(header, [new Float32Array([8])]));
  assert.equal(next.batches!.placements[10], 8);
  assert.equal(first.batches!.placements[10], 4);
  for (const channel of ["positions", "normals", "colors", "uvs", "indices", "assets"] as const)
    assert.equal(next[channel], first[channel]);
  assert.equal(next.batches!.positions, first.batches!.positions);
  assert.deepEqual(next.batches!.placements.slice(11), first.batches!.placements.slice(11));
});

test("retained ordinary geometry keeps its named rows until the input bytes change", () => {
  const scene = decodePacket(packet((manifest, data) => {
    manifest.meshAttributes = { mesh: { _Panel: { components: 1 } } };
    data.meshInputs.push(0.25, -0, 1);
  }));
  const geometry = [scene.positions, scene.normals, scene.uvs, scene.colors, scene.indices];
  const b = scene.batches!;
  const batch = [b.positions, b.normals, b.uvs, b.colors, b.indices, b.placements, b.values, b.tints, b.attributes];
  const decoder = new SceneUpdates();
  const original = decoder.decode(encodeUpdate({ manifest: scene.manifest, meshes: [null], assets: [null], baseRevision: null },
    [...geometry, Float32Array.of(0.25, -0, 1), scene.assets, ...batch]));
  const batchSpans = Array.from({ length: 9 }, () => [0, 0]);
  const retained = decoder.decode(encodeUpdate({ manifest: { ...scene.manifest, revision: 2 }, meshes: [0], assets: [0], baseRevision: 1, batchSpans }, []));
  const values = original.meshAttributes!.get("mesh")![0].values;
  assert.equal(retained.meshAttributes!.get("mesh")![0].values, values);
  const edit = { manifest: { ...scene.manifest, revision: 3 }, meshes: [null], assets: [0], baseRevision: 2, batchSpans };
  assert.throws(() => decoder.decode(encodeUpdate(edit, [...geometry, Float32Array.of(0.25, NaN, 1)])), /named mesh input/);
  assert.equal(decoder.revision, 2);
  const changed = decoder.decode(encodeUpdate(edit, [...geometry, Float32Array.of(0.25, 0, 1)]));
  assert.deepEqual([...values], [0.25, -0, 1]);
  assert.deepEqual([...changed.meshAttributes!.get("mesh")![0].values], [0.25, 0, 1]);
});

test("the Rust exporter's packet and update decode to the batch it describes", { skip: !existsSync(resolve(fixtures, "batches.lsp1")) && "no fixtures: run the export crate's batch tests with BATCH_FIXTURE_OUTPUT=generated/batches" }, () => {
  const owned = (name: string) => Uint8Array.from(readFileSync(resolve(fixtures, name))).buffer;
  for (const scene of [decodePacket(owned("batches.lsp1")), new SceneUpdates().decode(owned("batches.lsu1"))]) {
    const [batch] = scene.manifest.batches!;
    assert.equal(batch.id, "bolts");
    assert.equal(batch.collision, "none");
    assert.equal(batch.instanceCount, 3);
    assert.equal(batch.material, "steel");
    assert.deepEqual([...scene.batches!.placements.slice(0, 10)], [1, 2, 3, 0, 0, 0, 1, 1, 1, 1]);
    assert.deepEqual([...scene.batches!.tints.slice(3, 6)], [0.5, 0.25, 0.125]);
    assert.deepEqual([...scene.batches!.values.slice(0, 4)], [0.25, 0, 0, 1]);
    // Bounds of every instance: the triangle's box under each placement, worked out by hand for the first axis.
    assert.ok(Math.abs(batch.bounds[0][0] - -6) < 1e-5 && Math.abs(batch.bounds[1][0] - 2) < 1e-5, JSON.stringify(batch.bounds));
    assert.equal(scene.manifest.meshes.length, 1, "the batch's mesh is not among the scene's meshes");
    // Named attributes, in delivery order, with their values.
    assert.deepEqual(batch.attributes!.map(attribute => [attribute.name, attribute.domain, attribute.components]),
      [["variation", "instance", 1], ["shadeNormal", "instance", 3], ["heightRatio", "vertex", 1]]);
    assert.deepEqual([...batchAttribute(scene.batches!, batch, batch.attributes![1])], [0, 0, 1, 0, 1, 0, 1, 0, 0]);
    assert.deepEqual([...batchAttribute(scene.batches!, batch, batch.attributes![2])], [0, 0.5, 1]);
  }
});
