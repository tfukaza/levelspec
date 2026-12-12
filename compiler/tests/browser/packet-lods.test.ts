import { PacketStaticBatches } from "../../browser/renderer/packet-static-batches.ts";
import type { SceneMaterial } from "../../browser/model/packet.ts";
import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { PacketLods } from "../../browser/renderer/packet-lods.ts";
import { validateGeometryLods, type GeometryLodGroup } from "../../browser/model/geometry-lods.ts";
import { selectAuthoredLod } from "#render-engine";

const definition: GeometryLodGroup = { id: "pipe", levels: [
  { distance: 0, meshes: ["full"] }, { distance: 20, meshes: ["coarse"] }, { distance: 50, meshes: ["far"] },
] };
function debugLevels(lods: PacketLods) {
  const levels = new Map<string, number | "overview">();
  lods.visitDebugLevels((mesh, level) => levels.set(mesh.name, level));
  return Object.fromEntries(levels);
}
function fixture(cacheStaticBounds = false) {
  const scene = new THREE.Scene(), root = new THREE.Group(); scene.add(root);
  const material = new THREE.MeshStandardMaterial();
  const meshes = [24, 8, 3].map((segments, i) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(.5, .5, 2, segments), material);
    mesh.name = ["full", "coarse", "far"][i]; mesh.castShadow = true;
    mesh.userData.source = { id: mesh.name, visible: true }; root.add(mesh); return mesh;
  });
  const camera = new THREE.PerspectiveCamera(70, 1, .1, 1000);
  const lods = new PacketLods(scene, root, [definition], {}, [], {}, cacheStaticBounds);
  const frame = (distance: number, height = 1080, editing = false) => {
    camera.position.set(0, 0, distance); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    lods.frame(camera, height, editing);
    return meshes.map(mesh => mesh.visible);
  };
  return { scene, root, meshes, camera, lods, frame };
}

test("packet world views select one authored level with hysteresis and viewport scaling", () => {
  const f = fixture();
  assert.deepEqual(f.frame(5), [true, false, false]);
  assert.deepEqual(f.frame(26), [false, true, false]);
  assert.deepEqual(f.frame(20), [false, true, false]);
  assert.deepEqual(f.frame(15), [true, false, false]);
  assert.deepEqual(f.frame(65), [false, false, true]);
  assert.deepEqual(f.frame(26, 2160), [true, false, false]);
  assert.deepEqual(f.frame(100, 1080, true), [true, false, false], "item editing pins canonical geometry");
  assert.ok(f.meshes.every(mesh => mesh.userData.source.visible), "source render visibility is not rewritten");
  f.lods.dispose();
});

test("stable packet camera levels leave draw visibility untouched between transitions", () => {
  const f = fixture();
  try {
    f.frame(26);
    const revision = f.lods.cameraVisibilityRevision;
    let writes = 0;
    for (const mesh of f.meshes) {
      let visible = mesh.visible;
      Object.defineProperty(mesh, "visible", {
        configurable: true, get: () => visible, set: (value: boolean) => { visible = value; writes++; },
      });
    }
    assert.deepEqual(f.frame(25), [false, true, false]);
    assert.equal(writes, 0);
    assert.equal(f.lods.cameraVisibilityRevision, revision);
    f.lods.restore();
    assert.notEqual(f.lods.cameraVisibilityRevision, revision);
    assert.deepEqual(f.meshes.map(mesh => mesh.visible), [true, false, false]);
    assert.deepEqual(f.frame(65), [false, false, true]);
  } finally { f.lods.dispose(); }
});

test("packet LOD distance follows edits to world-space geometry, its placement and its parent", () => {
  const f = fixture();
  const near = f.meshes[0];
  try {
    assert.deepEqual(f.frame(5), [true, false, false]);
    near.position.x = 80;
    assert.deepEqual(f.frame(5), [false, false, true]);
    near.position.x = 0;
    assert.deepEqual(f.frame(5), [true, false, false]);
    f.root.position.y = 80;
    assert.deepEqual(f.frame(5), [false, false, true]);
    f.root.position.y = 0;
    near.geometry.translate(0, 0, -80);
    assert.deepEqual(f.frame(5), [false, false, true]);
    near.geometry.translate(0, 0, 80);
    assert.deepEqual(f.frame(5), [true, false, false]);
    near.matrixAutoUpdate = false;
    near.matrix.makeTranslation(80, 0, 0);
    near.matrixWorldNeedsUpdate = true;
    assert.deepEqual(f.frame(5), [false, false, true]);
    near.matrix.identity();
    near.matrixWorldNeedsUpdate = true;
    assert.deepEqual(f.frame(5), [true, false, false]);
    near.matrixAutoUpdate = true;
    const parent = new THREE.Group();
    f.scene.add(parent);
    parent.add(near);
    parent.position.y = 80;
    assert.deepEqual(f.frame(5), [false, false, true]);
    parent.position.y = 0;
    assert.deepEqual(f.frame(5), [true, false, false]);
  } finally { f.lods.dispose(); }
});

test("a published packet reuses its stable LOD bounds and follows active edits and rollback", () => {
  const f = fixture(true);
  const near = f.meshes[0];
  near.geometry.computeBoundingBox();
  const bounds = near.geometry.boundingBox;
  let reads = 0;
  Object.defineProperty(near.geometry, "boundingBox", { configurable: true, get() { ++reads; return bounds; } });
  try {
    assert.deepEqual(f.frame(5), [true, false, false]);
    assert.ok(reads > 0);
    reads = 0;
    assert.deepEqual(f.frame(65), [false, false, true]);
    assert.equal(reads, 0, "a moving camera keeps evaluating LOD against the cached extent");
    f.lods.setEditingSources(new Set(["full"]));
    near.position.x = 80;
    assert.deepEqual(f.frame(5), [false, false, true]);
    near.position.x = 0;
    assert.deepEqual(f.frame(5), [true, false, false]);
    near.position.x = 80;
    f.lods.setEditingSources(new Set());
    assert.deepEqual(f.frame(5), [false, false, true], "the committed extent is recomputed after a gesture");
    f.root.position.x = -80;
    assert.deepEqual(f.frame(5), [true, false, false], "moving the host uses live world bounds");
    f.root.position.x = 0;
    f.frame(5, 1080, true);
    near.position.x = 0;
    assert.deepEqual(f.frame(5), [true, false, false], "editing mode invalidates previously retained bounds");
  } finally { f.lods.dispose(); }
});

test("a preview mesh ceiling limits close views, keeps the far level and restores canonical shadows", () => {
  const { scene, camera, lods, meshes } = fixture();
  const shown = () => meshes.filter(mesh => mesh.visible).map(mesh => mesh.name);
  try {
    camera.position.z = 4;
    lods.frame(camera, 1080, false, 1080, false, 1);
    assert.deepEqual(shown(), ["coarse"]);
    assert.deepEqual(debugLevels(lods), { coarse: 1 });
    ((scene.children[0] as THREE.Mesh).onBeforeShadow as Function)();
    assert.deepEqual(shown(), ["full"]);
    assert.deepEqual(debugLevels(lods), { full: 0 });
    ((scene.children.at(-1) as THREE.Mesh).onBeforeShadow as Function)();
    assert.deepEqual(shown(), ["coarse"]);
    camera.position.z = 65;
    lods.frame(camera, 1080, false, 1080, false, 1);
    assert.deepEqual(shown(), ["far"]);
  } finally { lods.dispose(); }
});

test("reduced foliage uses its patterned crown at each distance and retains canonical shadows", () => {
  const scene = new THREE.Scene(), root = new THREE.Group();
  scene.add(root);
  const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
  const names = ["bark-near", "brush-near", "pattern-near", "bark-far", "brush-far", "pattern-far"];
  for (const name of names) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    root.add(mesh);
  }
  const groups = [{ id: "crown", levels: [
    { distance: 0, batches: ["bark-near", "brush-near"], reducedBatches: ["bark-near", "pattern-near"] },
    { distance: 10, batches: ["bark-far", "brush-far"], reducedBatches: ["bark-far", "pattern-far"] },
  ] }];
  const source = { geometryLods: groups, meshes: [], batches: names.map(id => ({ id, visible: true })) };
  assert.doesNotThrow(() => validateGeometryLods(source));
  const missing = structuredClone(source);
  missing.geometryLods[0].levels[1].reducedBatches[0] = "bark-near";
  assert.throws(() => validateGeometryLods(missing), /overlapping reduced geometry/);
  const lods = new PacketLods(scene, root, groups);
  const shown = () => root.children.filter(mesh => mesh.visible).map(mesh => mesh.name);
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 100);
  try {
    camera.position.z = 4;
    lods.frame(camera, 1080, false, 1080, true);
    assert.deepEqual(shown(), ["bark-near", "pattern-near"]);
    camera.position.z = 18;
    lods.frame(camera, 1080, false, 1080, true);
    assert.deepEqual(shown(), ["bark-far", "pattern-far"]);
    assert.deepEqual(debugLevels(lods), { "bark-far": 1, "pattern-far": 1 });
    const before = scene.children[0] as THREE.Mesh;
    const after = scene.children.at(-1) as THREE.Mesh;
    (before.onBeforeShadow as Function)();
    assert.deepEqual(shown(), ["bark-near", "brush-near"]);
    (after.onBeforeShadow as Function)();
    assert.deepEqual(shown(), ["bark-far", "pattern-far"]);
    lods.frame(camera, 1080);
    assert.deepEqual(shown(), ["bark-far", "brush-far"]);
  } finally {
    lods.dispose();
    geometry.dispose();
    material.dispose();
  }
});

test("packet components preserve independent LOD and canonical picking across an entire facade", () => {
  const scene = new THREE.Scene(), facade = new THREE.Group();
  facade.position.set(120, 3, -20); scene.add(facade);
  const near = new THREE.BoxGeometry(2, 5, .2), far = new THREE.PlaneGeometry(2, 5);
  const material = new THREE.MeshBasicMaterial();
  const groups: GeometryLodGroup[] = [], meshes: THREE.Mesh[][] = [];
  for (const [index, bay] of ["west", "east"].entries()) {
    const levels = [near, far].map((geometry, level) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(64 * index, 4 * index, 0);
      mesh.name = "office/" + bay + "/window/" + level; facade.add(mesh);
      return mesh;
    });
    groups.push({ id: "office/" + bay, levels: levels.map((mesh, i) => ({ distance: i * 18, meshes: [mesh.name] })) });
    meshes.push(levels);
  }
  const lods = new PacketLods(scene, facade, groups), camera = new THREE.PerspectiveCamera(70, 1, .1, 1000);
  try {
    for (const nearIndex of [0, 1, 0]) {
      camera.position.copy(meshes[nearIndex][0].getWorldPosition(new THREE.Vector3())); camera.position.z += 2;
      lods.frame(camera, 1080);
      for (const [index, levels] of meshes.entries()) {
        assert.deepEqual(levels.map(mesh => mesh.visible), [index === nearIndex, index !== nearIndex]);
        assert.deepEqual(levels.map(mesh => lods.isCanonical(mesh)), [true, false]);
      }
      lods.restore();
      assert.ok(meshes.every(([source, alternate]) => source.visible && !alternate.visible));
    }
  } finally { lods.dispose(); near.dispose(); far.dispose(); material.dispose(); }
});

test("every shadow capture restores full geometry then the selected camera level; picks remain canonical", () => {
  const f = fixture(); f.frame(65);
  assert.equal(f.scene.children[1], f.root, "shadow markers bracket the existing scene group");
  const [before, after] = [f.scene.children[0], f.scene.children.at(-1)] as THREE.Mesh[];
  (before.onBeforeShadow as Function)();
  assert.deepEqual(f.meshes.map(mesh => mesh.visible), [true, false, false]);
  (after.onBeforeShadow as Function)();
  assert.deepEqual(f.meshes.map(mesh => mesh.visible), [false, false, true]);
  const ray = new THREE.Raycaster(new THREE.Vector3(0, 0, 5), new THREE.Vector3(0, 0, -1));
  f.root.updateMatrixWorld();
  const picked = ray.intersectObjects(f.root.children).filter(hit => hit.object.visible || f.lods.isCanonical(hit.object));
  assert.ok(picked.length);
  assert.ok(picked.every(hit => hit.object === f.meshes[0]));
  let disposed = 0; f.meshes[0].geometry.addEventListener("dispose", () => disposed++);
  f.lods.dispose();
  assert.deepEqual(f.scene.children, [f.root]);
  assert.equal(disposed, 0);
  assert.deepEqual(f.meshes.map(mesh => mesh.visible), [true, false, false]);
});

test("packet admission rejects missing, overlapping and invalid authored LOD references", () => {
  const source = { geometryLods: [definition], meshes: ["full", "coarse", "far"].map(id => ({ id, visible: true })) };
  assert.doesNotThrow(() => validateGeometryLods(source));
  for (const change of [
    (s: typeof source) => { s.geometryLods[0].levels[1].meshes = ["missing"]; },
    (s: typeof source) => { s.geometryLods[0].levels[1].meshes = ["full"]; },
    (s: typeof source) => { s.geometryLods[0].levels[2].distance = 19; },
    (s: typeof source) => { s.meshes[2].visible = false; },
    (s: typeof source) => { s.geometryLods[0].levels[1].screenCoverage = .2; },
  ]) {
    const altered = structuredClone(source); change(altered);
    assert.throws(() => validateGeometryLods(altered), /LOD/);
  }
});

test("the established per-tile foliage selector retains ownership of foliage-only groups", () => {
  const scene = new THREE.Scene(), root = new THREE.Group(); scene.add(root);
  const meshes = [0, 1].map(i => {
    const mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 1);
    mesh.name = String(i); mesh.userData.foliage = { patch: "grass", level: i }; root.add(mesh); return mesh;
  });
  const lods = new PacketLods(scene, root, [{ id: "grass", levels: [0, 1].map(i => ({ distance: i * 20, batches: [String(i)] })) }]);
  meshes[0].visible = false; meshes[1].visible = true;
  lods.frame(new THREE.PerspectiveCamera(), 1080);
  assert.deepEqual(meshes.map(mesh => mesh.visible), [false, true]);
  assert.deepEqual(scene.children, [root]); lods.dispose();
});

test("retained packet objects can rebind thresholds and toggle editing without stale visibility or picking", () => {
  const f = fixture();
  const originalSources = f.meshes.map(mesh => mesh.userData.source);
  const originalGeometry = f.meshes.map(mesh => mesh.geometry);
  f.frame(65);
  f.lods.dispose();
  const edited = structuredClone(definition); edited.levels[1].distance = 80; edited.levels[2].distance = 150;
  const next = new PacketLods(f.scene, f.root, [edited]);
  next.frame(f.camera,1080);
  assert.deepEqual(f.meshes.map(mesh => mesh.visible),[true,false,false]);
  f.camera.position.z = 200; f.camera.updateMatrixWorld();
  next.frame(f.camera,1080);
  assert.deepEqual(f.meshes.map(mesh => mesh.visible),[false,false,true]);
  next.frame(f.camera,1080,true);
  assert.deepEqual(f.meshes.map(mesh => mesh.visible),[true,false,false]);
  next.frame(f.camera,1080,false);
  assert.deepEqual(f.meshes.map(mesh => mesh.visible),[false,false,true]);
  assert.deepEqual(f.meshes.map(mesh => mesh.geometry),originalGeometry);
  assert.deepEqual(f.meshes.map(mesh => mesh.userData.source),originalSources);
  assert.equal(f.scene.children.length,3,"one marker pair after every rebind");
  next.dispose();
});

test("explicit packet screen coverage takes precedence over distance thresholds", () => {
  const f = fixture();f.lods.dispose();
  const coverage = structuredClone(definition);
  coverage.levels.forEach((level,i) => { level.distance = i*10000; level.screenCoverage = [.2,.05,0][i]; });
  const next = new PacketLods(f.scene,f.root,[coverage]);
  f.camera.position.z = 100;f.camera.updateMatrixWorld();next.frame(f.camera,1080);
  assert.deepEqual(f.meshes.map(mesh=>mesh.visible),[false,false,true]);
  next.dispose();
});

test("shared authored coverage selection keeps the near-plane silhouette detailed", () => {
  const camera = new THREE.PerspectiveCamera(70, 1, .1, 100);
  camera.position.set(0, 0, 20); camera.updateMatrixWorld();
  const box = new THREE.Box3(new THREE.Vector3(-1,-1,-1), new THREE.Vector3(1,1,1));
  const hint = { kind: "coverage" as const, values: [.2,.05,0] };
  assert.equal(selectAuthoredLod(box,camera,1080,hint),1);
  camera.position.z = 1; camera.updateMatrixWorld();
  assert.equal(selectAuthoredLod(box,camera,1080,hint,2),0);
});

test("editable assembly covers chosen child renditions but keeps canonical picking and shadow geometry", () => {
  const f = fixture(); f.lods.dispose();
  const facade = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  facade.name = "facade";
  f.root.add(facade);
  const lod = new PacketLods(f.scene, f.root, [definition], {}, [{
    id: "building", coveredSourceIds: ["full"], levels: [{ meshes: ["facade"] }]
  }]);
  try {
    const draw = (z: number) => {
      f.camera.position.z = z; f.camera.updateMatrixWorld();
      lod.frame(f.camera, 1080, false, 1080, false, 0, { mode: "distance", distances: [0, 40] });
      return f.root.children.filter(x => x.visible).map(x => x.name);
    };
    assert.deepEqual(draw(30), ["coarse"]);
    assert.deepEqual(debugLevels(lod), { coarse: 1 });
    assert.deepEqual(draw(60), ["facade"]);
    assert.deepEqual(debugLevels(lod), { facade: 1 });
    assert.equal(lod.isCanonical(f.meshes[0]), true);
    assert.equal(lod.isCanonical(facade), false);
    lod.restore();
    assert.deepEqual(f.root.children.filter(x => x.visible).map(x => x.name), ["full"]);
    assert.deepEqual(draw(3), ["full"]);
  } finally { lod.dispose(); }
});

test("an editable camera-only shell stays distant while independent leaves use the profile offset", () => {
  const f = fixture(); f.lods.dispose();
  const shell = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  shell.name = "terminal-shell";
  f.root.add(shell);
  const lod = new PacketLods(f.scene, f.root, [definition], {}, [{
    id: "building-terminal", cameraOnly: true, coveredSourceIds: ["full"], levels: [{ meshes: [shell.name], distance: 60 }],
  }]);
  const frame = (distance: number) => {
    f.camera.position.z = distance; f.camera.updateMatrixWorld();
    lod.frame(f.camera, 1080, false, 1080, false, 1, { mode: "distance", distances: [0, 15, 30] });
    return f.root.children.filter(object => object.visible).map(object => object.name);
  };
  try {
    assert.deepEqual(frame(3), ["coarse"]);
    assert.deepEqual(frame(120), [shell.name]);
    assert.deepEqual(frame(3), ["coarse"]);
  } finally { lod.dispose(); shell.geometry.dispose(); shell.material.dispose(); }
});

test("a distant table set skips each chair selector and a live move only pins the affected set", () => {
  const scene = new THREE.Scene(), root = new THREE.Group(), camera = new THREE.PerspectiveCamera(70, 1, .1, 1000);
  scene.add(root);
  const material = new THREE.MeshBasicMaterial();
  const definitions: GeometryLodGroup[] = [];
  const part = (name: string, x: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), material);
    mesh.name = name; mesh.position.x = x; root.add(mesh);
    return mesh;
  };
  const sets = [0, 80].map((x, index) => {
    const table = part(`table-${index}`, x);
    const chairs = [x - 2, x + 2].map((at, seat) => {
      const near = part(`chair-${index}-${seat}`, at), far = part(near.name + "-far", at);
      near.rotation.z = Math.PI / 4;
      definitions.push({ id: near.name, levels: [{ distance: 0, meshes: [near.name] }, { distance: 8, meshes: [far.name] }] });
      return { near, far };
    });
    return { table, chairs, substitute: part(`set-${index}`, x) };
  });
  const controller = new PacketLods(scene, root, definitions, {}, sets.map(({ table, chairs, substitute }) => ({
    id: substitute.name, coveredSourceIds: [table.name, ...chairs.map(({ near }) => near.name)],
    levels: [{ distance: 24, meshes: [substitute.name] }],
  })));
  const boundsReads = [0, 0];
  const visibilityWrites = [0, 0];
  for (const [i, { chairs }] of sets.entries()) for (const { near } of chairs) {
    const box = near.geometry.boundingBox;
    Object.defineProperty(near.geometry, "boundingBox", { configurable: true, get() { boundsReads[i]++; return box; } });
    let visible = near.visible;
    Object.defineProperty(near, "visible", { configurable: true, get: () => visible,
      set(value: boolean) { visibilityWrites[i]++; visible = value; } });
  }
  const frame = (x: number) => {
    camera.position.set(x, 0, 2);
    boundsReads.fill(0); visibilityWrites.fill(0);
    controller.frame(camera, 1080);
    return sets.map(set => set.substitute.visible);
  };
  try {
    assert.deepEqual(frame(0), [false, true]);
    assert.ok(boundsReads[0] >= 2); assert.equal(boundsReads[1], 0, "zero selection bounds reads for both covered leaves");
    assert.deepEqual(frame(0), [false, true]);
    assert.deepEqual(visibilityWrites, [0, 0], "stable selections never rewrite chair visibility");
    sets[0].table.visible = false;
    assert.deepEqual(frame(80), [false, false], "a partially hidden table set keeps its individual draws");
    assert.equal(controller.canPick(sets[0].table), false, "the deliberately hidden table is unpickable");
    sets[0].table.visible = true;
    assert.deepEqual(frame(80), [true, false]);
    assert.equal(controller.canPick(sets[0].table), true, "a visible replacement delegates picks to the table");
    assert.equal(boundsReads[0], 0); assert.ok(boundsReads[1] >= 2);
    const moved = sets[0].chairs[0].near;
    controller.setEditingSources(new Set([moved.name]));
    moved.position.x += 6;
    assert.deepEqual(frame(180), [false, true]);
    assert.equal(moved.visible, true);
    assert.equal(controller.isCanonical(moved), true);
    assert.deepEqual(boundsReads, [0, 0], "an edited set stays canonical while the other keeps its far batch");
    controller.restore();
    assert.ok(sets.every(s => !s.substitute.visible && s.chairs.every(c => c.near.visible && !c.far.visible)), "shadow view");
    moved.position.x -= 6;
    controller.setEditingSources(new Set());
    assert.deepEqual(frame(180), [true, true], "cancel restores the accepted sets");
    root.position.x = 100;
    assert.deepEqual(frame(180), [true, false], "the group bounds follow their host");
  } finally { controller.dispose(); }
});

test("derived packet draws obey the effective graphics ceiling of each covered chain", () => {
  const f = fixture(); f.lods.dispose();
  const replacements = ["set-fine", "set-coarse"].map(name => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
    mesh.name = name; f.root.add(mesh); return mesh;
  });
  const bind = (members: (number | undefined)[], coveredSourceIds = ["full"]) => new PacketLods(f.scene, f.root,
    [definition], {}, [{ id: "set", coveredSourceIds, levels: members.map((memberLevel, i) => ({
      memberLevel, distance: i ? 200 : 2, meshes: [replacements[i].name],
    })) }]);
  f.camera.position.z = 30;
  const visible = (controller: PacketLods, cap: number, name: string) => {
    controller.frame(f.camera, 1080, false, 1080, false, cap);
    return f.root.getObjectByName(name)!.visible;
  };
  let lod = bind([0]);
  try {
    assert.equal(visible(lod, 0, "set-fine"), true);
    assert.equal(visible(lod, 2, "set-fine"), false);
    assert.equal(visible(lod, 2, "far"), true, "over-budget resident group releases to the allowed leaf");
    lod.dispose();
    lod = bind([0, 2]);
    assert.equal(visible(lod, 1, "set-coarse"), true, "a later eligible group can replace the fine group");
    lod.dispose();
    lod = bind([undefined]);
    assert.equal(visible(lod, 2, "set-fine"), true, "explicit authored parts keep their own LOD");
    lod.dispose();
    const single = new THREE.Mesh(); single.name = "single"; f.root.add(single);
    lod = bind([0], ["single"]);
    assert.equal(visible(lod, 8, "set-fine"), true, "single-level source has an effective ceiling of zero");
  } finally { lod.dispose(); }
});

test("a derived packet assembly hands its displayed member LOD back across the child hysteresis band", () => {
  const f = fixture(); f.lods.dispose();
  const substitute = new THREE.Mesh(); substitute.name = "set"; f.root.add(substitute);
  const controller = new PacketLods(f.scene, f.root, [definition], {}, [{
    id: "chairs", coveredSourceIds: ["full"], levels: [{ distance: 35, memberLevel: 2, meshes: ["set"] }],
  }]);
  const frame = (z: number) => {
    f.camera.position.z = z; controller.frame(f.camera, 1080);
    return f.root.children.filter(child => child.visible).map(child => child.name);
  };
  try {
    assert.deepEqual(frame(20.5), ["full"], "entering the band from close keeps the full chair");
    assert.deepEqual(frame(70), ["set"]);
    controller.restore(); // Canonical shadow work must not reset the last camera selection.
    assert.deepEqual(frame(20.5), ["coarse"], "returning from displayed member LOD2 keeps LOD1");
    assert.deepEqual(frame(4), ["full"]);
  } finally { controller.dispose(); }
});


test("packet color batches retain source triangles and unwind on edits, selection changes and a thrown draw", () => {
  const models = new THREE.Group();
  const make = (name: string, x: number, vertexColor: number) => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute([x,0,0, x+1,0,0, x,1,0],3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute([0,0,1, 0,0,1, 0,0,1],3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0,0, 1,0, 0,1],2));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(Array(9).fill(vertexColor),3));
    geometry.setIndex([0,1,2]); geometry.computeBoundingBox();
    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true }));
    mesh.name = name;
    mesh.userData.source = { id: name, visible: true, material: "paint" };
    models.add(mesh);
    return mesh;
  };
  const a = make("first", 0, .25), b = make("second", 2, .75), distant = make("distant", 32, 1), shader = make("shaded", 1, .5);
  const instances = new THREE.InstancedMesh(a.geometry, a.material, 2);
  instances.name = "translated-envelope-course";
  instances.userData.source = { id: instances.name, visible: true, material: "paint", instanceCount: 2 };
  instances.setMatrixAt(0, new THREE.Matrix4().makeTranslation(9, 2, 4));
  instances.setMatrixAt(1, new THREE.Matrix4().makeTranslation(18, 2, 4));
  assert.equal(instances.type, "Mesh", "the inherited Three type does not identify a rigid ordinary draw");
  models.add(instances);
  const originals = models.children;
  const finish: SceneMaterial = { id: "paint", color:"#aabbcc", repeat:1, roughness:.8, metalness:0,
    emissive:null, emissiveStrength:null, texture:null, normalTexture:null, normalScale:null,
    metallicRoughnessTexture:null, heightTexture:null, heightScale:null, heightOffset:null, opacity:null, alphaCutoff:null };
  const batches = new PacketStaticBatches(models, [finish], [], new Map([[shader,shader.material]]));
  assert.equal(batches.stats.eligible, 2);
  batches.draw(() => {
    assert.ok(models.children.includes(distant) && models.children.includes(shader));
    assert.ok(models.children.includes(instances), "the façade keeps both placed instances during the camera draw");
    const transform = new THREE.Matrix4();
    instances.getMatrixAt(1, transform);
    assert.deepEqual(transform.elements.slice(12, 15), [18, 2, 4]);
    const merged = models.children.find(x => x.name.startsWith("packet-static/")) as THREE.Mesh;
    assert.deepEqual(Array.from(merged.geometry.index!.array), [0,1,2,3,4,5]);
    assert.deepEqual(Array.from(merged.geometry.getAttribute("color").array), [...Array(9).fill(.25), ...Array(9).fill(.75)]);
    assert.equal(merged.parent, models);
  });
  assert.equal(models.children, originals);
  assert.throws(() => batches.draw(() => { throw Error("aborted frame"); }), /aborted frame/);
  assert.equal(models.children, originals);
  const inspectCached = (expected: string[]) => {
    batches.draw(() => { assert.deepEqual(models.children.map(mesh => mesh.name).sort(), [...expected, instances.name].sort()); }, true);
    assert.equal(models.children, originals);
  };
  const mergedAndOrdinary = ["distant", "packet-static/first", "shaded"];
  inspectCached(mergedAndOrdinary);
  inspectCached(mergedAndOrdinary);
  b.visible = false;
  inspectCached(["distant", "first", "shaded"]);
  b.visible = true;
  inspectCached(mergedAndOrdinary);
  a.castShadow = b.castShadow = a.receiveShadow = b.receiveShadow = true;
  batches.invalidateSources();
  inspectCached(mergedAndOrdinary);
  batches.draw(() => {
    const mesh = models.children.find(mesh => mesh.name.startsWith("packet-static/"))!;
    assert.equal(mesh.receiveShadow, true); assert.equal(mesh.castShadow, true);
  }, true);
  b.receiveShadow = false;
  batches.invalidateSources();
  inspectCached(["distant", "first", "second", "shaded"]);
  a.castShadow = b.castShadow = a.receiveShadow = false;
  batches.invalidateSources();
  inspectCached(mergedAndOrdinary);
  b.material.roughness = .3;
  batches.invalidateSources();
  inspectCached(["distant", "first", "second", "shaded"]);
  b.material.roughness = a.material.roughness;
  batches.invalidateSources();
  inspectCached(mergedAndOrdinary);
  b.visible = false;
  batches.draw(() => { assert.ok(models.children.includes(a)); assert.ok(!models.children.includes(b)); });
  b.visible = true; b.position.x = 1;
  batches.draw(() => { assert.ok(models.children.includes(a) && models.children.includes(b)); });
  b.position.x = 0;
  const sawOriginals = () => batches.draw(() => { assert.ok(models.children.includes(a) && models.children.includes(b)); });
  b.material.color.set("#ff0000");
  sawOriginals();
  b.material.color.copy(a.material.color);
  batches.draw(() => { assert.ok(models.children.some(mesh => mesh.name.startsWith("packet-static/"))); });
  b.geometry.setDrawRange(0, 0);
  sawOriginals();
  b.geometry.setDrawRange(0, Infinity);
  b.geometry.getAttribute("position").needsUpdate = true;
  batches.draw(() => { assert.ok(models.children.includes(a) && models.children.includes(b)); });
  a.material.needsUpdate = true;
  b.material.needsUpdate = true;
  const compact = new PacketStaticBatches(models, [finish], [{ id: "distance-switch", levels: [
    { distance: 0, meshes: [a.name] }, { distance: 8, meshes: [b.name] },
  ] }], new Map([[shader, shader.material]]), 8, true);
  const selectedIndices = (revision?: number) => {
    let shown: number[] = [];
    compact.draw(() => {
      const merged = models.children.find(mesh => mesh.name.startsWith("packet-static/")) as THREE.Mesh | undefined;
      if (!merged) return;
      const index = merged.geometry.index!;
      const { start, count } = merged.geometry.drawRange;
      shown = Array.from(index.array.subarray(start, start + count));
    }, true, revision);
    return shown;
  };
  a.material.needsUpdate = true;
  b.material.needsUpdate = true;
  compact.invalidateSources();
  assert.deepEqual(selectedIndices(), [0, 1, 2, 3, 4, 5], "uniform shader invalidation preserves compatible surfaces");
  a.visible = false;
  assert.deepEqual(selectedIndices(), [3, 4, 5]);
  assert.ok(compact.stats.indexBytesUpdated > 0);
  assert.deepEqual(selectedIndices(), [3, 4, 5]);
  assert.equal(compact.stats.indexBytesUpdated, 0);
  b.visible = false;
  assert.deepEqual(selectedIndices(), []);
  a.visible = true;
  assert.deepEqual(selectedIndices(), [0, 1, 2]);
  b.visible = true;
  assert.deepEqual(selectedIndices(), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(selectedIndices(1), [0, 1, 2, 3, 4, 5]);
  let visibilityReads = 0, selected = true;
  Object.defineProperty(b, "visible", {
    configurable: true, get: () => { visibilityReads++; return selected; }, set: (value: boolean) => { selected = value; },
  });
  assert.deepEqual(selectedIndices(1), [0, 1, 2, 3, 4, 5]);
  assert.equal(visibilityReads, 0, "an unchanged authoritative selection reuses its camera draw list");
  b.visible = false;
  assert.deepEqual(selectedIndices(2), [0, 1, 2]);
  b.visible = true;
  compact.invalidateSources();
  assert.deepEqual(selectedIndices(2), [0, 1, 2, 3, 4, 5], "edits invalidate the prepared list even at a stable LOD");
  compact.dispose();

  instances.setColorAt(0, new THREE.Color(.5, .75, 1));
  instances.setColorAt(1, new THREE.Color(1, .5, .25));
  instances.instanceColor!.needsUpdate = true;
  const placed = new PacketStaticBatches(models, [finish], [], new Map([[shader, shader.material]]), 64, true, 256, true);
  placed.draw(() => {
    const proxy = models.children.find(mesh => mesh.name.startsWith("packet-static/")) as THREE.Mesh;
    assert.ok(proxy && !models.children.includes(instances));
    const pos = proxy.geometry.getAttribute("position"), colors = proxy.geometry.getAttribute("color");
    const vertex = (x: number) => Array.from({ length: pos.count }, (_, i) => i)
      .find(i => pos.getX(i) === x && pos.getY(i) === 2 && pos.getZ(i) === 4)!;
    assert.deepEqual([vertex(9), vertex(18)].map(i => [colors.getX(i), colors.getY(i), colors.getZ(i)]),
      [[.125, .1875, .25], [.25, .125, .0625]]);
    assert.equal(placed.stats.selectedInstanceBatches, 1);
  }, true, 0);
  instances.setMatrixAt(1, new THREE.Matrix4().makeTranslation(20, 2, 4));
  instances.instanceMatrix.needsUpdate = true;
  placed.invalidateSources();
  placed.draw(() => { assert.ok(models.children.includes(instances), "editing a placed prototype restores the authoritative matrices"); }, true, 0);
  placed.dispose();
  const added = new THREE.Group();
  models.add(added);
  models.remove(a);
  batches.draw(() => {
    assert.equal(models.children, originals);
    assert.ok(models.children.includes(added) && !models.children.includes(a), "topology edits use the authoritative hierarchy");
    assert.equal(batches.hierarchyFallback, true);
    assert.equal(batches.stats.active, 0);
    assert.equal(batches.stats.replaced, 0);
  });
  batches.dispose();
  assert.equal(models.children, originals);
});


test("instanced plant levels sharing rows choose a level per row, keep it for shadows and pick level 0", () => {
  const scene = new THREE.Scene(), root = new THREE.Group(); scene.add(root);
  const count = 30;
  const meshes = [8, 1].map((segments, i) => {
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1, segments, segments, segments), new THREE.MeshStandardMaterial(), count);
    for (let row = 0; row < count; row++) mesh.setMatrixAt(row, new THREE.Matrix4().makeTranslation(0, 0, -row * 4));
    mesh.name = ["plants-near", "plants-far"][i];
    mesh.userData.source = { id: mesh.name, visible: true };
    root.add(mesh);
    return mesh;
  });
  const lods = new PacketLods(scene, root, [{ id: "plants", levels: [
    { distance: 0, batches: ["plants-near"] }, { distance: 30, batches: ["plants-far"] }] }]);
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 1000);
  camera.position.set(0, 0, 5); camera.lookAt(0, 0, -50); camera.updateMatrixWorld();
  lods.frame(camera, 1080, false, 1080, false, 0, { mode: "distance", distances: [0, 30] });
  const [near, far] = meshes;
  assert.ok(near.count > 0 && far.count > 0, "near rows are fine and far rows coarse in one view");
  assert.equal(near.count + far.count, count);
  assert.equal(lods.isCanonical(near), true);
  assert.equal(lods.isCanonical(far), false);
  // A shadow capture restores whole-mesh groups but leaves the pool's rows in place.
  const before = scene.children[0];
  before.onBeforeShadow(undefined as never, scene, camera, before.geometry as never, before.material as never, undefined as never);
  assert.equal(near.count + far.count, count);
  assert.ok(far.count > 0);
  const hits = new THREE.Raycaster(new THREE.Vector3(.13, .17, 5), new THREE.Vector3(0, 0, -1)).intersectObject(near);
  assert.equal(hits.length, count, "every row picks through level 0");
  assert.equal(lods.canPick(near), true);
  // A drag edits rows in place: the pool shows them all, then reads them again.
  const fine = near.count;
  lods.setEditingSources(new Set(["plants"]));
  assert.equal(near.count, count);
  near.setMatrixAt(count - 1, new THREE.Matrix4().makeTranslation(0, 0, 0));
  lods.setEditingSources(new Set());
  lods.frame(camera, 1080, false, 1080, false, 0, { mode: "distance", distances: [0, 30] });
  assert.equal(near.count, fine + 1, "the far row dragged beside the camera now draws fine");
  lods.frame(camera, 1080, true);
  assert.equal(near.count, count, "item editing shows every row at level 0");
  assert.equal(far.visible, false);
  lods.dispose();
  assert.equal(far.count, count);
});
