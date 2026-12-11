import {
  Color, DirectionalLight, FloatType, Mesh, MeshStandardNodeMaterial, OrthographicCamera, PlaneGeometry,
  RenderTarget, Scene, WebGPUBackend, WebGPURenderer,
} from "three/webgpu";
import type { Node, Texture } from "three/webgpu";
import { diffuseColor, emissive, float, ivec2, metalness, mrt, normalView, output, roughness, screenCoordinate, select, uniform, vec4 } from "three/tsl";
import { bindWgslMaterial } from "#render-engine/webgpu";
import { cpuFieldTexture, programTexture } from "#render-engine";
import { zoneTexture, ZONE_ROW_TEXELS } from "../../browser/renderer/shade.ts";
import { AuthoringCompiler, type AuthoringProject } from "../../browser/runtime/authoring.ts";
import type { MaterialWgslEntry, MaterialWgslPlan, MaterialWgslShader, MaterialWgslStackProjection } from "../../generated/contracts/index.ts";

export interface WgslReference {
  entry: string;
  source: string;
  size: number;
  pixels: [x: number, y: number][];
  shader: MaterialWgslShader;
  frames: { parameters: Record<string, number | boolean | number[]>; seed: number; keys: Record<string, number>; channels: {
    baseColor: number[]; properties: number[]; emissive: number[];
  }[] }[];
}

export interface WgslImageReference {
  entry: string;
  source: string;
  name: string;
  png: number[];
  size: number;
  pixels: [x: number, y: number][];
  channels: { color: number[]; data: number[] }[];
  shader: MaterialWgslShader;
  varied: {
    entry: string;
    source: string;
    seed: number;
    keys: Record<string, number>;
    shader: MaterialWgslShader;
    frames: { parameters: Record<string, number>; colors: number[][] }[];
  };
}

async function describeMaterial(compiler: AuthoringCompiler, project: AuthoringProject, revision: number) {
  const { metadata, error } = await compiler.shadeProject(project, revision, false, false, false, "wgsl");
  type Description = { parameters: { name: string; default: unknown }[]; wgsl?: MaterialWgslShader;
    wgslSeeds?: Record<string, number>; wgslError?: string };
  const description = (metadata?.materials as Record<string, Description> | undefined)?.gpu;
  if (!description?.wgsl) throw new Error(error ?? description?.wgslError ?? "The Studio compiler returned no WGSL.");
  return { ...description, wgsl: description.wgsl };
}

async function drawOpacity(renderer: WebGPURenderer, compiler: AuthoringCompiler, project: AuthoringProject, revision: number) {
  const size = 64;
  const target = new RenderTarget(size, size);
  const msaa = new RenderTarget(size, size, { samples: 4 });
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 3;
  const scene = new Scene();
  scene.background = new Color(0.06, 0.12, 0.24);
  const geometry = new PlaneGeometry(2, 2);
  const render = async (buffer: RenderTarget) => {
    renderer.setRenderTarget(buffer);
    renderer.render(scene, camera);
    const values = await renderer.readRenderTargetPixelsAsync(buffer, 0, 0, size, size, 0);
    if (!(values instanceof Uint8Array)) throw new Error("Expected RGBA8 opacity readback.");
    return [8, 28, 51].map(x => {
      const offset = ((size / 2) * size + x) * 4;
      return Array.from(values.subarray(offset, offset + 3));
    });
  };
  const make = async (opacity: string, index: number) => {
    const source = `import { alphaCutout, defineMaterial, lt, select, uv, vec3 } from "@superspec/material/v1";
const coverage = select(lt(uv.x, 0.333), 0.25, select(lt(uv.x, 0.666), 0.5, 0.75));
export default defineMaterial({ base: {
  baseColor: vec3(0), emissive: vec3(0.62, 0.25, 0.08), ${opacity}
} });`;
    const description = await describeMaterial(compiler, { ...project, modules: { [project.entry]: source } }, revision + index);
    return bindWgslMaterial(description.wgsl, description.parameters).material;
  };
  try {
    const background = await render(target);
    const cases = [
      ["opaque", ""],
      ["blend", "opacity: coverage,"],
      ["cutout", "opacity: alphaCutout(coverage, 0.5),"],
      ["zero", "opacity: alphaCutout(coverage, 0),"],
    ] as const;
    const results = [];
    for (const [index, [name, expression]] of cases.entries()) {
      const material = await make(expression, index);
      const mesh = new Mesh(geometry, material);
      scene.add(mesh);
      try {
        const pixels = await render(target);
        const multisample = name === "cutout" ? await render(msaa) : undefined;
        results.push({ name, pixels, multisample, blend: material.transparent, writesDepth: material.depthWrite,
          alphaToCoverage: material.alphaToCoverage, shadowMask: !!material.maskShadowNode });
      } finally {
        scene.remove(mesh);
        material.dispose();
      }
    }
    return { background, results };
  } finally {
    renderer.setRenderTarget(null);
    geometry.dispose();
    target.dispose();
    msaa.dispose();
  }
}

async function readResourceChannels(renderer: WebGPURenderer, material: MeshStandardNodeMaterial,
  width: number, height: number, pixels: [number, number][], dataChannels: Node<"vec4"> = vec4(emissive, roughness), up: "z" | "y" = "z") {
  const geometry = new PlaneGeometry(2, 2);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  camera.position.z = 3;
  if (up === "y") {
    geometry.rotateX(-Math.PI / 2);
    camera.position.set(0, 3, 0);
    camera.rotation.x = -Math.PI / 2;
  }
  const scene = new Scene();
  scene.add(new Mesh(geometry, material));
  const target = new RenderTarget(width, height, { type: FloatType, count: 2 });
  target.textures[0].name = "output";
  target.textures[1].name = "data";
  try {
    renderer.setRenderTarget(target);
    renderer.setMRT(mrt({ output: diffuseColor, data: dataChannels }));
    renderer.render(scene, camera);
    const [color, data] = await Promise.all([0, 1].map(index =>
      renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height, index)));
    if (!(color instanceof Float32Array) || !(data instanceof Float32Array)) throw new Error("Expected resource FP32 readback.");
    // Three returns the copy rows with WebGPU's 256-byte alignment (64 floats).
    const floatsPerRow = Math.ceil(width * 4 / 64) * 64;
    return pixels.map(([x, y]) => {
      const offset = y * floatsPerRow + x * 4;
      return { color: Array.from(color.subarray(offset, offset + 3)), data: Array.from(data.subarray(offset, offset + 4)) };
    });
  } finally {
    renderer.setRenderTarget(null);
    renderer.setMRT(null);
    target.dispose();
    geometry.dispose();
  }
}

async function drawReceiver(renderer: WebGPURenderer, compiler: AuthoringCompiler, base: AuthoringProject, revision: number) {
  const entry = "receiver.mat.material.ts";
  const source = `import { add, boundsMax, boundsMin, defineMaterial, footprint, gravity, mul, neg, normal,
  object, param, sub, surface, uv, uvFootprint, vec3, world } from "@superspec/material/v1";
const rise = param.scalar({ default: 0.4, range: [0, 1] });
export default defineMaterial({ base: {
  baseColor: vec3(mul(surface.x, 0.25), mul(add(object.y, 0.5), 0.25), mul(world.x, 0.25)),
  emissive: vec3(mul(footprint, 8), mul(uvFootprint, 8), mul(neg(gravity.z), 0.25)),
  roughness: add(0.2, mul(sub(boundsMax.z, boundsMin.z), 0.1)),
  height: mul(uv.x, rise),
  receiverNormal: vec3(0.1, 0, normal.z),
  normalOffset: vec3(0, 0.12, 0),
} });`;
  const project = { ...base, entry, modules: { [entry]: source }, materials: [{ ...base.materials![0], entry }] };
  const description = await describeMaterial(compiler, project, revision);
  const receiver = {
    mapping: "anchored" as const, gravity: [0, 0, -1], materialOrigin: [-1, -1, 0],
    boundsMin: [0, 0, -0.3], boundsMax: [2, 2, 0.7],
    objectToWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.25, 0.5, 0, 1],
    anchor: { origin: [0, 0, 0], u: [0, 1, 0], v: [-1, 0, 0] },
  };
  const { material, setParameters } = bindWgslMaterial(description.wgsl, description.parameters, { receiver });
  const yUp = bindWgslMaterial(description.wgsl, description.parameters, { receiver: { ...receiver, up: "y" } }).material;
  const size = 32;
  const pixels: [number, number][] = [[7, 3], [23, 25]];
  try {
    const sampled = await readResourceChannels(renderer, material, size, size, pixels);
    const normals = vec4(normalView, 1);
    const relief = await readResourceChannels(renderer, material, size, size, pixels, normals);
    const gltf = await readResourceChannels(renderer, yUp, size, size, pixels, normals, "y");
    setParameters({ rise: 0.8 });
    const raised = await readResourceChannels(renderer, material, size, size, pixels, normals);
    return { sampled, relief, raised, gltf, size, pixels, shader: description.wgsl };
  } finally { material.dispose(); yUp.dispose(); }
}

async function drawResourcePrograms(renderer: WebGPURenderer, compiler: AuthoringCompiler, base: AuthoringProject,
  reference: WgslImageReference, revision: number) {
  const { entry, source } = reference;
  const project = { ...base, entry, modules: { [entry]: source }, materials: [{ ...base.materials![0], entry }] };
  const decoded = Uint8Array.from(reference.png);
  const textures: Texture[] = [];
  try {
    const color = await programTexture(decoded, false);
    textures.push(color);
    const data = await programTexture(decoded, true);
    textures.push(data);
    const images = new Map([[reference.name, { color, data }]]);
    const imageDescription = await describeMaterial(compiler, project, revision);
    const { material } = bindWgslMaterial(imageDescription.wgsl, imageDescription.parameters, { images });
    let image: Awaited<ReturnType<typeof readResourceChannels>>;
    try {
      image = await readResourceChannels(renderer, material, reference.size, reference.size, reference.pixels);
    } finally { material.dispose(); }

    const atlas = await drawCpuAtlas(renderer, compiler, base, images, decoded, reference, revision + 1);
    const varied = reference.varied;
    const variedProject = { ...base, entry: varied.entry, modules: { [varied.entry]: varied.source },
      assets: { [reference.name]: decoded }, materials: [{ ...base.materials![0], entry: varied.entry, seed: varied.seed }] };
    const description = await describeMaterial(compiler, variedProject, revision + 3);
    const variedBinding = bindWgslMaterial(description.wgsl, description.parameters, { images, seeds: description.wgslSeeds });
    const colors = [];
    try {
      for (const frame of varied.frames) {
        variedBinding.setParameters(frame.parameters);
        const sampled = await readResourceChannels(renderer, variedBinding.material, reference.size, reference.size, reference.pixels);
        colors.push(sampled.map(row => row.color));
      }
    } finally { variedBinding.material.dispose(); }
    return { image, imageShader: imageDescription.wgsl, atlas,
      varied: { colors, shader: description.wgsl, keys: description.wgslSeeds } };
  } finally {
    for (const texture of textures) {
      texture.dispose();
      (texture.image as ImageBitmap).close();
    }
  }
}

async function drawPackedZones(renderer: WebGPURenderer, compiler: AuthoringCompiler, base: AuthoringProject, revision: number) {
  const entry = "packed-zones.material.ts";
  const source = `import { add, defineMaterial, mul, zoneCoord, zoneExtent, zoneSpan, vec3 } from "@superspec/material/v1";
const location = zoneCoord("ledge");
const dimensions = zoneExtent("ledge");
const width = zoneSpan("ledge");
export default defineMaterial({ base: {
  baseColor: vec3(mul(location.x, 0.5), mul(add(location.y, 1), 0.5), location.z),
  emissive: vec3(mul(dimensions.y, 0.5), dimensions.z, width.z),
  roughness: mul(width.y, 0.25),
} });`;
  const project = { ...base, entry, modules: { [entry]: source }, materials: [{ ...base.materials![0], entry }] };
  const description = await describeMaterial(compiler, project, revision);
  const stride = ZONE_ROW_TEXELS * 4;
  const rows: number[][] = [];
  const segment = (top: number, length: number, identity: number, intensity: number, span: number, first = 0, clips = 0) => [
    -1, top, 0, 0, 2, 0, 0, 2, 0, -1, 0, 0.05, 0, 0, -1, length,
    identity, intensity, first, clips, 0, 0, 4, 0, 0, span, 0, 0,
  ];
  // The nearer ledge can lose to the rear one at its stop and hole. Two
  // identical near edges keep the first identifier when their drops tie.
  rows.push(segment(0.9, 1.1, 0.2, 0.3, 1.8), segment(0.45, 0.72, 0.7, 0.8, 2, 15, 2),
    segment(0.45, 0.72, 0.55, 0.45, 2, 15, 2));
  while (rows.length < 15) rows.push(new Array(stride).fill(0));
  const clip = (from: number, to: number, v0: number, v1: number, hole: number) =>
    [from, to, v0, v1, hole, ...new Array(stride - 5).fill(0)];
  rows.push(clip(0, 0.5, 0.18, 0, 0), clip(0.9, 1.17, 0.2, 0.42, 1));
  const texture = zoneTexture({ rows: rows.flat(), count: 3 }, 14);
  const { material } = bindWgslMaterial(description.wgsl, description.parameters, {
    receiverZones: { texture, count: 3 },
    receiver: { mapping: "world", gravity: [0, 0, -1], boundsMin: [-1, -1, 0], boundsMax: [1, 1, 0] },
  });
  const size = 16;
  const pixels: [number, number][] = [[7, 2], [13, 6], [2, 6], [7, 6], [13, 15]];
  try {
    const samples = await readResourceChannels(renderer, material, size, size, pixels);
    return { samples, pixels, size, texture: [texture.image.width, texture.image.height],
      zoneCalls: description.wgsl.source.match(/ms_material_zone\(/g)?.length };
  } finally {
    material.dispose();
    texture.dispose();
  }
}

async function describeStack(compiler: AuthoringCompiler, project: AuthoringProject, revision: number) {
  const { metadata, error } = await compiler.shadeProject(project, revision, false, false, false, "wgsl");
  type Parameters = { name: string; default: unknown }[];
  type Layer = { id: string; entry: string; reads: Record<string, string>; parameters: Record<string, unknown>;
    metadata: { parameters: Parameters }; wgsl: { shader: MaterialWgslEntry; seeds: Record<string, number> } };
  const description = (metadata?.materials as Record<string, { parameters: Parameters; wgsl?: MaterialWgslShader;
    wgslStackBase?: MaterialWgslPlan; wgslStackRelief?: MaterialWgslStackProjection;
    wgslStackShadowMask?: MaterialWgslStackProjection; wgslError?: string; layers: Layer[]; channels: Record<string, string> }> | undefined)?.gpu;
  if (!description?.wgslStackBase) throw Error(error ?? description?.wgslError ?? "The compiler did not link the checked layer stack.");
  if (description.wgsl) throw Error("The layer stack must not be admitted as a base-only program by older readers.");
  const stack = { channels: description.channels, relief: description.wgslStackRelief,
    shadowMask: description.wgslStackShadowMask, layers: description.layers.map(layer => ({
    id: layer.id, source: layer.entry, ...layer.wgsl, reads: layer.reads,
    values: layer.parameters, parameters: layer.metadata.parameters,
  })) };
  return { plan: description.wgslStackBase, parameters: description.parameters, stack };
}

async function drawLayeredProjection(renderer: WebGPURenderer, compiler: AuthoringCompiler, base: AuthoringProject, revision: number) {
  const entry = "relief-base.material.ts";
  const tint = "relief-tint.material.ts", raised = "relief-layer.material.ts";
  const modules = {
    [entry]: `import { alphaCutout, defineMaterial, mul, uv, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: { baseColor: vec3(0.25), height: mul(uv.x, 0.2), opacity: alphaCutout(0.75, 0.5) } });`,
    [tint]: `import { defineLayer, vec3 } from "@superspec/material/v1";
export default defineLayer({ coverage: 1, baseColor: vec3(0.3, 0.4, 0.5) });`,
    [raised]: `import { add, below, defineLayer, uv } from "@superspec/material/v1";
export default defineLayer({ coverage: 0.5, height: add(uv.x, below.height), opacity: uv.y, blend: { height: "add" } });`,
  };
  const project = { ...base, entry, modules, materials: [{ ...base.materials![0], entry,
    layers: [tint, raised].map(entry => ({ entry, parameters: {}, seed: 7 })),
  }] };
  const { plan, parameters, stack } = await describeStack(compiler, project, revision);
  const { material } = bindWgslMaterial(plan.shader, parameters, { seeds: plan.seeds, stack });
  const summary = (projection: MaterialWgslStackProjection | undefined) => projection?.steps.map(
    step => [step.producer, step.shader.outputs.map(output => output.name)]);
  try {
    const pixels: [number, number][] = [[5, 3], [5, 22]];
    const samples = await readResourceChannels(renderer, material, 24, 24, pixels, vec4(normalView, 1));
    const shadow = material.maskShadowNode;
    if (!shadow) throw new Error("A layered cutout must bind its own selected shadow mask.");
    // Read the shadow mask on both sides of the cutoff, including the pixel
    // where the visible fragment is discarded.
    material.maskNode = null;
    material.needsUpdate = true;
    const masks = await readResourceChannels(renderer, material, 24, 24, pixels, vec4(float(shadow)));
    return { samples, masks: masks.map(({ data }) => data[0]), relief: summary(stack.relief), shadowMask: summary(stack.shadowMask) };
  } finally { material.dispose(); }
}

async function drawLayeredSurface(renderer: WebGPURenderer, compiler: AuthoringCompiler, base: AuthoringProject, revision: number) {
  const entry = "stack-base.material.ts";
  const lower = "stack-wear.material.ts", upper = "stack-finish.material.ts";
  const modules = {
    [entry]: `import { defineMaterial, vec3 } from "@superspec/material/v1";
export default defineMaterial({ base: {
  baseColor: vec3(0.2, 0.4, 0.6), roughness: 0.25, metalness: 0.35, emissive: vec3(0.03, 0.05, 0.07),
} });`,
    [lower]: `import { defineLayer, param, vec3 } from "@superspec/material/v1";
const amount = param.scalar({ default: 0.65, range: [0, 1] });
export default defineLayer({ coverage: amount, baseColor: vec3(0.5, 1, 0.25), roughness: 0.75,
  blend: { baseColor: "multiply", roughness: "max" } });`,
    [upper]: `import { below, defineLayer, param, vec3 } from "@superspec/material/v1";
const amount = param.scalar({ default: 0.85, range: [0, 1] });
export default defineLayer({ coverage: amount, baseColor: vec3(below.baseColor.x, 0.8, below.baseColor.z) });`,
  };
  const project = { ...base, entry, modules, materials: [{ ...base.materials![0], entry,
    layers: [
      { entry: lower, parameters: { amount: 0.4 }, seed: 7 },
      { entry: upper, parameters: { amount: 0.25 }, seed: 11 },
      { entry: upper, parameters: { amount: 0.5 }, seed: 11 },
    ],
  }] };
  const { plan, parameters, stack } = await describeStack(compiler, project, revision);
  const { material } = bindWgslMaterial(plan.shader, parameters, { seeds: plan.seeds, stack });
  try {
    const [sample] = await readResourceChannels(renderer, material, 8, 8, [[4, 4]]);
    return { sample, writers: stack.channels, codeIds: stack.layers.map(layer => layer.shader.id),
      textureBindings: stack.layers.flatMap(layer => layer.shader.inputs)
      .filter(input => input.kind === "image" || input.kind === "cpu" || input.kind === "features").length };
  } finally { material.dispose(); }
}

async function drawSoftThreshold(renderer: WebGPURenderer, compiler: AuthoringCompiler, base: AuthoringProject, revision: number) {
  const entry = "soft-threshold.material.ts";
  const source = `import { add, and, defineMaterial, gt, lt, mul, select, softThreshold, uv, vec3 } from "@superspec/material/v1";
const shape = vec3(uv, mul(add(uv.x, uv.y), 0.5));
const shade = softThreshold(shape, 0.5, 0.02);
const shadow = softThreshold(uv, 0.5, 0.02);
const light = softThreshold(uv.x, 0.5, 0.02);
const visible = and(lt(uv.x, 0.75), gt(softThreshold(uv.y, 0.5, 0.02), 0.5));
export default defineMaterial({ base: {
  baseColor: select(visible, shade, vec3(0.25)),
  emissive: vec3(shadow, light),
} });`;
  const project = { ...base, entry, modules: { [entry]: source }, materials: [{ ...base.materials![0], entry }] };
  const description = await describeMaterial(compiler, project, revision);
  const { material } = bindWgslMaterial(description.wgsl, description.parameters);
  const size = 32;
  const pixels: [number, number][] = [[15, 15], [16, 15], [15, 16], [16, 16], [30, 15]];
  try {
    const samples = await readResourceChannels(renderer, material, size, size, pixels);
    return { size, pixels, samples };
  } finally { material.dispose(); }
}

async function drawCpuAtlas(renderer: WebGPURenderer, compiler: AuthoringCompiler, base: AuthoringProject,
  images: ReadonlyMap<string, { color: Texture; data: Texture }>, decoded: Uint8Array, reference: WgslImageReference, revision: number) {
  // Keep the CPU field dependent on both axes so an atlas-origin mistake cannot
  // pass the readback. The existing authoring worker produces the actual field.
  const entry = "cpu-atlas.material.ts";
  const source = `import { add, defineMaterial, external, mix, mul, sampleData, uv, vec3 } from "@superspec/material/v1";
const baked = vec3(add(external("ink", 0.2), mul(uv.x, 0.55)), mul(uv.y, 0.65), 0.35);
export default defineMaterial({ base: { baseColor: mix(baked, sampleData("source.png", uv), 0.25) } });`;
  const atlas = { ...base, entry, modules: { [entry]: source }, materials: [{ ...base.materials![0], entry }] };
  const { metadata } = await compiler.shadeProject(atlas, revision, false, false, false, "wgsl");
  type AtlasDescription = { parameters: { name: string; default: unknown }[]; wgslPlan?: MaterialWgslPlan;
    wgsl?: MaterialWgslShader; wgslPlanError?: string; wgslError?: string };
  const description = (metadata?.materials as Record<string, AtlasDescription> | undefined)?.gpu;
  const plan = description?.wgslPlan;
  if (!description || !plan || description.wgsl) throw new Error(description?.wgslPlanError ?? description?.wgslError ?? "Expected an atlas-only WGSL field.");
  const names = plan.shader.inputs.flatMap(input => input.kind === "cpu" ? [input.field.name] : []);
  const result = await compiler.bakeFields({ kind: "material", entry, source, modules: atlas.modules, parameters: {}, seed: 0,
    resolution: reference.size, mapping: "uv", domain: [1, 1], assets: { [reference.name]: decoded } }, names, revision + 1);
  const baked = result.fields;
  if (!baked || baked.fields.length !== names.length) throw new Error(result.error ?? result.diagnostics?.[0]?.message ?? "No CPU field bake.");
  const { width, height } = baked;
  if (width !== reference.size || height !== reference.size) throw new Error("Expected the image and CPU field fixtures to share pixel centers.");
  const fields = new Map(names.map((name, index) => [name, cpuFieldTexture(baked.fields[index], width, height)]));
  const pixels = reference.pixels;
  try {
    const { material } = bindWgslMaterial(plan.shader, description.parameters, { fields, images, seeds: plan.seeds, texel: ivec2(screenCoordinate.xy) });
    try {
      const received = await readResourceChannels(renderer, material, width, height, pixels);
      const expected = pixels.map(([x, y], index) => {
        const offset = (y * width + x) * 4;
        return Array.from(baked.fields[0].subarray(offset, offset + 3),
          (value, channel) => 0.75 * value + 0.25 * reference.channels[index].data[channel]);
      });
      return { names, found: received.map(row => row.color), expected };
    } finally { material.dispose(); }
  } finally { for (const texture of fields.values()) texture.dispose(); }
}

/** Read the material channels while the lit output draws into the main attachment. */
export async function renderWgslReference({ entry, source, size, pixels, frames }: WgslReference, images: WgslImageReference) {
  const project: AuthoringProject = {
    schemaVersion: 1, kind: "material", entry, modules: { [entry]: source }, parameters: {}, seed: 0,
    resolution: 16, inspection: "final", mapping: "uv", domain: [1, 1], edges: [], gravity: [0, 0, -1], assets: {},
    base: { kind: "swatch" }, target: { scope: "mesh", enabled: false },
    models: [{ id: "s", kind: "aml", source: '<architecture version="1" id="s" name="s"><material id="m" color="#888888"/><box id="b" width="1" depth="1" height="1" material="m"/></architecture>' }],
    materials: [{ id: "gpu", entry, parameters: {}, seed: frames[0].seed, meshes: ["s/b"] }],
  };
  const compiler = new AuthoringCompiler();
  const renderer = new WebGPURenderer({ antialias: false });
  try {
    const descriptions = [];
    for (const [index, frame] of frames.entries()) {
      descriptions.push(await describeMaterial(compiler, { ...project, materials: [{ ...project.materials![0], seed: frame.seed }] }, index + 1));
    }
    const description = descriptions[0];

    await renderer.init();
    if (!(renderer.backend as WebGPUBackend).isWebGPUBackend) throw new Error("The live material requires WebGPU.");
    const device = (renderer.backend as WebGPUBackend).device;
    let pipelines = 0;
    let coveragePipelines = 0;
    const createPipeline = device.createRenderPipeline.bind(device);
    device.createRenderPipeline = descriptor => {
      pipelines++;
      if (descriptor.multisample?.count === 4 && descriptor.multisample.alphaToCoverageEnabled) coveragePipelines++;
      return createPipeline(descriptor);
    };
    const materialCalls: number[] = [];
    const materialSymbol = new RegExp(`\\bms_material_${description.wgsl.id}\\s*\\(`, "g");
    const createShader = device.createShaderModule.bind(device);
    device.createShaderModule = descriptor => {
      const occurrences = descriptor.code.match(materialSymbol)?.length ?? 0;
      if (occurrences) materialCalls.push(occurrences - 1); // The declaration itself is one occurrence.
      return createShader(descriptor);
    };
    const { material, setParameters, setSeeds } = bindWgslMaterial(description.wgsl, description.parameters, { seeds: description.wgslSeeds });
    const geometry = new PlaneGeometry(2, 2);
    const target = new RenderTarget(size, size, { type: FloatType, count: 2 });
    target.textures[0].name = "output";
    target.textures[1].name = "channels";
    renderer.setRenderTarget(target);
    // One FP32 channel attachment covers all readbacks without increasing the device's
    // color-attachment bytes per sample. The diagnostic uniform keeps the same pipeline.
    const readout = uniform(0, "uint");
    renderer.setMRT(mrt({ output, channels: select(readout.equal(1), vec4(roughness, metalness, 0, 1),
      select(readout.equal(2), vec4(emissive, 1), diffuseColor)) }));
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.z = 3;
    const scene = new Scene();
    const light = new DirectionalLight(0xffffff, 2);
    light.position.set(0.1, 0.2, 1);
    scene.add(new Mesh(geometry, material), light);

    const pixelsAt = (buffer: ArrayBufferView) => {
      if (!(buffer instanceof Float32Array)) throw new Error("The GPU did not return float color channels.");
      return pixels.map(([x, y]) => Array.from(buffer.subarray((y * size + x) * 4, (y * size + x) * 4 + 3)));
    };
    device.pushErrorScope("validation");
    try {
      const draws = [];
      for (const [index, frame] of frames.entries()) {
        const next = descriptions[index];
        if (next.wgsl.id !== description.wgsl.id) throw new Error("Changing a seed should keep the source identity.");
        setParameters(frame.parameters);
        setSeeds(next.wgslSeeds ?? {});
        readout.value = 0;
        renderer.render(scene, camera);
        const [lit, albedo] = await Promise.all([
          renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, 0),
          renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, 1),
        ]);
        readout.value = 1;
        renderer.render(scene, camera);
        const properties = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, 1);
        readout.value = 2;
        renderer.render(scene, camera);
        const emission = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size, 1);
        draws.push({ lit: pixelsAt(lit), baseColor: pixelsAt(albedo), properties: pixelsAt(properties).map(value => value.slice(0, 2)),
          emissive: pixelsAt(emission), keys: next.wgslSeeds, pipelines, programs: renderer.info.memory.programs });
      }
      renderer.setMRT(null);
      const opacity = await drawOpacity(renderer, compiler, project, frames.length + 1);
      const resources = await drawResourcePrograms(renderer, compiler, project, images, frames.length + 5);
      const receiver = await drawReceiver(renderer, compiler, project, frames.length + 9);
      const softThreshold = await drawSoftThreshold(renderer, compiler, project, frames.length + 10);
      const layeredSurface = await drawLayeredSurface(renderer, compiler, project, frames.length + 11);
      const packedZones = await drawPackedZones(renderer, compiler, project, frames.length + 12);
      const layerProjection = await drawLayeredProjection(renderer, compiler, project, frames.length + 13);
      return { backend: "webgpu", shader: description.wgsl, draws, materialCalls, opacity, coveragePipelines, resources, receiver, softThreshold, layeredSurface, packedZones, layerProjection };
    } finally {
      const validation = await device.popErrorScope();
      renderer.setRenderTarget(null);
      renderer.setMRT(null);
      geometry.dispose();
      material.dispose();
      target.dispose();
      light.dispose();
      if (validation) throw new Error(validation.message);
    }
  } finally {
    compiler.close();
    renderer.dispose();
  }
}
