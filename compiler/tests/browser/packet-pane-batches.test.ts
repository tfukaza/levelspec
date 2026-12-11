import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { PacketPaneBatches } from "../../browser/renderer/packet-pane-batches.ts";
import type { SceneMaterial } from "../../browser/model/packet.ts";
import type { RenderItem } from "three/src/renderers/common/Renderer.js";

test("ordered pane runs preserve triangle order, actor barriers, ties and independent LOD visibility", () => {
  const scene = new THREE.Scene(), models = new THREE.Group(), camera = new THREE.PerspectiveCamera();
  scene.add(models);
  camera.position.z = 3;
  camera.updateMatrixWorld();
  const material: SceneMaterial = {
    id: "glass", color: "#fff", repeat: 1, roughness: .3, metalness: 0,
    emissive: null, emissiveStrength: null, texture: null, normalTexture: null, normalScale: null,
    metallicRoughnessTexture: null, heightTexture: null, heightScale: null, heightOffset: null, opacity: .4, alphaCutoff: null
  };
  const make = (id: number) => {
    const geom = new THREE.PlaneGeometry(1, 1);
    geom.translate(id * 2, 0, 0);
    geom.setAttribute("color", new THREE.Float32BufferAttribute(Array(12).fill(id / 4), 3));
    if (id % 2 === 0) geom.setIndex([3, 2, 0, 0, 1, 3]);
    geom.clearGroups(); geom.computeBoundingBox();
    const m = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ transparent: true, opacity: .4, depthWrite: false, vertexColors: true, side: THREE.DoubleSide }));
    m.name = String(id); m.userData.source = { id: String(id), material: "glass", visible: true }; models.add(m); return m;
  };
  const [a, b, c, d] = [0, 1, 2, 3].map(make);
  const folded = make(4);
  folded.geometry.getAttribute("position").setZ(0, .3);
  const degenerate = make(5);
  degenerate.geometry.setIndex([0, 0, 0, 2, 3, 1]);
  const actor = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ transparent: true }));
  actor.name = "actor"; scene.add(actor);
  const entry = (mesh: THREE.Mesh): RenderItem => ({
    object: mesh, material: mesh.material as THREE.Material, geometry: mesh.geometry, id: mesh.id,
    groupOrder: 0, renderOrder: 0, z: 1, group: null, clippingContext: null
  });
  const drawSourceIds = (items: RenderItem[]) => items.flatMap(({ object, geometry }) => {
    if (object === actor) return ["actor"];
    const count = Math.min(geometry!.index!.count, geometry!.drawRange.count), start = geometry!.drawRange.start;
    const color = geometry!.getAttribute("color");
    return Array.from({ length: count }, (_, i) => String(Math.round(color.getX(geometry!.index!.getX(start + i)) * 4)));
  });
  const trianglePositions = (items: RenderItem[]) => items.flatMap(({ object, geometry }) => {
    if (object === actor) return [];
    const count = Math.min(geometry!.index!.count, geometry!.drawRange.count), start = geometry!.drawRange.start;
    const positions = geometry!.getAttribute("position");
    return Array.from({ length: count }, (_, i) => { const v = geometry!.index!.getX(start + i); return [positions.getX(v), positions.getY(v), positions.getZ(v)]; });
  });
  const batches = new PacketPaneBatches(models, [material], new Map());
  let got: RenderItem[] = [], custom = false;
  function submit(list: RenderItem[], _double: RenderItem[], _cam: THREE.Camera, _scene: THREE.Scene, _lights: unknown) { got = list; }
  const renderer = { _renderTransparents: submit, getRenderObjectFunction: () => custom ? submit : null };
  const render = (items: RenderItem[], double: RenderItem[] = [], cam: THREE.Camera = camera) => {
    const expected = drawSourceIds(items), positions = trianglePositions(items);
    batches.draw(renderer, camera, scene, () => renderer._renderTransparents(items, double, cam, scene, null));
    assert.equal(renderer._renderTransparents, submit);
    assert.deepEqual(drawSourceIds(got), expected);
    assert.deepEqual(trianglePositions(got), positions, "each vertex in each triangle keeps its original order and position");
    return got;
  };
  try {
    a.material.needsUpdate = true; b.material.needsUpdate = true; c.material.needsUpdate = true; d.material.needsUpdate = true;
    const original = models.children;
    assert.equal(batches.stats.eligible, 4, "a folded panel and a degenerate triangle keep their native back/front passes");
    assert.deepEqual(render([a, folded, degenerate, b].map(entry)).map(item => item.object), [a, folded, degenerate, b]);
    assert.equal(render([d, c, actor, b, a].map(entry)).length, 3);
    assert.equal(batches.stats.saved, 2);
    const commonFinish = got[0].material as THREE.MeshStandardMaterial;
    assert.equal(commonFinish.forceSinglePass, true);
    assert.equal(a.material.forceSinglePass, false);
    assert.equal(got[2].material, commonFinish);
    const proxyIndex = got[0].geometry!.index!;
    assert.equal(proxyIndex.usage, THREE.StaticDrawUsage);
    assert.ok(proxyIndex.updateRanges.every(range => !(range.start * proxyIndex.array.BYTES_PER_ELEMENT % 4) && !(range.count * proxyIndex.array.BYTES_PER_ELEMENT % 4)));
    const firstPass = [b,a,actor,d,c].map(entry), secondPass = [d,b,actor,c,a].map(entry);
    batches.draw(renderer,camera,scene,()=>{
      renderer._renderTransparents(firstPass,[],camera,scene,null);
      assert.deepEqual(trianglePositions(got),trianglePositions(firstPass));
      const pendingFirstDraw = got;
      renderer._renderTransparents(secondPass,[],camera,scene,null);
      assert.equal(got, secondPass, "a later pass keeps canonical draws while earlier GPU commands can still be pending");
      assert.deepEqual(trianglePositions(pendingFirstDraw), trianglePositions(firstPass), "a later pass preserves in-flight indices");
      assert.deepEqual(trianglePositions(got),trianglePositions(secondPass));
    });
    assert.equal(batches.stats.passes, 1);
    render([d,c,actor,b,a].map(entry));
    const settled = proxyIndex.version;
    render([d, c, actor, b, a].map(entry));
    assert.equal(proxyIndex.version, settled);
    assert.equal(batches.stats.indexBytesUpdated, 0);
    assert.equal(models.children, original);
    assert.equal(render([b, d, actor, a, c].map(entry)).length, 3, "a different frame with tied depths follows the supplied sort order");
    b.visible = false;
    assert.equal(render([a, actor, c, d].map(entry)).length, 3);
    b.visible = true;
    b.material.color.set(0xff0000);
    assert.equal(render([a, b, c, d].map(entry)).length, 3, "a different live finish ends its matching run");
    b.material.color.copy(a.material.color);
    const aItem = entry(a), bItem = entry(b);
    assert.equal(render([aItem, bItem, entry(c)], [bItem]).length, 3, "a double-pass item remains a barrier in the ordinary pass");
    assert.equal(render([aItem, bItem], [], new THREE.PerspectiveCamera()).length, 2, "shadow and reflection cameras keep canonical objects");
    custom = true;
    assert.equal(render([aItem, bItem]).length, 2, "an object-sensitive rendering override sees canonical objects");
    custom = false;
    assert.throws(() => batches.draw(renderer, camera, scene, () => { throw Error("abort"); }), /abort/);
    assert.equal(renderer._renderTransparents, submit);
  } finally { batches.dispose(); }
});

test("neutral pane material preserves each vertex's linear color, source alpha, and live edits", () => {
  const scene = new THREE.Scene(), root = new THREE.Group(), camera = new THREE.PerspectiveCamera();
  scene.add(root);
  camera.position.z = 3; camera.updateMatrixWorld();
  const defs: SceneMaterial[] = [];
  const items: RenderItem[] = [];
  for (let i = 0; i < 3; i++) {
    const geometry = new THREE.PlaneGeometry();
    geometry.translate(2 * i, 0, 0);
    geometry.clearGroups();
    geometry.computeBoundingBox();
    const rgba = new Float32Array([1, .5, .25, 1, .25, .5, 1, .5, .5, 1, .25, .75, 1, 1, 1, .25]);
    geometry.setAttribute("color", new THREE.BufferAttribute(rgba, 4));
    const material = new THREE.MeshStandardMaterial({
      transparent: true, depthWrite: false, vertexColors: true,
      side: THREE.DoubleSide, opacity: [.25, .5, .75][i], roughness: .75
    });
    material.color.setRGB(i % 2 ? .125 : .5, .75, i % 2 ? .5 : .25);
    defs.push({
      id: String(i), color: "#fff", repeat: 1, roughness: .75, metalness: 0, emissive: null, emissiveStrength: null,
      texture: null, normalTexture: null, normalScale: null, metallicRoughnessTexture: null, heightTexture: null, heightScale: null,
      heightOffset: null, opacity: material.opacity, alphaCutoff: null, alphaMode: "BLEND"
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.source = { material: String(i), visible: true }; root.add(mesh);
    items.push({ object: mesh, geometry, material, id: i, groupOrder: 0, renderOrder: 0, z: 0, group: null, clippingContext: null });
  }
  const appearance = (items: RenderItem[]) => items.flatMap(({ geometry, material }) => {
    const index = geometry!.index!, color = geometry!.getAttribute("color"), finish = material as THREE.MeshStandardMaterial;
    const start = geometry!.drawRange.start, count = Math.min(index.count - start, geometry!.drawRange.count);
    return Array.from({ length: count }, (_, j) => {
      const i = index.getX(start + j);
      return [color.getX(i) * finish.color.r, color.getY(i) * finish.color.g, color.getZ(i) * finish.color.b, color.getW(i) * finish.opacity];
    });
  });
  const exact = new PacketPaneBatches(root, defs, new Map());
  const tinted = new PacketPaneBatches(root, defs, new Map(), true);
  let draws = 0;
  const renderer = {
    getRenderObjectFunction: () => null,
    _renderTransparents(list: RenderItem[], _double: RenderItem[], _camera: THREE.Camera, _scene: THREE.Scene, _lights: unknown) {
      assert.deepEqual(appearance(list), appearance(items));
      draws = list.length;
    }
  };
  const frame = (batches: PacketPaneBatches) => {
    batches.draw(renderer, camera, scene, () => renderer._renderTransparents(items, [], camera, scene, null));
    return draws;
  };
  try {
    assert.equal(frame(exact), 3);
    assert.equal(frame(tinted), 1);
    const m = items[1].material as THREE.MeshStandardMaterial;
    m.opacity = .125;
    assert.equal(frame(tinted), 3, "an edited tint ends the run at the edited source");
    m.opacity = .5;
    assert.equal(frame(tinted), 1);
    m.roughness = .25;
    assert.equal(frame(tinted), 3, "independent PBR response remains authoritative");
    m.roughness = .75;
    const commonColor = new THREE.Color("#b9c7d1");
    for(const item of items) (item.material as THREE.MeshStandardMaterial).color.copy(commonColor);
    const equalHue = new PacketPaneBatches(root,defs,new Map(),true);
    try { assert.equal(frame(equalHue),1,"equal hues retain the original linear uniform and individual alpha"); }
    finally { equalHue.dispose(); }
  } finally { tinted.dispose(); exact.dispose(); }
});
