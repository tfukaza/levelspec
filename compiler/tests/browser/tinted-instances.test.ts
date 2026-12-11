import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { createRenderGltfLoader } from "../../adapters/three/src/gltfLoader.ts";
import { bindWorldSpecScene } from "../../adapters/three/src/bindScene.ts";
import { CityVisibility, mergeCityInstances } from "../../adapters/three/src/cityVisibility.ts";
import { drawDiagnostics, inspectSceneDraws } from "../../adapters/three/src/drawDiagnostics.ts";
import { inspectFrameCpuStages } from "../../adapters/three/src/frameCpuStages.ts";
import { clusterCityGeometry } from "../../adapters/three/src/cityClusters.ts";
import { CityFarHardware } from "../../adapters/three/src/cityFarHardware.ts";
import type { CityLodLevels } from "../../adapters/three/src/cityLods.ts";
import { DistantGlazingDraws } from "../../adapters/three/src/distantGlazing.ts";
import { GlazingRange } from "../../adapters/three/src/glazingRange.ts";
import { CityTextureResidency } from "../../adapters/three/src/cityTextureResidency.ts";
import { publishedCityGeometry } from "../../adapters/three/src/publishedGeometry.ts";
import { inspectSurfaceLighting, visibleLightingSurface } from "../../adapters/three/src/lighting/inspection.ts";
import { resolveRenderDiagnostics } from "../../adapters/three/src/renderProfile.ts";
import { prepareFirstColor, shadowDepthStage } from "../../adapters/three/src/worldWarmup.ts";
import { GlazingSides, glazingSideStage } from "../../adapters/three/src/glazing.ts";
import { applyInstanceRoles, hasInstanceRoles, INSTANCE_ROLE_ATTRIBUTE } from "../../adapters/three/src/worldSpecMaterials.ts";
import { recordingRenderer } from "./first-frame-programs.fixture.ts";
import { defaultPanes, defaultParts, tintedPartsGlb, type Batch, type Vec3 } from "./tinted-instances.fixture.ts";

const place = (translation: Vec3) => translation.join(",");

test("CPU stages partition a complete nested WebGPU replay and restore each observed method", t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  class RenderList {
    begin() { clock += 1; }
    finish() { clock += 2; }
    sort() { clock += 3; }
  }
  const list = new RenderList();
  const scene = { updateMatrixWorld() { clock += 2; } };
  const backend = {
    device: {
      queue: { submit() { clock += 3; }, copyExternalImageToTexture() { clock += 11; }, writeTexture() { clock += 5; }, writeBuffer() { clock += 3; } },
      createTexture() { clock += 2; }, createBindGroup() { clock += 4; }, createShaderModule() { clock += 6; },
      createRenderPipeline() { clock += 8; }, createRenderPipelineAsync() { clock += 10; return Promise.resolve(); },
    },
    createNodeBuilder() { clock += 3; return { build() { clock += 11; } }; },
    generateMipmaps() { clock += 13; this.device.queue.submit(); },
    draw() { clock += 4; },
    finishRender() { clock++; this.device.queue.submit(); clock++; },
  };
  const renderer = {
    backend,
    _renderLists: { get: () => list },
    _nodes: {
      needsRefresh() { clock++; this.getForRender(); return true; },
      getForRender() { clock += 2; this.getForRenderCacheKey(); this._createNodeBuilder().build(); },
      getForRenderCacheKey() { clock += 5; },
      _createNodeBuilder() { clock += 7; return backend.createNodeBuilder(); },
      updateBefore() { clock += 2; },
      updateForRender() { clock += 3; },
      updateAfter() { clock += 4; },
    },
    _geometries: { updateForRender() { clock += 5; } },
    _textures: { updateTexture() {
      clock += 3;
      backend.device.createTexture();
      backend.device.queue.copyExternalImageToTexture();
      backend.device.queue.writeTexture();
      backend.generateMipmaps();
    } },
    _bindings: { updateForRender() { clock += 7; renderer._textures.updateTexture(); backend.device.queue.writeBuffer(); backend.device.createBindGroup(); } },
    _pipelines: { updateForRender() {
      clock++;
      backend.device.createShaderModule();
      backend.device.createRenderPipeline();
      void backend.device.createRenderPipelineAsync();
    } },
    _handleObjectFunction: () => {},
    _renderObjectDirect() {
      clock += 2;
      if (this._nodes.needsRefresh()) {
        this._nodes.updateBefore();
        this._geometries.updateForRender();
        this._nodes.updateForRender();
      }
      this._bindings.updateForRender();
      this._pipelines.updateForRender();
      this.backend.draw();
      this._nodes.updateAfter();
      clock++;
    },
    _renderObjects() { clock += 2; this._renderObjectDirect(); clock += 2; },
    render() {
      clock++;
      scene.updateMatrixWorld();
      const selection = this._renderLists.get();
      selection.begin();
      clock += 5;
      selection.finish();
      selection.sort();
      this._renderObjects();
      this.backend.finishRender();
    },
  };
  const original = renderer.render;
  const target = { backend: "webgpu", renderer, scene, camera: {} } as unknown as Parameters<typeof inspectFrameCpuStages>[0];
  const result = inspectFrameCpuStages(target, () => { clock += 3; renderer.render(); clock++; });
  assert.equal(result.instrumentedMs, 153);
  assert.deepEqual(Object.fromEntries(result.stages.map(r => [r.id, r.exclusiveMs])), {
    worldMatrices: 2, renderList: 8, sort: 3, dispatch: 4, objectUpdate: 3, nodeRefresh: 1, nodeState: 2, nodeCacheKey: 5, nodeBuilderSetup: 10, nodeGraphBuild: 11, nodeBefore: 2, geometryUpdate: 5, nodeUniforms: 3, nodeAfter: 4, bindings: 7, pipelines: 1,
    textureUpdate: 3, textureAllocation: 2, externalImageCopy: 11, textureWrite: 5, mipGeneration: 13,
    bufferWrite: 3, gpuBindGroup: 4, gpuShader: 6, gpuPipeline: 18,
    drawEncode: 4, finishPass: 2, queueSubmit: 6, rendererOther: 1, unclassified: 4,
  });
  assert.ok(result.stages.every(r => r.calls === (r.id === "queueSubmit" || r.id === "gpuPipeline" ? 2 : 1)));
  assert.deepEqual(result.unavailable, []);
  assert.equal(renderer.render, original);
  assert.deepEqual(Object.getOwnPropertyNames(list), []);
  const previousHandler = renderer._handleObjectFunction;
  assert.throws(() => inspectFrameCpuStages(target, () => {
    renderer._handleObjectFunction = renderer._renderObjectDirect;
    throw Error("aborted inside renderScene");
  }), /aborted inside renderScene/);
  assert.equal(renderer._handleObjectFunction, previousHandler);
});

test("CPU stages use Three list identity for opaque and double-pass transparent work without per-object hooks", t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  // Placeholder entries have no material. Membership follows the actual pass.
  const list = { begin() {}, finish() {}, opaque: [2], transparent: [3], transparentDoublePass: [5] };
  const backend = { draw() { clock++; } };
  const draw = backend.draw;
  const renderer = {
    backend, _renderLists: { get: () => list },
    _renderObjects(entries: number[]) {
      assert.equal(this.backend.draw, draw);
      for (const cost of entries) { this.backend.draw(); clock += cost; }
    },
    render() {
      const registered = this._renderLists.get();
      registered.begin(); registered.finish();
      this._renderObjects(registered.opaque);
      this._renderObjects(registered.transparentDoublePass);
      this._renderObjects(registered.transparent);
      this._renderObjects([1]);
    },
  };
  const target = { backend: "webgpu", renderer, scene: {}, camera: {} } as unknown as Parameters<typeof inspectFrameCpuStages>[0];
  const report = inspectFrameCpuStages(target, () => renderer.render(), "lists");
  assert.equal(report.instrumentedMs, 15);
  const totals = Object.fromEntries(report.stages.map(s => [s.id, [s.exclusiveMs, s.calls]]));
  assert.deepEqual(totals.opaqueList, [3, 1]);
  assert.deepEqual(totals.transparentList, [10, 2]);
  assert.deepEqual(totals.otherList, [2, 1]);
  assert.equal(totals.drawEncode, undefined);
  assert.equal(report.stages.reduce((sum, s) => sum + s.exclusiveMs, 0), 15);
});

test("CPU stages retain WebGL method descriptors, expose unsupported stages and recover from failed frames", t => {
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  class Context { drawElements() { clock += 2; } }
  const gl = new Context();
  const list = { init() { clock++; }, finish() { clock++; }, sort() { clock++; } };
  const renderer = {
    getContext: () => gl,
    renderLists: { get: () => list },
    renderBufferDirect() { clock++; gl.drawElements(); },
    render() { const observed = this.renderLists.get(); observed.init(); observed.finish(); observed.sort(); this.renderBufferDirect(); },
  };
  Object.defineProperty(renderer, "renderBufferDirect", { writable: false, configurable: false });
  const scene = { updateMatrixWorld() { clock++; } };
  const target = { backend: "webgl", renderer, scene, camera: {} } as unknown as Parameters<typeof inspectFrameCpuStages>[0];
  const restore = [renderer, gl, list, scene].map(object => Object.getOwnPropertyDescriptors(object));
  const report = inspectFrameCpuStages(target, () => renderer.render());
  assert.equal(report.stages.find(r => r.id === "drawEncode")!.exclusiveMs, 2);
  assert.equal(report.stages.find(r => r.id === "renderList")!.exclusiveMs, 2);
  assert.equal(report.stages.find(r => r.id === "rendererOther")!.exclusiveMs, 1);
  assert.ok(report.unavailable.includes("Draw preparation and object updates"));
  assert.ok(report.unavailable.includes("GPU queue submission"));
  assert.throws(() => inspectFrameCpuStages(target, () => {
    renderer.renderLists.get().init();
    throw Error("replay aborted");
  }), /replay aborted/);
  assert.deepEqual([renderer, gl, list, scene].map(object => Object.getOwnPropertyDescriptors(object)), restore);
});
/** What the fixture authored for each placement of the part: its tint, or null where the batch has none. */
function authoredTints(parts: Batch[] = defaultParts) {
  const tints = new Map<string, Vec3 | null>();
  for (const batch of parts) batch.translations.forEach((at, i) => tints.set(place(at), batch.tints?.[i] ?? null));
  return tints;
}

async function load(parts: Batch[] = defaultParts, panes: Batch[] = defaultPanes, options?: Parameters<typeof tintedPartsGlb>[2]) {
  const gltf = await createRenderGltfLoader().parseAsync(tintedPartsGlb(parts, panes, options), "") as GLTF;
  gltf.scene.updateMatrixWorld(true);
  const batch = (name: string) => gltf.scene.getObjectByName(name) as THREE.InstancedMesh;
  return { gltf, root: gltf.scene, batch, geometry: batch(parts[0].node).geometry, material: batch(parts[0].node).material as THREE.MeshStandardMaterial };
}

/** Every instance a visible draw submits: where it stands, its tint as the GPU will read it, and its draw. */
function submitted(root: THREE.Object3D, family: (mesh: THREE.InstancedMesh) => boolean) {
  const instances: { at: string; tint: number[] | null; draw: THREE.InstancedMesh }[] = [];
  const matrix = new THREE.Matrix4(), position = new THREE.Vector3();
  root.traverseVisible(object => {
    if (!(object instanceof THREE.InstancedMesh) || !family(object)) return;
    for (let i = 0; i < object.count; i++) {
      object.getMatrixAt(i, matrix);
      position.setFromMatrixPosition(matrix.premultiply(object.matrixWorld));
      const tint = object.instanceColor;
      instances.push({ at: place(position.toArray() as Vec3), draw: object,
        tint: tint ? Array.from(tint.array.subarray(i * tint.itemSize, (i + 1) * tint.itemSize)) : null });
    }
  });
  return instances;
}

function assertTints(instances: ReturnType<typeof submitted>, expected: Map<string, Vec3 | null>, message: string) {
  for (const { at, tint } of instances) {
    assert.ok(expected.has(at), `${message}: an instance was drawn at ${at}, where none was authored`);
    const wanted = expected.get(at)!;
    if (!wanted) assert.equal(tint, null, `${message}: the untinted instance at ${at} gained a tint`);
    else {
      assert.ok(tint, `${message}: the instance at ${at} lost its tint`);
      wanted.forEach((value, channel) => assert.equal(tint[channel], Math.fround(value), `${message}: the tint at ${at}`));
    }
  }
}

const once = (instances: ReturnType<typeof submitted>) => {
  const places = instances.map(instance => instance.at);
  assert.equal(new Set(places).size, places.length, "no placement is drawn twice");
  return places.sort();
};
const triangles = (geometry: THREE.BufferGeometry) => geometry.index!.count / 3;

/** Two projected-error levels of the part with two and one triangles. */
function reducedLevels(geometry: THREE.BufferGeometry) {
  const level = (indices: number[], errorMeters: number) => {
    const reduced = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) reduced.setAttribute(name, attribute);
    reduced.setIndex(indices);
    reduced.userData.cityLodErrorMeters = errorMeters;
    reduced.boundingBox = geometry.boundingBox; reduced.boundingSphere = geometry.boundingSphere;
    return reduced;
  };
  return [level([0, 1, 2, 4, 5, 6], .038), level([0, 1, 2], .084)];
}

test("the loader delivers _COLOR_0 as instanceColor on the shared prototype geometry and _MS_ROLE as a vertex attribute", async () => {
  const { batch, geometry } = await load();
  for (const { node, translations, tints } of defaultParts) {
    const mesh = batch(node);
    assert.ok(mesh instanceof THREE.InstancedMesh, node);
    assert.equal(mesh.count, translations.length);
    assert.equal(mesh.geometry, geometry, "tinted and untinted batches of one prototype share its geometry");
    if (!tints) { assert.equal(mesh.instanceColor, null, node); continue; }
    assert.ok(mesh.instanceColor instanceof THREE.InstancedBufferAttribute);
    assert.equal(mesh.instanceColor.itemSize, 3);
    assert.deepEqual(Array.from(mesh.instanceColor.array), tints.flat().map(Math.fround));
  }
  // No per-instance attribute lands on the geometry, which would bar the batch from instance subsets.
  assert.ok(Object.values(geometry.attributes).every(attribute => !(attribute instanceof THREE.InstancedBufferAttribute)));
  const role = geometry.getAttribute(INSTANCE_ROLE_ATTRIBUTE);
  assert.ok(hasInstanceRoles(geometry));
  assert.deepEqual([role.itemSize, role.normalized, Array.from(role.array)], [1, false, [1, 1, 1, 1, 0, 0, 0, 0]]);
  assert.equal(hasInstanceRoles(batch(defaultPanes[0].node).geometry), false);
});

test("merged batches keep per-instance colour, and tinted copies never merge with untinted ones", async () => {
  const { root, geometry, material } = await load();
  mergeCityInstances(root);
  const parts = root.children.filter((mesh): mesh is THREE.InstancedMesh => mesh instanceof THREE.InstancedMesh && mesh.geometry === geometry);
  assert.equal(parts.length, 2, "one draw for the tinted copies and one for the untinted");
  const expected = authoredTints();
  for (const mesh of parts) {
    assert.equal(mesh.material, material);
    const instances = submitted(root, draw => draw === mesh);
    assertTints(instances, expected, "merged");
    const tinted = !!mesh.instanceColor;
    assert.deepEqual(once(instances), [...expected].filter(([, tint]) => !!tint === tinted).map(([at]) => at).sort());
    if (tinted) assert.equal(mesh.instanceColor!.count, mesh.count, "one tint for each merged instance");
  }
});

test("published instance picking keeps every owner through pooling and camera subsets", async () => {
  const parts: Batch[] = [
    { node: "east-node", translations: [[0, 0, -5]], extras: { source: { id: "trim-east" }, objectId: "east-object" } },
    { node: "west-node", translations: [[30, 0, -5], [60, 0, -5]],
      extras: { objectId: "trim-west", batchPlacementOwners: ["trim-west-first"] } },
  ];
  const { gltf, root } = await load(parts, []);
  for (const child of root.children) child.castShadow = true;
  const renderer = {
    domElement: { height: 1080, width: 1080 } as HTMLCanvasElement,
    initTexture() { throw new Error("This ownership fixture has no textures."); },
  };
  const geometry = await publishedCityGeometry(gltf, renderer, resolveRenderDiagnostics({
    visibility: { cityCulling: true, merge: true, instanceCulling: true },
  }));
  try {
    const pooled = root.children[0] as THREE.InstancedMesh;
    assert.equal(root.children.length, 1);
    assert.equal(pooled.count, 3);
    assert.deepEqual(pooled.userData.batchPlacementOwners, ["trim-east", "trim-west-first", "trim-west"]);
    const pick = (x: number) => {
      const ray = new THREE.Raycaster(new THREE.Vector3(x + .1, .25, 0), new THREE.Vector3(0, 0, -1));
      const hit = ray.intersectObject(root, true).find(visibleLightingSurface);
      if (!hit) return;
      assert.equal(hit.object, pooled, "displayed subsets use the canonical raycast and instance index");
      return inspectSurfaceLighting(hit, { root, up: "y", mode: "baked", shadows: false, sky: false })?.surface;
    };
    const all = ["trim-east · instance 1", "trim-west-first · instance 2", "trim-west · instance 3"];
    assert.deepEqual([0, 30, 60].map(pick), all);

    const camera = new THREE.PerspectiveCamera(30, 1, .1, 20);
    camera.position.set(30, 0, 0);
    camera.updateMatrixWorld(true);
    geometry.beginFrame(camera);
    assert.equal(pooled.visible, false, "only the displayed placement is submitted");
    assert.deepEqual(once(submitted(root, () => true)), ["30,0,-5"]);
    assert.deepEqual([0, 30, 60].map(pick), [undefined, all[1], undefined]);
    camera.position.x = 60;
    camera.updateMatrixWorld(true);
    geometry.beginFrame(camera);
    assert.deepEqual(once(submitted(root, () => true)), ["60,0,-5"]);
    assert.deepEqual([0, 30, 60].map(pick), [undefined, undefined, all[2]]);
    geometry.shadowFrame(camera);
    assert.equal(pooled.visible, false);
    assert.equal(pick(60), undefined, "shadow-only subsets do not make a canonical hit pickable");
    geometry.restoreCanonical();
    assert.deepEqual([0, 30, 60].map(pick), all);
  } finally {
    geometry.dispose();
  }
});
test("published geometry IDs consolidate exact batches and keep a conflicting binding separate", async () => {
  const { geometry, material } = await load();
  const root = new THREE.Group();
  for (let index = 0; index < 64; index++) {
    const mesh = new THREE.InstancedMesh(geometry.clone(), material, 1);
    mesh.userData.meshArtifactId = "shared-artifact";
    mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(index, 0, 0));
    root.add(mesh);
  }
  const different = root.children[63] as THREE.InstancedMesh;
  different.geometry.getAttribute("position").setX(0, .125);
  mergeCityInstances(root);
  const meshes = root.children as THREE.InstancedMesh[];
  assert.deepEqual(meshes.map(mesh => mesh.count), [1, 63]);
  assert.equal(meshes[0], different);
  const matrix = new THREE.Matrix4();
  for (let index = 0; index < 63; index++) {
    meshes[1].getMatrixAt(index, matrix);
    assert.equal(matrix.elements[12], index);
  }
});

test("a nested WebGPU scene pass reports its actual draws even when it resets the render-object hook", () => {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), otherCamera = new THREE.PerspectiveCamera();
  const object = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  const submission = { object, geometry: object.geometry, material: object.material, scene, camera };
  const info = { render: { drawCalls: 0 } };
  class Backend {
    draw(_submission: typeof submission, counters: typeof info) { counters.render.drawCalls++; }
  }
  const backend = new Backend();
  const originalDraw = backend.draw;
  const host = () => {};
  let passHook: typeof host | null = host;
  const renderer = { backend, info, getRenderObjectFunction: () => passHook,
    setRenderObjectFunction: (next: typeof passHook) => { passHook = next; } };
  const target = { backend: "webgpu", renderer, scene, camera } as unknown as Parameters<typeof inspectSceneDraws>[0];
  function frame() {
    const saved = renderer.getRenderObjectFunction();
    renderer.setRenderObjectFunction(null);
    try {
      backend.draw(submission, info);
      backend.draw({ ...submission, camera: otherCamera }, info);
      scene.overrideMaterial = object.material;
      backend.draw(submission, info);
    } finally {
      scene.overrideMaterial = null;
      renderer.setRenderObjectFunction(saved);
    }
    backend.draw({ ...submission, scene: new THREE.Scene() }, info);
  }
  const report = inspectSceneDraws(target, frame, 4, "none");
  assert.equal(report.sceneDraws, 1);
  assert.equal(report.surfaceBindings.materials, 1);
  assert.throws(() => inspectSceneDraws(target, () => { frame(); throw Error("aborted frame"); }, 4, "none"), /aborted frame/);
  assert.equal(renderer.getRenderObjectFunction(), host);
  assert.equal(backend.draw, originalDraw);
  assert.equal(Object.hasOwn(backend, "draw"), false);
});

test("draw diagnostics separate repeated placements, material compatibility and hardware instances", async () => {
  const { geometry, material } = await load();
  const diagnostics = drawDiagnostics();
  for (let index = 0; index < 8; index++) {
    const mesh = new THREE.Mesh(index < 4 ? geometry : geometry.clone(), material);
    mesh.userData.meshArtifactId = "shared-artifact";
    mesh.name = "window catch";
    diagnostics.record(mesh, mesh.geometry, material, 2);
  }
  const batch = new THREE.InstancedMesh(geometry, material, 50);
  diagnostics.record(batch, geometry, material, 1);
  const report = diagnostics.report(225, 180);
  assert.deepEqual([report.sceneDraws, report.instancedDraws, report.instances], [17, 1, 50]);
  assert.deepEqual(report.repeatedMeshes, [{ label: "window catch", placements: 8, draws: 16, instancedBatches: 0, largestCompatibleGroup: 4 }]);
  assert.equal(report.warnings.length, 2);
  assert.equal(diagnostics.report(225, "none").warnings.length, 1);
});

test("viewport counts material changes and the first observed difference between repeated surfaces", () => {
  const geometry = new THREE.PlaneGeometry(), atlas = new THREE.Texture(), separate = new THREE.Texture();
  const base = new THREE.MeshStandardMaterial({ map: atlas });
  const glossy = base.clone(), printed = base.clone();
  glossy.roughness = 0.2;
  printed.map = separate;
  const diagnostics = drawDiagnostics();
  for (const material of [base, glossy, printed, printed]) {
    diagnostics.record(new THREE.Mesh(geometry, material), geometry, material, 1);
  }
  const submitted = diagnostics.report(4, "none");
  assert.deepEqual(submitted.mapCountsByRole, { map: 2 });
  assert.deepEqual(submitted.submittedSurfaces.map(m => m.mappedRoles), [["map"], ["map"], ["map"]]);
  assert.deepEqual(submitted.surfaceBindings, {
    materials: 3, baseColorMaps: 2, materialChanges: 2, baseColorMapChanges: 1,
    repeatedPairDifferences: { "surface factors": 1, "base-color map": 1, "same geometry and material": 1 },
  });
  const edge = base.clone();
  edge.userData.materialSpec = { live: [{ id: "edgeGlint", version: 1, stage: "shading-normal",
    arguments: { mask: { texture: 3, scale: 0.5, offset: 0, channel: 1 } } }] };
  const masks = drawDiagnostics();
  for (const material of [base, edge]) masks.record(new THREE.Mesh(geometry, material), geometry, material, 1);
  assert.deepEqual(masks.report(2, "none").surfaceBindings.repeatedPairDifferences, { "authored edge mask": 1 });
  edge.dispose();
  for (const resource of [geometry, atlas, separate, base, glossy, printed]) resource.dispose();
});

test("a tinted batch selects LOD per instance and subset colours follow subset matrices", async () => {
  for (const lodMergeTriangles of [-1, undefined]) {
    const { root, geometry } = await load();
    const levels = [geometry, ...reducedLevels(geometry)], expected = authoredTints();
    mergeCityInstances(root);
    const part = (mesh: THREE.InstancedMesh) => levels.includes(mesh.geometry);
    const sources = root.children.filter(mesh => mesh instanceof THREE.InstancedMesh && part(mesh)) as THREE.InstancedMesh[];
    const visibility = new CityVisibility(root, true, new Map<THREE.BufferGeometry, CityLodLevels>([[geometry, levels.slice(1)]]), { lodMergeTriangles });
    const camera = new THREE.PerspectiveCamera(60, 1, .1, 200);
    // The camera first sees every placement, then stands past the first two rows and sees only the last.
    for (const [z, seen] of [[0, [...expected.keys()]], [-45, [...expected.keys()].filter(at => Number(at.split(",")[2]) < -45)]] as const) {
      camera.position.z = z;
      camera.updateMatrixWorld(true);
      visibility.frame(camera);
      const instances = submitted(root, part);
      assertTints(instances, expected, `camera at ${z}`);
      assert.deepEqual(once(instances), [...seen].sort(), "each placement in view is drawn exactly once");
      for (const { at, draw } of instances) {
        const depth = z - Number(at.split(",")[2]);
        // At this FOV and resolution the rows are well inside their projected-error bands.
        const selected = depth >= 60 ? 2 : depth >= 30 ? 1 : 0;
        if (lodMergeTriangles === -1) assert.equal(draw.geometry, levels[selected], `the placement at ${at} draws its own level from ${z}`);
        else assert.ok(triangles(draw.geometry) >= triangles(levels[selected]), "band merging never draws less detail than was selected");
      }
      const tintedLevels = new Set(instances.filter(instance => instance.tint).map(instance => instance.draw.geometry));
      if (lodMergeTriangles === -1 && z === 0) assert.equal(tintedLevels.size, 3, "one tinted batch draws three levels at once");
      for (const draw of new Set(instances.map(instance => instance.draw))) {
        const tint = draw.instanceColor;
        if (tint && !sources.includes(draw)) assert.ok(tint.version > 0, "a rewritten subset uploads its tints");
      }
      visibility.restore();
      assert.deepEqual(root.children.filter(mesh => mesh.visible && mesh instanceof THREE.InstancedMesh && part(mesh)), sources);
    }
    visibility.dispose();
  }
});

test("a light's caster subset of a tinted batch keeps each kept instance's colour", async () => {
  const { root, geometry } = await load();
  mergeCityInstances(root);
  root.traverse(object => { object.castShadow = true; });
  const visibility = new CityVisibility(root);
  // A light looking along -Z from the far end covers only the placements beyond it.
  const light = new THREE.PerspectiveCamera(60, 1, .1, 100);
  light.position.z = -40;
  visibility.shadowFrame(light);
  const casters = submitted(root, mesh => mesh.geometry === geometry && mesh.castShadow);
  const expected = authoredTints();
  assertTints(casters, expected, "shadow subset");
  assert.deepEqual(once(casters), [...expected.keys()].filter(at => Number(at.split(",")[2]) < -40).sort());
  assert.ok(casters.every(({ draw }) => draw.geometry === geometry), "casters keep full detail");
  visibility.dispose();
});

/** The part with enough triangles for the spatial splitter, and reduced levels of the same streams. */
async function clusteredParts() {
  const loaded = await load();
  const { root, geometry } = loaded;
  const indices = Array.from(geometry.index!.array);
  geometry.setIndex(Array.from({ length: 3001 }, () => indices).flat());
  const level = (errorMeters: number) => {
    const reduced = new THREE.BufferGeometry().setIndex(geometry.index);
    reduced.userData.cityLodErrorMeters = errorMeters;
    for (const [name, attribute] of Object.entries(geometry.attributes)) reduced.setAttribute(name, attribute);
    return reduced;
  };
  const lods = new Map<THREE.BufferGeometry, CityLodLevels>([[geometry, [level(.038), level(.084)]]]);
  mergeCityInstances(root);
  const pairs = clusterCityGeometry(root, lods);
  const pieces = root.children.filter((mesh): mesh is THREE.InstancedMesh => mesh instanceof THREE.InstancedMesh && pairs.has(mesh));
  return { ...loaded, lods, pairs, pieces, part: (mesh: THREE.InstancedMesh) => mesh.geometry.getAttribute("position") === geometry.getAttribute("position") };
}

test("spatial clusters of a tinted batch keep its colours and join only with equal colours", async () => {
  for (const wideClusters of [false, true]) for (const change of ["none", "one tint differs", "one piece untinted"] as const) {
    const { root, lods, pairs, pieces, part } = await clusteredParts();
    const expected = authoredTints();
    assert.equal(pieces.length, 4, "the tinted and the untinted batch each split in two");
    assertTints(submitted(root, mesh => pieces.includes(mesh)), expected, "cluster pieces");
    const tintedPieces = pieces.filter(piece => piece.instanceColor);
    assert.equal(tintedPieces.length, 2);
    // The second placement's green channel, in one half only.
    const changed = place(defaultParts[0].translations[1]);
    if (change === "one tint differs") tintedPieces[1].instanceColor!.array[4] = .5;
    if (change === "one piece untinted") tintedPieces[1].instanceColor = null;
    const visibility = new CityVisibility(root, true, lods, { coalesceClusters: true, clusterPairs: pairs, wideClusters, lodMergeTriangles: -1 });
    const camera = new THREE.PerspectiveCamera(60, 1, .1, 200);
    visibility.frame(camera);
    const draws = [...new Set(submitted(root, part).map(instance => instance.draw))];
    const joined = draws.filter(draw => !pairs.has(draw) && triangles(draw.geometry) === 2 * 3001 * 2);
    const untinted = joined.filter(draw => !draw.instanceColor), tinted = joined.filter(draw => draw.instanceColor);
    assert.ok(untinted.length > 0, "the untinted halves join into one draw for a level");
    if (change === "none") {
      // The tinted placements stand in three distance bands and the untinted ones in two.
      assert.deepEqual([tinted.length, untinted.length], [3, 2], "the halves of every level join, tinted as untinted");
      assert.deepEqual(draws.filter(draw => !joined.includes(draw)), [], "no half is drawn on its own");
      assertTints(submitted(root, mesh => tinted.includes(mesh)), expected, "joined cluster draw");
      for (const draw of tinted) assert.equal(draw.instanceColor!.count >= draw.count, true);
      assertTints(submitted(root, part), expected, "every cluster draw");
    } else if (change === "one piece untinted") assert.equal(tinted.length, 0, "a tinted half never joins an untinted one");
    else {
      // Only the level that draws the changed placement has halves that disagree.
      const halves = submitted(root, part).filter(instance => instance.at === changed).map(instance => instance.draw);
      assert.equal(halves.length, 2, "the placement whose halves disagree is drawn as two halves");
      assert.ok(halves.every(draw => triangles(draw.geometry) === 3001 * 2));
      assert.notDeepEqual(submitted(root, mesh => mesh === halves[0]).find(instance => instance.at === changed)!.tint,
        submitted(root, mesh => mesh === halves[1]).find(instance => instance.at === changed)!.tint);
      assert.deepEqual([tinted.length, untinted.length], [2, 2], "the other two tinted levels still join");
    }
    visibility.dispose();
    assert.ok(tintedPieces[0].instanceColor, "disposing a joined draw leaves its source's tints in place");
  }
});

test("a distant hardware draw of a tinted batch carries the tints of the placements it kept", async () => {
  const { root, geometry, material } = await load();
  material.userData.worldSpecSurface = { family: "Building atlases", surface: "Mixed surfaces with metal", recipe: "weathered-steel" };
  mergeCityInstances(root);
  const source = root.children.find(mesh => mesh instanceof THREE.InstancedMesh && mesh.geometry === geometry && mesh.instanceColor) as THREE.InstancedMesh;
  const reduced = geometry.clone();
  reduced.userData.cityLodErrorMeters = .4;
  const cells = [source.clone(), source.clone()];
  root.add(...cells);
  const far = new CityFarHardware();
  far.register(source, cells, [reduced, reduced]);
  source.removeFromParent();
  const visibility = new CityVisibility(root, true, new Map([[geometry, [reduced, reduced]]]), { farHardware: far });
  visibility.frame(new THREE.PerspectiveCamera(70, 1.78, .1, 300), 1080);
  const farDraws = submitted(root, mesh => mesh.geometry === reduced && !cells.includes(mesh));
  assert.ok(farDraws.length > 0, "distant placements share a far draw");
  assert.ok(farDraws.length < source.count, "near placements stay in their cells");
  assertTints(farDraws, authoredTints(), "far hardware");
  once(farDraws);
  visibility.dispose();
});

test("an instanced, untinted pane is still batched in the distance and left out beyond the glazing range", async () => {
  const { root, batch } = await load();
  const panes = defaultPanes.map(pane => batch(pane.node));
  for (const pane of panes) assert.equal(pane.instanceColor, null, "blended prototype primitives carry no tint");
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 500);
  camera.updateMatrixWorld(true);
  const distant = new DistantGlazingDraws(root);
  distant.frame(camera, 1080, 1080);
  const count = panes.reduce((sum, pane) => sum + pane.count, 0);
  assert.equal(distant.stats.farPlacements, count, "every distant pane joins the shared draw");
  assert.equal(distant.stats.savedDraws, panes.length - 1);
  assert.ok(panes.every(pane => !pane.visible));
  const shared = submitted(root, mesh => mesh.material === panes[0].material);
  assert.deepEqual(once(shared), defaultPanes.flatMap(pane => pane.translations.map(place)).sort());
  // A tinted pane keeps its own draw: one shared draw could not carry its instances' colours.
  distant.dispose();
  panes[0].setColorAt(0, new THREE.Color(1, 0, 0));
  const withTint = new DistantGlazingDraws(root);
  withTint.frame(camera, 1080, 1080);
  assert.ok(panes[0].visible, "a tinted pane stays on its own draw");
  withTint.dispose();
  panes[0].instanceColor = null;

  // Range: the camera stands 2 m in front of the first pane. The next pane of its batch is 2.5 m away.
  const range = new GlazingRange(root, 2.2);
  camera.position.set(-2, 4.25, -78);
  camera.updateMatrixWorld(true);
  range.frame(camera);
  const kept = submitted(root, mesh => mesh.material === panes[0].material);
  assert.deepEqual(once(kept), [place(defaultPanes[0].translations[0])], "only the pane within range is drawn, as a subset of its batch");
  range.dispose();
  assert.ok(panes.every(pane => pane.visible));
});

test("texture residency measures every placement of a tinted batch", async () => {
  const { root, material } = await load();
  const low = new THREE.Texture(), high = new THREE.Texture();
  material.map = low;
  const residency = new CityTextureResidency(root, surface => surface === material ? [{ slot: "map", low, loadHigh: async () => high }] : []);
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, .1, 500);
  // 300 m away nothing is near. Beside the farthest tinted placement, its material is.
  camera.position.set(0, 0, 300);
  camera.updateMatrixWorld(true);
  residency.frame(camera, 1080);
  await residency.settle();
  assert.equal(material.map, low);
  camera.position.set(7, 0, -58);
  camera.updateMatrixWorld(true);
  residency.frame(camera, 1080);
  await residency.settle();
  assert.equal(material.map, high, "the last instance of the tinted batch brings its material near");
  residency.dispose();
});

/** A sidecar giving the part two reduced levels with error records, as a published pack does. */
/** The published path as `attachWorldSpecScene` runs it: bind the materials, then build the camera selection. */
async function publishedParts(renderer: THREE.WebGLRenderer, withholdTinted = false) {
  const gltf = await createRenderGltfLoader().parseAsync(tintedPartsGlb(defaultParts, defaultPanes), "") as GLTF;
  const position = (gltf.scene.getObjectByName(defaultParts[0].node) as THREE.Mesh).geometry.getAttribute("position");
  const scene = new THREE.Scene(), sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(2, 30, -20);
  sun.target.position.set(2, 0, -30);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 40, bottom: -40, near: 1, far: 80 });
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun, sun.target, gltf.scene);
  scene.updateMatrixWorld(true);
  const diagnostics = resolveRenderDiagnostics();
  const caster = new THREE.MeshDepthMaterial();
  assert.equal(await bindWorldSpecScene(gltf, { renderer, sun, caster, isCurrent: () => true, diagnostics }), true);
  // A control can keep the tinted batches out of the selection, and so out of the preparation.
  const withheld: THREE.InstancedMesh[] = [];
  if (withholdTinted) {
    gltf.scene.traverse(object => { if (object instanceof THREE.InstancedMesh && object.instanceColor) withheld.push(object); });
    for (const mesh of withheld) mesh.removeFromParent();
  }
  const geometry = await publishedCityGeometry(gltf, renderer, diagnostics, { lodBandMergeTriangles: -1 });
  /** The part's draws, whichever level, subset or joined draw submits them. */
  const part = (mesh: THREE.InstancedMesh) => mesh.geometry.getAttribute("position") === position;
  return { gltf, scene, sun, geometry, caster, withheld, part };
}

test("after first-frame preparation, tinted batches link no program in the shadow pass or the colour pass", async t => {
  for (const prepareTinted of [true, false]) {
    const { renderer, stats } = recordingRenderer();
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // The control prepares the same scene without its tinted batches, as if their variants were not covered.
    const { gltf, scene, sun, geometry, caster, withheld } = await publishedParts(renderer, !prepareTinted);
    const camera = new THREE.PerspectiveCamera(60, 1, .1, 200);
    scene.add(camera);
    camera.updateMatrixWorld(true);
    assert.equal(withheld.length > 0, !prepareTinted);
    // Shadow casters are read canonical, the colour submission with the camera's selection applied.
    geometry.restoreCanonical();
    const shadows = shadowDepthStage(renderer, scene);
    geometry.prepareView(camera);
    const sides = new GlazingSides();
    const prepared = await prepareFirstColor(renderer, scene, camera, null, undefined, undefined,
      { variants: glazingSideStage(gltf.scene, sides), shadowCasters: shadows.stage });
    geometry.finishView();
    assert.ok(prepared && prepared.programs > 0);
    for (const mesh of withheld) gltf.scene.add(mesh);
    const linkedBefore = stats.linked;
    const known = new Set(renderer.info.programs);

    // What each pass submits, and with which material.
    const depthDraws: THREE.InstancedMesh[] = [], colourDraws: THREE.InstancedMesh[] = [];
    const direct = renderer.renderBufferDirect.bind(renderer);
    renderer.renderBufferDirect = (view, fog, drawn, material, object, group) => {
      if (object instanceof THREE.InstancedMesh && object.instanceColor)
        ((material as THREE.MeshDepthMaterial).isMeshDepthMaterial ? depthDraws : colourDraws).push(object);
      return direct(view, fog, drawn, material, object, group);
    };
    // The sun's pass draws canonical casters culled to the light. The camera's selection follows.
    geometry.restoreCanonical();
    sun.shadow.updateMatrices(sun);
    geometry.shadowFrame(sun.shadow.camera, camera);
    sides.render(renderer, () => renderer.render(scene, camera));
    assert.ok(depthDraws.length > 0, "the shadow pass draws the tinted batch");
    assert.ok(depthDraws.every(mesh => mesh.count > 0 && mesh.castShadow));
    renderer.shadowMap.autoUpdate = false;
    depthDraws.length = colourDraws.length = 0;
    for (const z of [0, -20, -45]) {
      camera.position.z = z;
      camera.updateMatrixWorld(true);
      geometry.beginFrame(camera);
      sides.render(renderer, () => renderer.render(scene, camera));
      geometry.finishView();
    }
    assert.equal(depthDraws.length, 0);
    assert.ok(colourDraws.length > 0, "the colour pass draws the tinted batch");
    const firstFrames = stats.linked - linkedBefore;
    const late = (renderer.info.programs ?? []).filter(program => !known.has(program)).map(program => program.cacheKey.split(",")[0]);
    if (prepareTinted) {
      assert.equal(firstFrames, 0, "every program the tinted batches draw with was prepared");
    } else {
      // Three names a program's shader first in its key.
      assert.deepEqual(late.sort(), ["depth", "physical"], "the unprepared control links the tinted depth and colour programs while drawing");
      assert.equal(firstFrames, 2);
    }
    geometry.dispose();
    sides.dispose();
    for (const material of shadows.materials) material.dispose();
    caster.dispose();
    renderer.dispose();
  }
});

test("the published path draws each tinted instance with its own colour", async () => {
  const { renderer } = recordingRenderer();
  const { gltf, geometry, part } = await publishedParts(renderer);
  const expected = authoredTints();
  const camera = new THREE.PerspectiveCamera(60, 1, .1, 200);
  camera.updateMatrixWorld(true);
  geometry.beginFrame(camera);
  const instances = submitted(gltf.scene, part);
  assertTints(instances, expected, "published");
  assert.deepEqual(once(instances), [...expected.keys()].sort());
  for (const instance of instances) assert.equal(triangles(instance.draw.geometry), 4);
  geometry.dispose();
  renderer.dispose();
});

test("the role material changes only its tinted instanced program", async () => {
  const { renderer } = recordingRenderer();
  const { gltf, geometry } = await publishedParts(renderer);
  const materials = new Set<THREE.Material>();
  gltf.scene.traverse(object => { if (object instanceof THREE.Mesh) materials.add(object.material); });
  const stock = new THREE.MeshStandardMaterial();
  for (const material of materials) {
    const roles = material.name === "parts";
    assert.equal(/instance-roles/.test(material.customProgramCacheKey()), roles, `${material.name} ${roles ? "reads" : "does not read"} roles`);
  }
  // The same binding of a pack whose part has no role attribute leaves the material's key as it was.
  geometry.dispose();
  const plain = await createRenderGltfLoader().parseAsync(tintedPartsGlb(defaultParts, defaultPanes, { roles: false }), "") as GLTF;
  const sun = new THREE.DirectionalLight();
  await bindWorldSpecScene(plain, { renderer, sun, caster: new THREE.MeshDepthMaterial(), isCurrent: () => true, diagnostics: resolveRenderDiagnostics() });
  plain.scene.traverse(object => {
    if (object instanceof THREE.Mesh) assert.equal(/instance-roles/.test(object.material.customProgramCacheKey()), false);
  });

  // The addition is confined to the tinted instanced variant of the vertex stage.
  const shader = { vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader, uniforms: {} };
  applyInstanceRoles(stock);
  stock.onBeforeCompile(shader as never, renderer);
  assert.equal(shader.fragmentShader, THREE.ShaderLib.standard.fragmentShader);
  const lines = (source: string) => source.split("\n").map(line => line.trim()).filter(Boolean);
  const stockLines = lines(THREE.ShaderLib.standard.vertexShader);
  let guarded = 0;
  for (const line of lines(shader.vertexShader)) {
    if (line.startsWith("#ifdef USE_INSTANCING_COLOR")) guarded++;
    else if (line.startsWith("#endif")) guarded = Math.max(0, guarded - 1);
    else if (!stockLines.includes(line)) assert.ok(guarded > 0, `"${line}" is compiled only with instance colours`);
  }
  assert.deepEqual(lines(shader.vertexShader).filter(line => stockLines.includes(line) && !/^#(ifdef USE_INSTANCING_COLOR|endif)/.test(line)),
    stockLines.filter(line => !/^#(ifdef USE_INSTANCING_COLOR|endif)/.test(line)), "the stock vertex stage is kept whole and in order");
  assert.ok(shader.vertexShader.includes("#include <color_vertex>"), "Three's own chunk still applies the colour");
  renderer.dispose();
});
