import { DataTexture, FloatType, Mesh, MeshBasicMaterial, NearestFilter, OrthographicCamera, PerspectiveCamera, PlaneGeometry, RenderTarget, Scene, WebGLRenderer } from "three";
import { MeshBasicNodeMaterial, WebGPUBackend, WebGPURenderer } from "three/webgpu";
import { texture, uv, vec4 } from "three/tsl";
import { displayLineFilterStage } from "../../adapters/three/src/core/displayLineFilter.webgpu.ts";
import { DEFAULT_OCCLUSION, DEFAULT_SHADOW } from "../../adapters/three/src/style.ts";
import { applyPostProcessingProfile } from "../../adapters/three/src/core/postProfile.webgpu.ts";
import { horizonOcclusionStage } from "../../adapters/three/src/core/horizonOcclusion.webgpu.ts";
import { WebGlDisplayPost } from "../../adapters/three/src/core/displayPost.webgl.ts";
import { WebGpuPost, type ScreenEffect } from "../../adapters/three/src/core/post.webgpu.ts";

const size = 64;
const byteCount = size * size * 4;
type Expose = (x: number, y: number) => boolean;

function differences(reference: Float32Array, filtered: Float32Array) {
  let changed = 0, max = 0;
  for (let i = 0; i < reference.length; i += 4) {
    const error = Math.abs(reference[i] - filtered[i]);
    if (error > .0005) changed++;
    max = Math.max(max, error);
    if (reference[i + 3] !== filtered[i + 3]) {
      throw Error(`The line stage changed coverage alpha at ${i / 4}: ${reference.slice(i, i + 4)} -> ${filtered.slice(i, i + 4)}.`);
    }
  }
  return { changed, max };
}

// Supersample the analytic contour, on the same texture-coordinate axis as the captured input.
function stepError(before: Float32Array, after: Float32Array, expose: Expose) {
  let light = -Infinity, dark = Infinity;
  for (let index = 0; index < before.length; index += 4) {
    light = Math.max(light, before[index]);
    dark = Math.min(dark, before[index]);
  }
  const matches = (flip: boolean) => {
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if ((before[(y * size + x) * 4] > (dark + light) / 2) !== expose(x + .5, flip ? size - y - .5 : y + .5)) return false;
    }
    return true;
  };
  const flip = !matches(false);
  if (light <= dark || (flip && !matches(true))) throw Error("The step's capture did not retain its authored shape.");
  let original = 0, improved = 0;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let coverage = 0;
    for (let sy = 0; sy < 32; sy++) for (let sx = 0; sx < 32; sx++) {
      const row = y + (sy + .5) / 32;
      if (expose(x + (sx + .5) / 32, flip ? size - row : row)) coverage++;
    }
    const ref = dark + (light - dark) * coverage / 1024;
    original += Math.abs(ref - before[(y * size + x) * 4]);
    improved += Math.abs(ref - after[(y * size + x) * 4]);
  }
  return { original: original / (size * size), improved: improved / (size * size) };
}

type Filter = "off" | "smooth" | "extra" | "protected";
type Draw = (filter: Filter) => Promise<Float32Array>;

function paintFixture(source: DataTexture, expose: Expose) {
  const data = source.image.data as Uint8Array;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    data.fill(expose(x + .5, y + .5) ? 230 : 25, i, i + 3);
    data[i + 3] = 153;
  }
  source.needsUpdate = true;
}

async function verifyFilter(source: DataTexture, draw: Draw, supportsKeepSharp: boolean) {
  const lines = [];
  for (const angle of [0, .58, 1, 2.71, Infinity]) for (const bright of [true, false]) {
    paintFixture(source, (x, y) => {
      const distance = Number.isFinite(angle) ? x - 32.14 - angle * (y - 32.14) : y - 32.14;
      const inside = Math.abs(distance) < .5 * (Number.isFinite(angle) ? Math.max(1, angle) : 1);
      return inside === bright;
    });
    const original = await draw("off");
    if (!original.some((value, index) => index % 4 === 0 && Math.abs(value - original[0]) > .1)
      || original[3] <= 0 || original[3] >= 1) throw Error("The reference must contain a visible translucent line.");
    for (const filter of ["smooth", "extra"] as const) {
      const delta = differences(original, await draw(filter));
      if (delta.changed) throw Error(`${filter} changed a ${bright ? "bright" : "dark"} line at ${angle}.`);
      lines.push({ angle: String(angle), bright, filter, ...delta });
    }
  }
  const steps = [];
  for (const angle of [.16, .27, .58, 1, 1.23, 2.71]) {
    const expose: Expose = (x, y) => x > 32.52 + angle * (y - 32.14);
    paintFixture(source, expose);
    const original = await draw("off"), filtered = await draw("smooth"), extra = await draw("extra");
    const delta = differences(original, filtered);
    const masked = supportsKeepSharp ? differences(original, await draw("protected")) : undefined;
    const error = stepError(original, filtered, expose), stronger = stepError(original, extra, expose);
    if (!delta.changed || masked?.changed || !(error.improved < error.original && stronger.improved < stronger.original)) {
      throw Error(`Step ${angle} did not improve: ${JSON.stringify({ delta, masked, error, stronger })}.`);
    }
    steps.push({ angle, ...delta, masked, ...error, extra: stronger.improved });
  }
  const total = (key: "extra" | "improved") => steps.reduce((sum, step) => sum + step[key], 0);
  if (!(total("extra") < total("improved"))) throw Error("Extra Smooth should reduce overall stair coverage error.");
  return { lines, steps };
}

export async function validateLineFilter() {
  const renderer = new WebGPURenderer({ samples: 0 });
  const data = new Uint8Array(byteCount);
  const source = new DataTexture(data, size, size);
  source.minFilter = source.magFilter = NearestFilter;
  const material = new MeshBasicNodeMaterial({ toneMapped: false, transparent: true, depthWrite: false });
  const paint = texture(source, uv());
  material.colorNode = paint.rgb;
  material.opacityNode = paint.a;
  const geometry = new PlaneGeometry(2, 2), screen = new Mesh(geometry, material);
  const scene = new Scene().add(screen);
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  const target = new RenderTarget(size, size, { type: FloatType, depthBuffer: false });
  const post = new WebGpuPost(renderer, scene, camera, 1);
  const effects: Record<Filter, ScreenEffect> = {
    off: { name: "line", display: color => color },
    smooth: { name: "line", display: displayLineFilterStage() },
    extra: { name: "line", display: displayLineFilterStage(undefined, 1) },
    protected: { name: "line", layers: { keepSharp: { value: vec4(1, 0, 0, 1), format: "r16float" } },
      display: displayLineFilterStage("keepSharp", 1) },
  };
  try {
    await renderer.init();
    const backend = renderer.backend as WebGPUBackend & { device: GPUDevice };
    if (!backend.isWebGPUBackend) throw Error("The line experiment requires WebGPU.");
    const device = backend.device;
    renderer.setSize(size, size);
    renderer.setRenderTarget(target);
    const draw: Draw = async filter => {
      device.pushErrorScope("validation");
      try {
        post.use(effects[filter]).render();
        const readback = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
        const values = new Float32Array(readback.buffer, readback.byteOffset, readback.byteLength / 4);
        if (values.length !== byteCount) throw Error(`Unexpected output shape ${values.length}.`);
        return values.slice();
      } finally {
        const error = await device.popErrorScope();
        if (error) throw Error(error.message);
      }
    };
    const { vendor, architecture, isFallbackAdapter } = device.adapterInfo ?? {};
    return { adapter: { vendor, architecture, isFallbackAdapter }, ...await verifyFilter(source, draw, true),
      cache: await verifyCachedLineCenter(renderer), webgl: await validateWebGlLineFilter() };
  } finally {
    renderer.setRenderTarget(null);
    post.dispose();
    target.dispose();
    geometry.dispose();
    material.dispose();
    source.dispose();
    if (renderer.initialized) await renderer.dispose();
  }
}

async function validateWebGlLineFilter() {
  const renderer = new WebGLRenderer({ alpha: true, antialias: false });
  const source = new DataTexture(new Uint8Array(byteCount), size, size);
  const geometry = new PlaneGeometry(2, 2), material = new MeshBasicMaterial({ map: source, toneMapped: false, transparent: true });
  const scene = new Scene().add(new Mesh(geometry, material));
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 1;
  renderer.setSize(size, size);
  const settings = { edgeBlur: false, displayAA: false };
  const smooth = new WebGlDisplayPost(settings), extra = new WebGlDisplayPost(settings, { version: 1, smoothStrength: 1 });
  try {
    const gl = renderer.getContext(), bytes = new Uint8Array(byteCount);
    return await verifyFilter(source, async filter => {
      renderer.render(scene, camera);
      if (filter === "smooth" || filter === "extra") (filter === "smooth" ? smooth : extra).apply(renderer, "smooth");
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      if (gl.getError() !== gl.NO_ERROR) throw Error("WebGL line filter failed.");
      return Float32Array.from(bytes, value => value / 255);
    }, false);
  } finally {
    extra.dispose();
    smooth.dispose();
    source.dispose();
    geometry.dispose();
    material.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}

/** Readback comparison for the full-precision center, rounded neighbors and source scheduling. */
export async function verifyCachedLineCenter(renderer: WebGPURenderer) {
  const data = new Uint8Array(byteCount);
  const source = new DataTexture(data, size, size);
  source.magFilter = source.minFilter = NearestFilter;
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: true });
  const pigment = texture(source, uv());
  material.colorNode = pigment.rgb;
  material.opacityNode = pigment.a;
  const geometry = new PlaneGeometry(1.35, 1.35);
  const scene = new Scene().add(new Mesh(geometry, material));
  const camera = new PerspectiveCamera(60, 1, .05, 10);
  camera.position.z = 1.4;
  const contact = new Mesh(geometry, material);
  contact.position.set(.32, -.2, .16);
  contact.rotation.y = .27;
  contact.scale.set(.4, .62, 1);
  scene.add(contact);
  const target = new RenderTarget(size, size, { type: FloatType, depthBuffer: false });
  const previous = renderer.getRenderTarget(), clearAlpha = renderer.getClearAlpha();
  async function draw(cached: boolean, horizon: boolean, protectedLine: boolean) {
    const post = new WebGpuPost(renderer, scene, camera, 4);
    if (horizon) {
      const settings = { ...DEFAULT_OCCLUSION, enabled: true, radius: .3, thickness: .35 };
      post.use({ name: "ao", toneMapped: horizonOcclusionStage(settings, .85, DEFAULT_SHADOW) });
    }
    const keep = protectedLine ? "keepSharp" : undefined;
    if (keep) post.use({ name: keep, layers: { [keep]: { value: vec4(1, 0, 0, 1), format: "r16float" } } });
    applyPostProcessingProfile(post, { version: 1, smoothStrength: 1, colorAdjustment: { shadowLift: .6 } }, "smooth", keep, cached);
    try {
      post.render();
      const bytes = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
      return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4).slice();
    } finally { post.dispose(); }
  }
  let channels = 0, different = 0, maxDifference = 0, alphaChanges = 0;
  try {
    renderer.setRenderTarget(target);
    renderer.setClearAlpha(.375);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const step = x > 31.51 + .57 * (y - 31.5);
      data[i] = step ? 193 : 24; data[i + 1] = (x * 7 + y * 3) & 255;
      data[i + 2] = 89 + ((x + y) & 15); data[i + 3] = (x < 28) ? 153 : 255;
    }
    source.needsUpdate = true;
    const references: Float32Array[] = [];
    for (const horizon of [false, true]) for (const protectedLine of [false, true]) {
      const a = await draw(false, horizon, protectedLine), b = await draw(true, horizon, protectedLine);
      if (!a.some((v, i) => i % 4 === 0 && Math.abs(v - a[0]) > .12)) throw Error("Missing line-filter content.");
      if (!horizon && (a[3] !== .375 || !a.some((v, i) => i % 4 === 3 && v > .45 && v < .99))) {
        throw Error("Missing clear or translucent coverage.");
      }
      references.push(a);
      for (let i = 0; i < a.length; i++) {
        channels++;
        const delta = Math.abs(a[i] - b[i]);
        if (!Number.isFinite(delta)) throw Error("Nonfinite line-filter readback.");
        if (delta > 0) different++;
        if (i % 4 === 3 && delta > 0) alphaChanges++;
        maxDifference = Math.max(maxDifference, delta);
      }
    }
    if (alphaChanges || maxDifference > 1e-6) throw Error(`Cached line center changed ${different} channels, max ${maxDifference}, alpha ${alphaChanges}.`);
    const changedPixels = (b: Float32Array) => {
      let changed = 0;
      for (let i = 0; i < b.length; i += 4) if (Math.abs(references[0][i] - b[i]) > 1e-5) changed++;
      return changed;
    };
    const filteredPixels = changedPixels(references[1]), occludedPixels = changedPixels(references[2]);
    if (!filteredPixels || !occludedPixels) throw Error("The line-filter reference must exercise both AA and AO.");
    return { channels, different, maxDifference, alphaChanges, filteredPixels, occludedPixels };
  } finally {
    renderer.setRenderTarget(previous); renderer.setClearAlpha(clearAlpha);
    geometry.dispose(); material.dispose(); source.dispose(); target.dispose();
  }
}
