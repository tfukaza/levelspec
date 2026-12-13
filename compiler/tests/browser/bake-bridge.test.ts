import test from "node:test";
import assert from "node:assert/strict";
import * as THREE from "three";
import { BakeBridge, bridgeAtlasMaps, mipSizes } from "../../browser/renderer/bake-bridge.webgpu.ts";
import type { AtlasMaps } from "../../browser/renderer/bake.ts";
import { bakedLiveOperations, evaluateScalarGlsl } from "../../browser/renderer/live-arguments.ts";

/** What a level of a baked texture holds in the fake: each channel names the texture, the level and the texel. */
const texel = (id: number, level: number, index: number, channel: number) => (id * 50 + level * 10 + index + channel) % 200;

/** A WebGL2 context reduced to what the read-back uses: render-target levels read into pixel buffers behind a fence. */
function fakeWebGl(readType: "half" | "float", { waits = 2 } = {}) {
  const constants = { FRAMEBUFFER: 1, COLOR_ATTACHMENT0: 2, TEXTURE_2D: 3, PIXEL_PACK_BUFFER: 4, STREAM_READ: 5, RGBA: 6, UNSIGNED_BYTE: 7,
    HALF_FLOAT: 8, FLOAT: 9, IMPLEMENTATION_COLOR_READ_TYPE: 10, IMPLEMENTATION_COLOR_READ_FORMAT: 11, SYNC_GPU_COMMANDS_COMPLETE: 12,
    TIMEOUT_EXPIRED: 13, CONDITION_SATISFIED: 14 };
  let attached: { id: number; level: number } | undefined, bound: { bytes: ArrayBuffer } | undefined, left = waits;
  const live = new Set<object>();
  const gl = {
    ...constants, lost: false,
    createFramebuffer: () => ({}), deleteFramebuffer() {},
    framebufferTexture2D(_target: number, _attachment: number, _kind: number, handle: { id: number } | null, level: number) {
      attached = handle ? { id: handle.id, level } : undefined;
    },
    getParameter: (name: number) => name === constants.IMPLEMENTATION_COLOR_READ_FORMAT ? constants.RGBA
      : readType === "half" ? constants.HALF_FLOAT : constants.FLOAT,
    createBuffer() { const buffer = { bytes: new ArrayBuffer(0) }; live.add(buffer); return buffer; },
    deleteBuffer(buffer: object) { live.delete(buffer); },
    bindBuffer(_target: number, buffer: { bytes: ArrayBuffer } | null) { bound = buffer ?? undefined; },
    bufferData(_target: number, bytes: number) { bound!.bytes = new ArrayBuffer(bytes); },
    readPixels(_x: number, _y: number, width: number, height: number, _format: number, type: number) {
      const count = width * height * 4, { id, level } = attached!;
      const values = Array.from({ length: count }, (_, index) => texel(id, level, index >> 2, index & 3));
      const view = type === constants.FLOAT ? new Float32Array(bound!.bytes) : type === constants.HALF_FLOAT ? new Uint16Array(bound!.bytes) : new Uint8Array(bound!.bytes);
      values.forEach((value, index) => { view[index] = type === constants.FLOAT ? value / 100 : type === constants.HALF_FLOAT ? THREE.DataUtils.toHalfFloat(value / 100) : value; });
    },
    fenceSync: () => ({}), deleteSync() {}, flush() {},
    clientWaitSync: () => left-- > 0 ? constants.TIMEOUT_EXPIRED : constants.CONDITION_SATISFIED,
    getBufferSubData(_target: number, _offset: number, target: ArrayBufferView) {
      new Uint8Array(target.buffer, target.byteOffset, target.byteLength).set(new Uint8Array(bound!.bytes));
    },
    isContextLost() { return this.lost; },
  };
  const handles = new Map<THREE.Texture, { id: number }>();
  const renderer = { getContext: () => gl, state: { bindFramebuffer() {} }, properties: { get: (texture: THREE.Texture) => ({ __webglTexture: handles.get(texture) }) } };
  const target = (id: number, width: number, height: number, type: THREE.TextureDataType, filter: THREE.MinificationTextureFilter = THREE.LinearMipmapLinearFilter) => {
    const texture = new THREE.Texture();
    texture.isRenderTargetTexture = true;
    texture.image = { width, height };
    texture.type = type; texture.format = THREE.RGBAFormat; texture.minFilter = filter;
    handles.set(texture, { id });
    return texture;
  };
  let reads = 0;
  const readPixels = gl.readPixels;
  gl.readPixels = function (...args: Parameters<typeof readPixels>) { reads++; return readPixels.apply(this, args); };
  return { gl, renderer: renderer as unknown as THREE.WebGLRenderer, target, buffers: live, reads: () => reads };
}

function maps(fake: ReturnType<typeof fakeWebGl>, normal: THREE.Texture): AtlasMaps {
  const baseColor = fake.target(1, 4, 2, THREE.UnsignedByteType);
  baseColor.colorSpace = THREE.SRGBColorSpace;
  return { baseColor, properties: fake.target(2, 4, 2, THREE.UnsignedByteType), normal,
    emissive: fake.target(3, 4, 2, THREE.HalfFloatType), live: { "gpu-live-0": fake.target(4, 4, 2, THREE.HalfFloatType, THREE.LinearFilter) } } as unknown as AtlasMaps;
}

test("a mip chain halves each side to a texel and stops at the first level without mips", () => {
  assert.deepEqual(mipSizes(4, 2, true), [{ width: 4, height: 2 }, { width: 2, height: 1 }, { width: 1, height: 1 }]);
  assert.deepEqual(mipSizes(4, 2, false), [{ width: 4, height: 2 }]);
});

for (const readType of ["half", "float"] as const) {
  test(`baked maps reach WebGPU with every level the bake made, read as ${readType === "half" ? "half floats" : "floats"} where the driver offers them`, async () => {
    const fake = fakeWebGl(readType);
    const normal = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const bridged = (await bridgeAtlasMaps(fake.renderer, maps(fake, normal), () => true))!;
    assert.ok(bridged);
    const base = bridged.baseColor as THREE.DataTexture;
    assert.equal(base.mipmaps.length, 3, "the bake's own mips are kept (a cutout's coverage-keeping levels included)");
    assert.equal(base.generateMipmaps, false, "and never made again");
    assert.equal(base.colorSpace, THREE.SRGBColorSpace);
    assert.equal(base.minFilter, THREE.LinearMipmapLinearFilter);
    const [, second] = base.mipmaps as unknown as { data: Uint8Array; width: number; height: number }[];
    assert.deepEqual([second.width, second.height], [2, 1]);
    assert.equal(second.data[5], texel(1, 1, 1, 1), "each level holds what the bake drew into that level");
    const emissive = bridged.emissive as THREE.DataTexture;
    assert.equal(emissive.type, THREE.HalfFloatType);
    const level = (emissive.mipmaps as unknown as { data: Uint16Array }[])[0].data;
    assert.ok(level instanceof Uint16Array);
    assert.ok(Math.abs(THREE.DataUtils.fromHalfFloat(level[6]) - texel(3, 0, 1, 2) / 100) < 1e-2);
    const live = bridged.live["gpu-live-0"] as THREE.DataTexture;
    assert.equal(live.mipmaps.length, 0, "a map sampled without mips is read at its first level");
    assert.equal(bridged.normal, normal, "a map that is not a render target is shared as it is");
    assert.equal(fake.buffers.size, 0, "every pixel buffer is released");
    let disposed = 0;
    for (const texture of [base, emissive, live, normal]) texture.addEventListener("dispose", () => disposed++);
    bridged.dispose();
    assert.equal(disposed, 3, "only the copies are disposed with the bridged maps");
  });
}

test("a bake superseded or a context lost while its maps are read gives nothing and keeps no buffer", async () => {
  for (const stop of ["superseded", "lost"] as const) {
    const fake = fakeWebGl("half", { waits: 3 });
    let current = true;
    const reading = bridgeAtlasMaps(fake.renderer, maps(fake, new THREE.Texture()), () => current);
    if (stop === "lost") fake.gl.lost = true; else current = false;
    assert.equal(await reading, null);
    assert.equal(fake.buffers.size, 0);
  }
});

test("meshes whose maps share baked textures share one WebGPU copy of each, released with the last of them", async () => {
  const fake = fakeWebGl("half");
  const normal = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  const first = maps(fake, normal);
  // Graph nodes name what each texture holds (`GraphNode.key`); a second mesh's maps hold the same base color.
  const node = (texture: THREE.Texture, key: string) => ({ texture, key, generation: 1 });
  const nodes = (entries: ReturnType<typeof node>[]) => ({ nodes: new Map(entries.map((entry, index) => [String(index), entry])) });
  first.nodes = nodes([node(first.baseColor, "base"), node(first.properties, "props-a")]) as unknown as AtlasMaps["nodes"];
  const second = maps(fake, normal);
  second.baseColor = first.baseColor;
  second.nodes = nodes([node(first.baseColor, "base"), node(second.properties, "props-b")]) as unknown as AtlasMaps["nodes"];
  const bridge = new BakeBridge(fake.renderer);
  const [a, b] = await Promise.all([bridge.bridge(first, () => true), bridge.bridge(second, () => true)]);
  assert.ok(a && b);
  assert.equal(a.baseColor, b.baseColor, "the shared texture has one copy");
  assert.notEqual(a.properties, b.properties);
  const baseReads = fake.reads();
  let disposed = 0;
  a.baseColor.addEventListener("dispose", () => disposed++);
  a.dispose();
  a.dispose();
  assert.equal(disposed, 0, "a copy stays while another mesh shows it");
  b.dispose();
  assert.equal(disposed, 1, "and goes with the last of them");
  assert.equal(bridge.size, 0);
  // Drawn again, the texture holds other content: another copy, read again.
  first.nodes = nodes([node(first.baseColor, "base-2")]) as unknown as AtlasMaps["nodes"];
  const c = (await bridge.bridge(first, () => true))!;
  assert.ok(fake.reads() > baseReads);
  assert.notEqual(c.baseColor, a.baseColor);
  c.dispose();
  assert.equal(fake.buffers.size, 0);
});

test("a mesh superseded while a read it shares goes on gets nothing, and the other mesh keeps the copy", async () => {
  const fake = fakeWebGl("half", { waits: 3 });
  const shared = maps(fake, new THREE.Texture());
  shared.nodes = { nodes: new Map([["0", { texture: shared.baseColor, key: "base", generation: 1 }]]) } as unknown as AtlasMaps["nodes"];
  const bridge = new BakeBridge(fake.renderer);
  let firstCurrent = true;
  const first = bridge.bridge(shared, () => firstCurrent);
  const second = bridge.bridge(shared, () => true);
  firstCurrent = false;
  assert.equal(await first, null);
  const kept = (await second)!;
  assert.ok(kept.baseColor instanceof THREE.DataTexture);
  kept.dispose();
  assert.equal(bridge.size, 0);
});

test("a baked look's arguments computed from parameters are their values from the current uniforms", () => {
  const uniforms = { ms_p0: { value: 0.75 }, ms_p1: { value: 2 } };
  assert.equal(evaluateScalarGlsl("(ms_p0 * 0.8)", name => uniforms[name as keyof typeof uniforms]?.value), 0.75 * 0.8);
  assert.equal(evaluateScalarGlsl("clamp((ms_p1 - 1.0), 0.0, 0.5)", name => uniforms[name as keyof typeof uniforms]?.value), 0.5);
  assert.equal(evaluateScalarGlsl("pow(max(ms_p1, 0.0), 3.0)", name => uniforms[name as keyof typeof uniforms]?.value), 8);
  assert.equal(evaluateScalarGlsl("mix(1.0, (-1e-1), smoothstep(0.0, 1.0, ms_p0))", name => uniforms[name as keyof typeof uniforms]?.value),
    1 * (1 - 0.84375) + -0.1 * 0.84375);
  for (const unknown of ["texture(ms_p0)", "ms_p0.x", "ms_missing", "(ms_p0", "1.0 / 0.0"]) {
    assert.equal(evaluateScalarGlsl(unknown, name => uniforms[name as keyof typeof uniforms]?.value), undefined, unknown);
  }
  const live = [{ id: "specularBands", arguments: { amount: { glsl: "(ms_p0 * 0.8)" }, mask: { texture: "gpu-live-0", channel: 1, scale: 1, offset: 0 }, floor: { value: 0.1 } } }];
  assert.deepEqual(bakedLiveOperations(live, uniforms), [{ id: "specularBands", arguments: { amount: { value: 0.75 * 0.8 },
    mask: { texture: "gpu-live-0", channel: 1, scale: 1, offset: 0 }, floor: { value: 0.1 } } }]);
  uniforms.ms_p0.value = 0.25;
  assert.equal((bakedLiveOperations(live, uniforms)![0].arguments.amount as { value: number }).value, 0.25 * 0.8, "an edited parameter gives its new value");
  assert.equal(bakedLiveOperations([{ id: "virtualSky", arguments: { amount: { glsl: "ms_missing" } } }], uniforms), null,
    "an argument that cannot be evaluated keeps the mesh on the look that evaluates it per pixel");
});

test("a baked vector argument's lanes become its three components", () => {
  const lane = (channel: number) => ({ texture: "gpu-live-1", channel, scale: 1, offset: 0 });
  const live = [{ id: "bandLuminance", arguments: { "lift.x": lane(2), "lift.y": lane(3), "lift.z": { glsl: "0.5 * ms_p0" }, liftFrom: { value: 0.42 } } }];
  assert.deepEqual(bakedLiveOperations(live, { ms_p0: { value: 0.2 } }), [{ id: "bandLuminance", arguments: {
    lift: { components: [lane(2), lane(3), { value: 0.1 }] }, liftFrom: { value: 0.42 } } }]);
  assert.equal(bakedLiveOperations([{ id: "bandLuminance", arguments: { "lift.x": lane(2), "lift.y": lane(3) } }], {}), null,
    "a vector with a missing lane keeps the mesh on the look that evaluates it per pixel");
});
