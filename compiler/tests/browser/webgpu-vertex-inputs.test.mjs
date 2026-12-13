import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, unlink, rmdir } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  BoxGeometry, BufferAttribute, DataUtils, Float16BufferAttribute, InstancedBufferAttribute, InstancedMesh, InterleavedBuffer, InterleavedBufferAttribute,
  DataTexture, LinearFilter, Mesh, MeshStandardMaterial, MeshStandardNodeMaterial, NodeFrame, PerspectiveCamera, RGFormat, Scene, SRGBColorSpace,
  StorageInstancedBufferAttribute, Texture, TSL, WebGPURenderer,
} from "three/webgpu";
import RenderObject from "three/src/renderers/common/RenderObject.js";
import { packWebGpuAttributes, webGpuAttribute } from "../../adapters/three/src/webgpu/namedAttributes.ts";
import { normalFrameNode } from "../../adapters/three/src/webgpu/normalFrame.ts";
import { foliageWindPatch } from "../../adapters/three/src/webgpu/foliageWind.ts";
import { MaterialSlots } from "../../adapters/three/src/webgpu/materialSlots.ts";
import { publishedMaterialArguments } from "../../adapters/three/src/webgpu/publishedMaterialArguments.ts";
import { libraryPath } from "../../tools/libraries.mjs";
import { buildProject } from "../studio/test-scene/build.mjs";

const limits = { maxVertexBuffers: 8, maxVertexAttributes: 16, maxUniformBufferBindingSize: 65_536 };
const renderer = new WebGPURenderer({ canvas: { width: 1, height: 1 } });
// Generate the same WGSL and vertex descriptor as the backend, before any GPU calls.
renderer.backend.device = { limits, features: new Set() };
renderer._initialized = true;
const camera = new PerspectiveCamera(), scene = new Scene();
const { attribute, float } = TSL;

function layout(object, material, reads = []) {
  if (reads.length) {
    material.colorNode = reads.reduce((sum, input) => sum.add((typeof input === "string" ? attribute(input) : input).x), float(0)).toVec3();
  }
  const builder = renderer.backend.createNodeBuilder(object, renderer);
  Object.assign(builder, { scene, material, camera });
  builder.context.material = material;
  builder.build();
  const renderObject = Object.assign(Object.create(RenderObject.prototype), {
    attributes: null, geometry: object.geometry,
    getNodeBuilderState: () => ({ nodeAttributes: builder.getAttributesArray() }),
  });
  const buffers = renderer.backend.attributeUtils.createShaderVertexBuffers(renderObject);
  return { buffers, bindings: builder.getBindings().flatMap(group => group.bindings) };
}

function count(buffers) {
  return { buffers: buffers.length, attributes: buffers.reduce((sum, buffer) => sum + buffer.attributes.length, 0) };
}

test("packed channels share a WGSL texture read across operations at the same UV and mip", () => {
  const packed = new DataTexture(Uint8Array.of(80, 130, 240, 255), 1, 1);
  packed.magFilter = packed.minFilter = LinearFilter;
  const maps = new Map([[3, packed], [8, packed]]);
  const geometry = new BoxGeometry(), source = new MeshStandardMaterial({ map: packed });
  try {
    for (const [mode, expected] of [["receiver", 1], ["other-uv", 2], ["mip-bias", 2]]) {
      const node = new MeshStandardNodeMaterial();
      const mesh = new Mesh(geometry, node);
      try {
        // Both operations dress the same receiver, so they share its slots.
        const dressing = { node, slots: new MaterialSlots(node), shape: () => {} };
        const edge = publishedMaterialArguments(dressing, source, maps);
        const pigment = publishedMaterialArguments(dressing, source, maps, mode === "other-uv" ? TSL.uv().add(0.25) : undefined);
        const mask = edge.argument({ texture: 3, channel: 0, scale: 1, offset: 0 }, 0);
        const distance = pigment.argument({ texture: 8, channel: 2, scale: 2, offset: -1 }, 0,
          mode === "mip-bias" ? float(1) : undefined);
        node.colorNode = TSL.vec3(mask, distance, 0);
        const builder = renderer.backend.createNodeBuilder(mesh, renderer);
        Object.assign(builder, { scene, material: node, camera });
        builder.context.material = node;
        builder.build();
        assert.equal(builder.fragmentShader.match(/\btextureSample\w*\(/g)?.length ?? 0, expected, mode);
      } finally { node.dispose(); }
    }
  } finally { geometry.dispose(); source.dispose(); packed.dispose(); }
});

test("Three counts interleaved shader inputs once per buffer and only binds attributes the shader reads", () => {
  const geometry = new BoxGeometry();
  const packed = new InterleavedBuffer(new Float32Array(geometry.attributes.position.count * 8), 8);
  geometry.setAttribute("position", new InterleavedBufferAttribute(packed, 3, 0));
  geometry.setAttribute("normal", new InterleavedBufferAttribute(packed, 3, 3));
  geometry.setAttribute("uv", new InterleavedBufferAttribute(packed, 2, 6));
  geometry.setAttribute("weight", new InstancedBufferAttribute(new Float32Array(2), 1));
  geometry.setAttribute("unused", new InstancedBufferAttribute(new Float32Array(2), 1));
  const material = new MeshStandardNodeMaterial();
  const object = new InstancedMesh(geometry, material, 2);
  const { buffers } = layout(object, material, ["uv", "weight"]);
  const [vertex] = buffers.filter(buffer => buffer.stepMode === "vertex");
  const [instance] = buffers.filter(buffer => buffer.stepMode === "instance");
  assert.deepEqual(count(buffers), { buffers: 2, attributes: 4 });
  assert.equal(vertex.arrayStride, 32);
  assert.deepEqual(vertex.attributes.map(field => field.offset).sort((a, b) => a - b), [0, 12, 24]);
  assert.equal(instance.arrayStride, 4);
  assert.equal(instance.attributes[0].format, "float32");
});

test("Three switches glTF-style instance matrices from uniforms to four fields of one buffer, or explicit storage", () => {
  const material = new MeshStandardNodeMaterial();
  const uniformCount = limits.maxUniformBufferBindingSize / 64;
  const small = new InstancedMesh(new BoxGeometry(), material, uniformCount);
  const large = new InstancedMesh(new BoxGeometry(), material, uniformCount + 1);
  const attributes = ({ buffers }) => buffers.filter(buffer => buffer.stepMode === "instance");
  const uniform = layout(small, material);
  assert.deepEqual(attributes(uniform), []);
  assert.ok(uniform.bindings.some(binding => binding.isNodeUniformBuffer && binding.nodeUniform.value === small.instanceMatrix.array));
  const interleaved = attributes(layout(large, material));
  const [matrix] = interleaved;
  assert.deepEqual(count(interleaved), { buffers: 1, attributes: 4 });
  assert.equal(matrix.arrayStride, 64);
  assert.deepEqual(matrix.attributes.map(field => field.offset), [0, 16, 32, 48]);
  large.instanceMatrix = new StorageInstancedBufferAttribute(large.instanceMatrix.array, 16);
  const storage = layout(large, material);
  assert.deepEqual(attributes(storage), []);
  assert.ok(storage.bindings.some(binding => binding.isStorageBuffer && binding.attribute === large.instanceMatrix));
});

test("compiled chart normals follow the active material texture without recompiling", () => {
  const geometry = new BoxGeometry();
  geometry.setAttribute("uv1", geometry.getAttribute("uv"));
  const map = (offset) => {
    const result = new DataTexture(Uint8Array.of(128, 128), 1, 1, RGFormat);
    result.channel = 1;
    result.offset.set(offset, .25);
    result.updateMatrix();
    return result;
  };
  const low = map(.125), high = map(.125);
  const source = new MeshStandardMaterial({ normalMap: low });
  const material = new MeshStandardNodeMaterial({ normalMap: low });
  const mesh = new Mesh(geometry, material);
  // Read the normal expression in color so this CPU shader build needs no lights.
  material.colorNode = normalFrameNode(source, { kind: "material", aspect: .375 }, TSL.normalViewGeometry);
  const builder = renderer.backend.createNodeBuilder(mesh, renderer);
  Object.assign(builder, { scene, material, camera });
  builder.context.material = material;
  builder.build();
  try {
    assert.match(builder.vertexShader, /\buv1\b/);
    assert.match(builder.fragmentShader, /msDerivativeNormalFrame\(/);
    const [binding, ...rest] = builder.getBindings().flatMap(group => group.bindings).filter(binding => binding.isSampledTexture);
    assert.deepEqual(rest, []);
    assert.equal(binding.texture, low);
    const frame = Object.assign(new NodeFrame(), { renderer, scene, material, camera, object: mesh });
    const currentMatrix = builder.updateNodes.find(node => node.property === "normalMap.matrix");
    assert.ok(currentMatrix);
    for (const texture of [high, low]) {
      material.normalMap = texture;
      for (const node of builder.updateNodes) frame.updateNode(node);
      assert.equal(binding.update(), true);
      assert.equal(binding.texture, texture);
      assert.equal(currentMatrix.node.value, texture.matrix);
      assert.ok(currentMatrix.node.value.equals(low.matrix));
    }
  } finally {
    material.dispose(); source.dispose(); geometry.dispose(); low.dispose(); high.dispose();
  }
});

test("an instanced swaying plant with vertex tints fits WebGPU's eight vertex buffers", () => {
  const geometry = new BoxGeometry();
  const vertices = geometry.getAttribute("position").count;
  geometry.setAttribute("color", new BufferAttribute(new Float32Array(vertices * 3).fill(1), 3));
  for (const name of ["msVertex_windBend", "msVertex_windPhase", "msVertex_windStem"])
    geometry.setAttribute(name, new BufferAttribute(new Float32Array(vertices).fill(.5), 1));
  geometry.setAttribute("msVertex_windPivot", new BufferAttribute(new Float32Array(vertices * 3), 3));
  geometry.setAttribute("msInstance_random", new InstancedBufferAttribute(new Float32Array(2).fill(.25), 1));
  const material = new MeshStandardNodeMaterial({ vertexColors: true });
  const mesh = new InstancedMesh(geometry, material, 2);
  mesh.userData.foliageWind = { azimuth: 30, angle: 8, scale: 4, speed: 1, bias: .5, flutter: 2 };
  const patch = foliageWindPatch(false);
  assert.ok(patch.applies(material, mesh));
  patch.prepareGeometry(material, mesh);
  patch.dress({ source: material, mesh, node: material });
  try {
    const { buffers } = layout(mesh, material, ["uv"]);
    assert.ok(buffers.length <= limits.maxVertexBuffers, `${buffers.length} vertex buffers`);
  } finally { geometry.dispose(); material.dispose(); }
});

test("named lanes preserve the shader-visible float and normalized values", () => {
  const geometry = new BoxGeometry();
  const count = geometry.getAttribute("position").count;
  const half = new Float16BufferAttribute(new Uint16Array(count).fill(DataUtils.toHalfFloat(.375)), 1);
  const normal = new BufferAttribute(new Int16Array(count * 3).fill(-8192), 3, true);
  geometry.setAttribute("height", half);
  geometry.setAttribute("shade", normal);
  const declarations = [{ name: "heightRatio", domain: "vertex", type: "float", symbol: "height" },
    { name: "shadeNormal", domain: "vertex", type: "vec3", symbol: "shade" }];
  const lanes = packWebGpuAttributes(geometry, declarations);
  const height = lanes.get("height"), shade = lanes.get("shade");
  assert.equal(height.slot, shade.slot);
  const packed = geometry.getAttribute(height.slot);
  assert.equal(packed.getComponent(3, height.component), .375);
  assert.equal(packed.getComponent(3, shade.component), Math.fround(normal.getX(3)));
});

async function exportGlb(source) {
  const target = process.env.CARGO_TARGET_DIR;
  const exe = process.platform === "win32" ? "superspec-studio.exe" : "superspec-studio";
  const studio = process.env.STUDIO_CLI ?? (target && resolve(target, "release", exe));
  assert.ok(studio, "Set STUDIO_CLI or CARGO_TARGET_DIR to a built superspec-studio.");
  const { stdout } = await promisify(execFile)(studio, ["glb", source, "--textures", "png"], {
    encoding: "buffer", maxBuffer: 16 * 1024 * 1024, windowsHide: true,
  });
  return stdout;
}

async function deliveryLayouts(source) {
  const bytes = await exportGlb(source);
  // The textures still select the portable shader inputs. The pixel payload is immaterial here.
  const loader = new GLTFLoader().register(() => ({ name: "vertex-input-texture", loadTexture: async () => new Texture() }));
  const gltf = await loader.parseAsync(Uint8Array.from(bytes).buffer, "");
  const nodes = await gltf.parser.getDependencies("node");
  const meshes = new Set();
  // Include alternate LOD nodes outside the default glTF scene.
  for (const node of nodes) node.traverse(mesh => { if (mesh.isMesh) meshes.add(mesh); });
  return [...meshes].map(mesh => {
    const portable = count(layout(mesh, renderer.library.fromMaterial(mesh.material)).buffers);
    // Force every delivered input live, independently of the shading path the viewer selects.
    const allInputs = count(layout(mesh, renderer.library.fromMaterial(mesh.material), Object.keys(mesh.geometry.attributes)).buffers);
    const sources = Object.entries(mesh.geometry.attributes);
    const named = sources.filter(([symbol, input]) => symbol.startsWith("_") && [1, 3, 4].includes(input.itemSize));
    const declarations = named.map(([symbol, input]) => ({ symbol,
      name: symbol.slice(1).toLowerCase().replace(/_([a-z])/g, (_, next) => next.toUpperCase()),
      domain: input.isInstancedBufferAttribute ? "instance" : "vertex",
      type: { 1: "float", 3: "vec3", 4: "vec4" }[input.itemSize] }));
    const packed = packWebGpuAttributes(mesh.geometry, declarations);
    for (const [symbol, source] of named) {
      const lane = packed.get(symbol);
      if (!lane) continue;
      const target = mesh.geometry.getAttribute(lane.slot);
      for (let index = 0; index < source.count; index++) for (let c = 0; c < source.itemSize; c++)
        assert.equal(target.getComponent(index, lane.component + c), source.getComponent(index, c), `${symbol}[${index}][${c}]`);
    }
    const inputs = sources.map(([symbol]) => {
      const declaration = declarations.find(input => input.symbol === symbol);
      return declaration ? webGpuAttribute(declaration) : symbol;
    });
    const packedInputs = count(layout(mesh, renderer.library.fromMaterial(mesh.material), inputs).buffers);
    const height = mesh.geometry.getAttribute("_height_ratio"), uv = mesh.geometry.getAttribute("uv");
    let ratioEqualsUV = 0;
    if (height && uv) for (let i = 0; i < height.count; i++) ratioEqualsUV += Number(height.getX(i) === Math.max(0, Math.min(1, uv.getY(i))));
    return { id: mesh.userData.batchId ?? mesh.userData.meshId ?? mesh.name, instances: mesh.isInstancedMesh ? mesh.count : 0,
      portable, allInputs, packedInputs, ratioEqualsUV, heightCount: height?.count ?? 0 };
  });
}

function fits({ buffers, attributes }) {
  return buffers <= limits.maxVertexBuffers && attributes <= limits.maxVertexAttributes;
}

function describe({ id, instances, portable, allInputs, packedInputs }) {
  return `${id} (${instances} instances): ${portable.buffers}/${portable.attributes} portable, ${allInputs.buffers}/${allInputs.attributes} individual, ${packedInputs.buffers}/${packedInputs.attributes} packed`;
}

test("the test scene GLB fits the minimum WebGPU vertex input budget", async t => {
  await mkdir("generated", { recursive: true });
  const out = await mkdtemp(resolve("generated/vertex-inputs-"));
  const source = resolve(out, "test-scene.studio.json");
  t.after(async () => { await unlink(source).catch(error => { if (error.code !== "ENOENT") throw error; }); await rmdir(out); });
  const { project } = buildProject(32, 0);
  for (const name of ["@standard/images/building-plaster-plain.png", "@standard/images/rust.png"]) {
    project.assets[name] = (await readFile(libraryPath(name))).toString("base64");
  }
  await writeFile(source, JSON.stringify(project));
  const layouts = await deliveryLayouts(source);
  assert.ok(layouts.some(mesh => mesh.id === "bolts" && mesh.instances > 1), "the test scene includes its instanced bolts");
  for (const layout of layouts) {
    t.diagnostic(describe(layout));
    assert.ok(fits(layout.allInputs), describe(layout));
  }
});

test("measure every published broadleaf TreeSpec batch and LOD", async t => {
  const layouts = await deliveryLayouts(resolve("crates/engine/src/treespec/fixtures/trees/broadleaf.tree.json"));
  assert.ok(layouts.some(mesh => mesh.id.includes("/leaves/") && mesh.instances > 1), "the TreeSpec delivery includes instanced leaves");
  for (const layout of layouts) {
    t.diagnostic(describe(layout));
    assert.ok(fits(layout.portable), describe(layout));
    assert.ok(fits(layout.packedInputs), describe(layout));
    if (layout.id.includes("/leaves/")) assert.ok(layout.heightCount > 0 && layout.ratioEqualsUV < layout.heightCount,
      "The glTF UV carrier is flipped and cannot replace authored leaf height without a decode.");
  }
  assert.ok(layouts.some(({ allInputs }) => !fits(allInputs)), "The nearest leaves exercise the spill past the default limits.");
});
