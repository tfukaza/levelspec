import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { MeshStandardNodeMaterial } from "three/webgpu";
import { validatePacket, type SceneMaterial, type ScenePacket } from "../../browser/model/packet.ts";
import { GLTF_FILTER, GLTF_WRAP, type TextureSampler } from "../../browser/model/texture-samplers.ts";
import { configurePacketMaterial, PacketMaterialLods } from "../../browser/renderer/packet-material-lods.ts";
import { PacketLods } from "../../browser/renderer/packet-lods.ts";
import { TexturePool } from "../../browser/renderer/textures.ts";

function material(id = "near"): SceneMaterial {
  return { id, color: "#a0b0c0", repeat: 1, roughness: .7, metalness: .2, emissive: null, emissiveStrength: null,
    texture: null, normalTexture: null, normalScale: null, metallicRoughnessTexture: null,
    heightTexture: null, heightScale: null, heightOffset: null, opacity: null, alphaCutoff: null };
}
function packet(): ScenePacket {
  const m = material(); m.lods = [{ screenCoverage: .2, material: material("far") }];
  return { manifest: { schemaVersion: 1, revision: 1, success: true, id: "material-lod", name: "material-lod",
    units: "meters", axes: "right-handed-z-up", geometryValidation: "not-run", navigationValidation: "not-run", diagnostics: [],
    materials: [m], assets: [], assetByteCount: 0, meshes: [], colliders: [], vertexCount: 0, indexCount: 0 },
    positions: new Float32Array(), normals: new Float32Array(), colors: new Float32Array(), uvs: new Float32Array(),
    indices: new Uint32Array(), assets: new Uint8Array() };
}
function view(z: number) {
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, .1, 1000); camera.position.z = z; camera.updateMatrixWorld(); return camera;
}

test("packet material ceilings share resized pixels, preserve exact shader inputs, and restore source detail", async () => {
  const originalBitmap = globalThis.ImageBitmap, originalDecode = globalThis.createImageBitmap;
  class Bitmap {
    closed = false;
    constructor(readonly width: number, readonly height: number) {}
    close() { this.closed = true; }
  }
  const decoded = new Bitmap(256, 128);
  const resized: Bitmap[] = [];
  Object.assign(globalThis, { ImageBitmap: Bitmap,
    createImageBitmap: async (image: Blob | Bitmap, options: ImageBitmapOptions) => {
      if (image instanceof Blob) return decoded;
      const result = new Bitmap(options.resizeWidth!, options.resizeHeight!);
      resized.push(result);
      return result;
    } });
  const pool = new TexturePool({ capabilities: { getMaxAnisotropy: () => 8 } } as THREE.WebGLRenderer);
  const leases = new Set<string>(), bytes = new Uint8Array([0]);
  try {
    await pool.setDensity(.5);
    const [color, normal, table] = await Promise.all([
      pool.acquire("fixture", bytes, "image/png", true, leases),
      pool.acquire("fixture", bytes, "image/png", false, leases),
      pool.acquire("fixture", bytes, "image/png", false, leases, undefined, true),
    ]);
    assert.deepEqual([color.image.width, normal.image.height, table.image.width], [128, 64, 256]);
    assert.equal(color.source, normal.source);
    assert.equal(resized.length, 1);
    await pool.setDensity(.25);
    assert.equal(color.image.width, 64);
    assert.equal(resized[0].closed, true);
    await pool.setDensity(1);
    assert.equal(color.image, decoded);
    assert.equal(normal.source, table.source);
    assert.equal(resized[1].closed, true);
    assert.equal(decoded.closed, false);
  } finally {
    pool.dispose();
    Object.assign(globalThis, { ImageBitmap: originalBitmap, createImageBitmap: originalDecode });
  }
});

test("preview filtering updates resident and newly decoded mipmaps and restores the Medium sampler", async () => {
  const old = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ close() {} }) as ImageBitmap;
  const pool = new TexturePool({ capabilities: { getMaxAnisotropy: () => 8 } } as THREE.WebGLRenderer);
  const leases = new Set<string>(), bytes = new Uint8Array([0]);
  try {
    const resident = await pool.acquire("resident", bytes, "image/png", true, leases);
    assert.equal(resident.anisotropy, 1);
    pool.setAnisotropy(16);
    const incoming = await pool.acquire("incoming", bytes, "image/png", false, leases);
    assert.deepEqual([resident.anisotropy, incoming.anisotropy], [8, 8]);
    pool.setAnisotropy();
    await Promise.resolve();
    assert.deepEqual([resident.anisotropy, incoming.anisotropy], [1, 1]);
    pool.release(leases);
    await Promise.resolve();
    assert.equal(resident.version, 0);
  } finally {
    pool.dispose();
    if (old) globalThis.createImageBitmap = old;
    else Reflect.deleteProperty(globalThis, "createImageBitmap");
  }
});

test("sampler and color views share decoded pixels across scene leases and recover after failed decoding", async () => {
  const old = globalThis.createImageBitmap;
  let decodes = 0, closes = 0, fail = false;
  globalThis.createImageBitmap = async () => {
    decodes++;
    if (fail) throw new Error("Invalid image");
    return { close: () => { closes++; } } as ImageBitmap;
  };
  const pool = new TexturePool({ capabilities: { getMaxAnisotropy: () => 8 } } as THREE.WebGLRenderer);
  const first = new Set<string>(), second = new Set<string>(), bytes = new Uint8Array([0]);
  const sampler = { wrapS: GLTF_WRAP.clampToEdge, wrapT: GLTF_WRAP.mirroredRepeat, minFilter: GLTF_FILTER.nearest, magFilter: GLTF_FILTER.nearest };
  try {
    pool.setAnisotropy(8);
    const [repeat, clamp, data] = await Promise.all([
      pool.acquire("image", bytes, "image/png", true, first),
      pool.acquire("image", bytes, "image/png", true, first, sampler),
      pool.acquire("image", bytes, "image/png", false, second, sampler),
    ]);
    assert.equal(decodes, 1);
    assert.equal(repeat.source, clamp.source);
    assert.equal(clamp.source, data.source);
    assert.notEqual(repeat, clamp);
    assert.notEqual(clamp, data);
    assert.deepEqual([repeat.wrapS, repeat.wrapT, repeat.magFilter, repeat.minFilter, repeat.generateMipmaps, repeat.anisotropy],
      [THREE.RepeatWrapping, THREE.RepeatWrapping, THREE.LinearFilter, THREE.LinearMipmapLinearFilter, true, 8]);
    assert.deepEqual([clamp.wrapS, clamp.wrapT, clamp.magFilter, clamp.minFilter, clamp.generateMipmaps, clamp.anisotropy],
      [THREE.ClampToEdgeWrapping, THREE.MirroredRepeatWrapping, THREE.NearestFilter, THREE.NearestFilter, false, 1]);
    assert.deepEqual([clamp.colorSpace, data.colorSpace], [THREE.SRGBColorSpace, THREE.NoColorSpace]);
    assert.equal(await pool.acquire("image", bytes, "image/png", true, second, { ...sampler }), clamp);
    pool.release(first);
    await Promise.resolve();
    assert.equal(repeat.version, 0);
    assert.ok(clamp.version > 0);
    assert.equal(closes, 0);
    pool.release(second);
    await new Promise<void>(done => setImmediate(done));
    assert.equal(closes, 1);

    fail = true;
    await assert.rejects(pool.acquire("image", bytes, "image/png", true, first), /Invalid image/);
    assert.equal(first.size, 0);
    fail = false;
    await pool.acquire("image", bytes, "image/png", true, first);
    pool.release(first);
    await new Promise<void>(done => setImmediate(done));
    assert.equal(decodes, 3);
    assert.equal(closes, 2);
  } finally {
    pool.dispose();
    if (old) globalThis.createImageBitmap = old;
    else Reflect.deleteProperty(globalThis, "createImageBitmap");
  }
});

test("packet validation checks every flat authored material alternative before texture allocation", () => {
  const withImage = () => {
    const p = packet();
    p.manifest.assets.push({ id: "image", mime: "image/png", byteStart: 0, byteLength: 1 });
    p.manifest.assetByteCount = 1;
    p.assets = new Uint8Array(1);
    const far = p.manifest.materials[0].lods![0].material;
    far.texture = far.normalTexture = far.metallicRoughnessTexture = "image";
    return p;
  };
  const valid = withImage();
  valid.manifest.materials[0].lods![0].material.textureSamplers = { baseColor: { wrapS: GLTF_WRAP.clampToEdge }, normal: { minFilter: GLTF_FILTER.nearestMipmapNearest } };
  assert.equal(validatePacket(valid).manifest.materials[0].lods?.length, 1);
  const changes: Array<(m: SceneMaterial) => void> = [
    m => { m.lods![0].screenCoverage = 0; }, m => { m.lods![0].screenCoverage = 1; },
    m => { m.lods![0].screenCoverage = NaN; }, m => { m.lods!.push({ screenCoverage: .3, material: material("third") }); },
    m => { m.lods![0].material.id = m.id; }, m => { m.lods![0].material.id = ""; },
    m => { m.lods![0].material.lods = [{ screenCoverage: .1, material: material("nested") }]; },
    m => { m.lods![0].material.texture = "missing-image"; },
    m => { m.lods![0].material.roughness = 2; },
    m => { m.lods![0].material.textureSamplers = { baseColor: { magFilter: 9987 } } as never; },
    m => { m.lods![0].material.textureSamplers = { metallicRoughness: { wrapS: 1001 } } as never; },
    m => { m.lods![0].material.textureSamplers = { height: { wrapT: 10497 } } as never; },
    m => { m.lods![0].material.textureSamplers = { emissive: { wrapT: GLTF_WRAP.repeat } }; },
    m => { m.lods![0].material.program = { version: 99 } as never; },
    m => { m.lods = Array.from({ length: 17 }, (_, i) => ({ screenCoverage: .5 ** (i + 1), material: material("far" + i) })); },
  ];
  for (const change of changes) {
    const p = withImage(); change(p.manifest.materials[0]);
    assert.throws(() => validatePacket(p), /material/i, change.toString());
  }
  const maximum = packet(); maximum.manifest.materials[0].lods = Array.from({ length: 16 }, (_, i) => ({ screenCoverage: .5 ** (i + 1), material: material("far" + i) }));
  assert.doesNotThrow(() => validatePacket(maximum));
});

test("original and alternate packet looks share the exact map, alpha, live-operation and normal binding path", async () => {
  const definition = material(), textures = new Map(["color", "normal", "mr", "ao", "emission"].map(id => [id, new THREE.Texture()]));
  Object.assign(definition, { texture: "color", normalTexture: "normal", metallicRoughnessTexture: "mr",
    occlusionTexture: "ao", emissiveTexture: "emission", normalScale: .4, alphaMode: "MASK", alphaCutoff: .3,
    castsShadow: false, outline: false,
    doubleSided: false, occlusionStrength: .7, emissiveStrength: 2, baseColorFactor: [.2, .4, .6],
    live: [{ id: "future-unknown-effect", version: 1, stage: "surface", requires: [], arguments: {} }] });
  const clamp = { wrapS: GLTF_WRAP.clampToEdge }, nearest = { minFilter: GLTF_FILTER.nearest };
  definition.textureSamplers = { baseColor: clamp, metallicRoughness: nearest };
  const requests: [string | null, boolean, TextureSampler | undefined][] = [];
  const context = { batch: false, visible: true, wireframe: false,
    async texture(id: string | null, color: boolean, sampler?: TextureSampler) { requests.push([id, color, sampler]); return id === null ? null : textures.get(id)!; },
    lookup: (id: string) => textures.get(id) };
  const near = new THREE.MeshStandardMaterial(), far = new THREE.MeshStandardMaterial();
  await configurePacketMaterial(near, definition, context);
  await configurePacketMaterial(far, definition, context);
  // Both looks hand the WebGPU look the same authored operations, unknown ones included: its reader decides what draws.
  assert.equal(near.userData.liveSource.operations, far.userData.liveSource.operations);
  assert.deepEqual(near.userData.materialSpec.live, [], "only the foliage crown's light ramp stays on the WebGL material");
  for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap"] as const) assert.equal(near[key], far[key]);
  assert.equal(far.map, textures.get("color")); assert.equal(far.roughnessMap, far.metalnessMap);
  assert.deepEqual(far.normalScale.toArray(), [.4, .4]); assert.deepEqual(far.color.toArray(), [.2, .4, .6]);
  assert.equal(far.alphaTest, .3); assert.equal(far.transparent, false); assert.equal(far.side, THREE.FrontSide);
  assert.equal(far.aoMapIntensity, .7); assert.equal(far.emissiveIntensity, 2); assert.equal(far.vertexColors, true);
  for (const look of [near, far]) assert.deepEqual([look.userData.materialSpec.castsShadow, look.userData.materialSpec.outline], [false, false]);
  assert.deepEqual(requests.slice(0, 5), [["color", true, clamp], ["normal", false, undefined], ["mr", false, nearest],
    ["emission", true, undefined], ["ao", false, undefined]]);
  near.dispose(); far.dispose(); textures.forEach(texture => texture.dispose());
});

test("packet materials select per mesh with resolution-aware hysteresis and retain edited near look", () => {
  const geometry = new THREE.PlaneGeometry(2, 2), near = new THREE.MeshStandardMaterial(), far = new THREE.MeshStandardMaterial();
  const a = new THREE.Mesh(geometry, near), b = new THREE.Mesh(geometry, near); b.position.z = -40;
  const lod = new PacketMaterialLods([a, b].map(mesh => ({ mesh, levels: [far], screenCoverage: [.2] })));
  const camera = view(2);
  try {
    lod.frame(camera, 1080, false); assert.equal(a.material, near); assert.equal(b.material, far);
    camera.position.z = 20; lod.frame(camera, 1080, false); assert.equal(a.material, far);
    camera.position.z = 8; lod.frame(camera, 1080, false); assert.equal(a.material, far, "hysteresis retains prior distant selection");
    camera.position.z = 5; lod.frame(camera, 1080, false); assert.equal(a.material, near);
    camera.position.z = 20; lod.frame(camera, 4320, false); assert.equal(a.material, near);
    lod.frame(camera, 1080, false); assert.equal(a.material, far);
    lod.frame(camera, 1080, true); assert.equal(a.material, near); assert.equal(b.material, near);
    const edited = new THREE.MeshStandardMaterial({ color: "#123456" }); a.material = edited;
    lod.frame(camera, 1080, true); assert.equal(a.material, edited, "intentional shader/edit replacement is the current canonical look");
    lod.frame(camera, 1080, false); assert.equal(a.material, far);
    lod.restore(); assert.equal(a.material, edited); edited.dispose();
    const baked = geometry.clone(); a.geometry = baked;
    lod.frame(camera, 1080, false); assert.equal(a.material, edited, "a custom baked UV geometry retains its matching look"); baked.dispose();
  } finally { lod.dispose(); geometry.dispose(); near.dispose(); }
});

test("material-only packet shadows and picking use original sides and preserve source ownership", () => {
  const scene = new THREE.Scene(), root = new THREE.Group(); scene.add(root);
  const geometry = new THREE.PlaneGeometry(2, 2), near = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }), far = new THREE.MeshStandardMaterial();
  const source = new THREE.Mesh(geometry, near); source.castShadow = true; root.add(source);
  let farDisposals = 0, nearDisposals = 0;
  far.addEventListener("dispose", () => farDisposals++); near.addEventListener("dispose", () => nearDisposals++);
  const materials = new PacketMaterialLods([{ mesh: source, levels: [far], screenCoverage: [.2] }]);
  const geometryLods = new PacketLods(scene, root, [], { restoreMaterials: () => materials.restore(),
    frameMaterials: (camera, height, editing) => materials.frame(camera, height, editing) });
  try {
    geometryLods.frame(view(30), 1080, false, 9000); assert.equal(source.material, near);
    geometryLods.frame(view(30), 9000, false, 1080); assert.equal(source.material, far);
    const picker = new THREE.Raycaster(new THREE.Vector3(0,0,-3), new THREE.Vector3(0,0,1));
    assert.ok(picker.intersectObject(source).length); assert.equal(source.material, far);
    const before = scene.children[0] as THREE.Mesh, after = scene.children.at(-1) as THREE.Mesh;
    before.onBeforeShadow({} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    assert.equal(source.material, near); assert.equal(source.castShadow, true);
    after.onBeforeShadow({} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    assert.equal(source.material, far);
    geometryLods.dispose(); materials.dispose(); materials.dispose();
    assert.equal(source.material, near); assert.equal(farDisposals, 1); assert.equal(nearDisposals, 0);
  } finally { geometryLods.dispose(); materials.dispose(); geometry.dispose(); near.dispose(); }
});

test("editable material choices may inherit project metres independently of mesh levels and artistic inputs", () => {
  const source = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  const far = new THREE.MeshStandardMaterial(), near = source.material;
  const lod = new PacketMaterialLods([{ mesh: source, levels: [far] }]);
  const project = { mode: "distance" as const, distances: [0, 10, 30] };
  const scene = packet();
  delete scene.manifest.materials[0].lods![0].screenCoverage;
  assert.doesNotThrow(() => validatePacket(scene));
  try {
    lod.frame(view(5), 1080, false, project);
    assert.equal(source.material, near);
    lod.frame(view(30), 1080, false, project);
    assert.equal(source.material, far);
    lod.frame(view(5), 1080, false, project, 8);
    assert.equal(source.material, far, "the LOD8 cap falls back to this two-level material");
    const marked: (number | "overview")[] = [];
    lod.visitDebugLevels((_mesh, level) => marked.push(level));
    lod.frame(view(5), 1080, true, project, 8);
    assert.equal(source.material, near, "editing restores the canonical authored material");
    lod.visitDebugLevels((_mesh, level) => marked.push(level));
    source.visible = false;
    lod.visitDebugLevels((_mesh, level) => marked.push(level));
    assert.deepEqual(marked, [1, 0], "debug colors use the displayed slot, including an editing pin");
  } finally { lod.dispose(); }
});

test("editable WebGPU binds portable far finishes per placement and keeps custom shader receivers canonical", () => {
  const geometry = new THREE.BoxGeometry();
  const near = new THREE.MeshStandardMaterial(), simple = new THREE.MeshStandardMaterial(), decorated = new THREE.MeshStandardMaterial();
  const nearNode = new MeshStandardNodeMaterial(), farNode = new MeshStandardNodeMaterial();
  const a = new THREE.Mesh(geometry, near), custom = new THREE.Mesh(geometry, near), other = new THREE.Mesh(geometry, near);
  other.position.z = 28;
  const base = new Map([[a, nearNode], [custom, nearNode], [other, nearNode]]);
  const lod = new PacketMaterialLods([
    { mesh: a, levels: [simple, decorated], gpuLevels: [null, farNode] },
    { mesh: custom, levels: [simple, decorated], gpuLevels: [undefined, undefined] },
    { mesh: other, levels: [simple], gpuLevels: [null] }
  ]);
  const project = { mode: "distance" as const, distances: [0, 10, 20] };
  let disposed = 0;
  farNode.addEventListener("dispose", () => disposed++);
  try {
    lod.frame(view(14), 1080, false, project, 0, base);
    assert.equal(a.material, simple);
    assert.equal(lod.gpuBindings(base).has(a), false, "the ordinary PBR alternate must reach the renderer");
    assert.equal(custom.material, near);
    assert.equal(lod.gpuBindings(base).get(custom), nearNode);
    lod.frame(view(30), 1080, false, project, 0, base);
    assert.equal(a.material, decorated);
    assert.equal(lod.gpuBindings(base).get(a), farNode);
    assert.equal(lod.gpuBindings(base).get(other), nearNode);
    const levels = new Map();
    lod.visitDebugLevels((mesh, level) => levels.set(mesh, level));
    assert.deepEqual([levels.get(a), levels.get(custom), levels.get(other)], [2, 0, 0]);
    assert.equal(base.get(a), nearNode, "the authored node map retains its canonical bindings");
    lod.frame(view(2), 1080, false, project, 0, base);
    assert.equal(a.material, near);
    assert.equal(lod.gpuBindings(base).get(a), nearNode);
    lod.dispose(); lod.dispose();
    assert.equal(disposed, 1);
  } finally { lod.dispose(); geometry.dispose(); near.dispose(); nearNode.dispose(); }
});
