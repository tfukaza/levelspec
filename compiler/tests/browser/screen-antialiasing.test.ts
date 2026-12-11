import assert from "node:assert/strict";
import test from "node:test";
import { Color, MeshBasicMaterial, Object3D, PerspectiveCamera, RenderTarget, Scene, Texture, Vector3, type Vector2, type WebGLRenderer } from "three";
import { NodeMaterial, PassNode, type NodeBuilder } from "three/webgpu";
import { mrt, uniform, vec4 } from "three/tsl";
import { WebGpuPost, type ScreenEffect } from "../../adapters/three/src/core/post.webgpu.ts";
import { graphicsSceneSamples, sceneSampleCount, webGpuDisplayAa, webGpuRendererSamples } from "../../adapters/three/src/core/screenAntialiasing.ts";
import { withMaterialScreenLayers } from "../../adapters/three/src/core/screenLayers.webgpu.ts";
import { resolveRenderProfile } from "../../adapters/three/src/renderProfile.ts";
import { displayColorAdjustment, parsePostProcessingProfile, postAntialiasing, postDisplayAntialiasing, readPostProcessingQuery,
  writePostProcessingQuery } from "../../adapters/three/src/postProcessing.ts";
import { overlapOutlineStage } from "../../adapters/three/src/webgpu/overlapOutline.ts";
import { FoliageBlur } from "../../browser/renderer/foliage-blur.ts";
import { StrokeEdges } from "../../browser/renderer/stroke-edges.ts";

test("graphics samples and the legacy display diagnostic remain independent", () => {
  for (const [preset, samples] of [["very-low", 1], ["low", 1], ["medium", 1], ["high", 4]] as const) {
    const graphics = resolveRenderProfile({ version: 1, quality: preset }, new URLSearchParams("aa=off"));
    assert.equal(graphics.diagnostics.effects.displayAA, false);
    assert.equal(graphicsSceneSamples(graphics.parameters.gpu.antialiasing, graphics.platform), samples);
  }
  assert.equal(webGpuRendererSamples("none", "baseline"), 0);
  assert.equal(webGpuRendererSamples("display", "baseline"), 0);
  assert.equal(webGpuRendererSamples("msaa", "baseline"), 4);
  assert.equal(sceneSampleCount(1, [{ samples: 1 }, {}, { samples: 4 }]), 4);
  assert.equal(sceneSampleCount(4, []), 4);
});

test("smooth chooses coverage independently of FXAA", () => {
  assert.equal(webGpuRendererSamples("smooth", "desktop-web"), 4);
  assert.equal(webGpuRendererSamples("smooth", "phone-wifi"), 0);
  assert.equal(webGpuRendererSamples("smooth", "phone-cellular"), 0);
  assert.equal(webGpuDisplayAa("smooth", true), false);
  assert.equal(webGpuDisplayAa("smooth", false), false);
  assert.equal(webGpuDisplayAa("msaa", true), true);
  assert.equal(webGpuDisplayAa("msaa", false), false);
});

test("the portable profile inherits resolved AA and accepts diagnostics overrides", () => {
  const query = new URLSearchParams();
  const authored = parsePostProcessingProfile({ version: 1, smoothStrength: 1, crtStrength: .7,
    colorAdjustment: { saturation: 0, shadowLift: .28 } });
  writePostProcessingQuery(query, authored);
  const profile = readPostProcessingQuery(query);
  assert.deepEqual(profile, authored);
  assert.equal(postAntialiasing(profile, "none"), "none");
  assert.equal(postAntialiasing(profile, "msaa"), "msaa");
  assert.equal(postAntialiasing({ version: 1, antialiasing: "fxaa" }, "none"), "display");
  assert.equal(postAntialiasing({ version: 1, antialiasing: "fxaa" }, "none", "msaa"), "msaa");
  assert.equal(postDisplayAntialiasing("smooth", false), undefined);
  assert.equal(displayColorAdjustment(profile)?.shadowLift, .28);
  assert.equal(profile?.crtStrength, .7);
  assert.equal(parsePostProcessingProfile({ version: 1, crtStrength: 0 }).crtStrength, 0);
  for (const value of [-0.1, 1.1, Infinity, NaN, null, "1"]) {
    assert.throws(() => parsePostProcessingProfile({ version: 1, crtStrength: value }), /CRT strength/);
  }
  assert.equal(displayColorAdjustment({ version: 1, colorAdjustment: { shadowLift: 0 } }), undefined);
  assert.throws(() => parsePostProcessingProfile({ version: 2 }), /version/);
  assert.throws(() => parsePostProcessingProfile({ version: 1, smoothStrength: 1.01 }), /strength/);
  assert.throws(() => parsePostProcessingProfile({ version: 1, colorAdjustment: { saturation: 3 } }), /saturation/);
  assert.throws(() => parsePostProcessingProfile({ version: 1, colorAdjustment: { shadowLift: 1.01 } }), /shadowLift/);
});

function postFixture(samples: number, requested: 1 | 4) {
  const scene = new Scene(), camera = new PerspectiveCamera();
  const targets: { active: RenderTarget | null; output: RenderTarget | null } = { active: null, output: null };
  const draws: unknown[] = [];
  const renderer = { samples, xr: { enabled: false },
    getRenderTarget: () => targets.active, getOutputRenderTarget: () => targets.output,
    getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    getMRT: () => null, getPixelRatio: () => 1, getScissorTest: () => false, getRenderObjectFunction: () => null,
    getClearColor: (color: Color) => color.set(0), getClearAlpha: () => 1,
    render(object: unknown) { draws.push(object); },
  } as unknown as ConstructorParameters<typeof WebGpuPost>[0];
  return { scene, renderer, targets, draws, post: new WebGpuPost(renderer, scene, camera, requested) };
}

test("material layers borrow only the current pass declarations and restore prior outputs", t => {
  const material = new NodeMaterial();
  t.after(() => material.dispose());
  const before = material.mrtNode = mrt({ custom: vec4(3) });
  let active = mrt({ requested: vec4(0) });
  const builder = { renderer: { getMRT: () => active } } as unknown as NodeBuilder;
  const layers = new Map([["requested", vec4(0.5)], ["inactive", vec4(1)]]);
  const error = Error("Interrupted material setup");
  assert.throws(() => withMaterialScreenLayers(material, builder, layers, () => {
    assert.equal(material.mrtNode?.get("requested"), layers.get("requested"));
    assert.equal(material.mrtNode?.get("custom"), before.get("custom"));
    assert.equal(material.mrtNode?.has("inactive"), false);
    throw error;
  }), error);
  assert.equal(material.mrtNode, before);
  active = mrt({ unrelated: vec4(0) });
  withMaterialScreenLayers(material, builder, layers, () => assert.equal(material.mrtNode, before));
});

test("no-stage rendering uses the direct target only if its samples agree", () => {
  const { post, renderer, scene, draws, targets } = postFixture(4, 1);
  const native = new RenderTarget(1, 1, { samples: 0 });
  const external = new RenderTarget(1, 1, { samples: 4 });
  try {
    post.render();
    assert.notEqual(draws.at(-1), scene, "a four-sample borrowed canvas needs an explicit one-sample resolve");
    targets.output = native;
    post.render();
    assert.equal(draws.at(-1), scene, "a one-sample host output target can draw directly");
    targets.active = external;
    post.render();
    assert.notEqual(draws.at(-1), scene, "an active target takes priority over the renderer's output target");
    assert.equal(renderer.samples, 4, "the borrowed renderer keeps its canvas samples");
  } finally { post.dispose(); native.dispose(); external.dispose(); }
});

test("the graph allocates declared layers once and identifies invalid readers", () => {
  const { post } = postFixture(0, 1);
  const neutral = uniform(0);
  const builds: { samples: number | undefined; names: string[] }[] = [];
  let disposals = 0;
  const keepSharp: ScreenEffect = { name: "line-filter", layers: { keepSharp: { value: vec4(neutral, 0, 0, 1) } },
    display(color, pass, own, layer) {
      const mask = layer("keepSharp");
      assert.equal(mask.value.name, "keepSharp");
      builds.push({ samples: pass.options.samples, names: pass.renderTarget.textures.map(texture => texture.name) });
      own({ dispose() { disposals++; } });
      return color;
    } };
  post.use(keepSharp).render();
  neutral.value = 1;
  post.use(keepSharp).render();
  assert.deepEqual(builds, [{ samples: 0, names: ["output", "keepSharp"] }]);
  assert.equal(disposals, 0);
  post.use({ name: "geometryAA", samples: 4 }).render();
  assert.deepEqual(builds.at(-1), { samples: 4, names: ["output", "keepSharp"] });
  post.remove("geometryAA");
  post.render();
  assert.deepEqual(builds.at(-1), { samples: 0, names: ["output", "keepSharp"] });
  post.remove("line-filter");
  assert.equal(disposals, 3);
  post.use({ name: "broken-filter", display(color, _scene, _own, layer) { layer("missingMask"); return color; } });
  assert.throws(() => post.render(), /broken-filter.*undeclared layer missingMask/);
  post.remove("broken-filter");
  post.dispose();
});

test("a shared HDR effect reads scene depth before the output stages", () => {
  const { post } = postFixture(4, 4);
  const order: string[] = [];
  post.register({ name: "grade", display(color) { order.push("display"); return color; } });
  post.register({ name: "occlusion", toneMapped(color) { order.push("toneMapped"); return color; } });
  post.register({ name: "depth-effect", hdr(color, pass, _own, layer) {
    assert.equal(layer("depth").value, pass.renderTarget.depthTexture);
    assert.equal(pass.options.samples, 4);
    order.push("hdr");
    return color;
  } });
  assert.throws(() => post.register({ name: "occlusion" }), /Duplicate screen effect occlusion/);
  try {
    post.render();
    assert.deepEqual(order, ["hdr", "toneMapped", "display"]);
  } finally { post.dispose(); }
});

test("outline depth matches the main scene samples even on a differently sampled host", () => {
  for (const hostSamples of [1, 4] as const) {
    const { post } = postFixture(hostSamples === 4 ? 0 : 4, hostSamples);
    const stage = overlapOutlineStage({ specular: false, exclusions: true, compact: true, cull: true, debug: false });
    const samples = new Map<string, number | undefined>();
    post.use({ name: "overlap-outline", toneMapped(color, pass, own, layer) {
      samples.set("color", pass.options.samples);
      return stage(color, pass, resource => {
        if (resource instanceof PassNode) samples.set("selectedDepth", resource.options.samples);
        return own(resource);
      }, layer);
    } });
    post.render();
    assert.deepEqual([...samples], [["color", hostSamples === 4 ? 4 : 0], ["selectedDepth", hostSamples === 4 ? 4 : 0]]);
    post.dispose();
  }
});

test("foliage diagnostics restore color writes and occluders when capture fails", () => {
  const camera = new PerspectiveCamera();
  const scene = new Scene();
  const bark = new Object3D(), hiddenHull = new Object3D();
  bark.userData.foliage = { family: "bark" };
  hiddenHull.userData.foliage = { family: "hull" };
  hiddenHull.visible = false;
  scene.add(bark, hiddenHull);
  const background = new Color(0x987654), override = new MeshBasicMaterial();
  scene.background = background;
  scene.overrideMaterial = override;
  const previous = new RenderTarget(2, 2);
  const clear = new Color(0x654321);
  let target: RenderTarget | null = previous, alpha = .5;
  let colorWrite = true, locked = false;
  let firstDraw: (() => void) | undefined;
  const targets = new Map<RenderTarget, number>();
  const renderer = {
    autoClear: true,
    extensions: { has: () => false },
    getDrawingBufferSize: (size: Vector2) => size.set(8, 8),
    getRenderTarget: () => target,
    setRenderTarget(value: RenderTarget | null) {
      target = value;
      if (!value || value === previous || targets.has(value)) return;
      targets.set(value, 0);
      value.addEventListener("dispose", () => targets.set(value, targets.get(value)! + 1));
    },
    getClearColor: (color: Color) => color.copy(clear),
    getClearAlpha: () => alpha,
    setClearColor(color: Color | number, opacity: number) { clear.set(color); alpha = opacity; },
    clear() {},
    state: { buffers: { color: {
      setMask(value: boolean) { if (!locked) colorWrite = value; },
      setLocked(value: boolean) { locked = value; },
    } } },
    render() { firstDraw?.(); },
  } as unknown as WebGLRenderer;
  const brush = new Texture(), anchor = new Vector3(0, 0, -2);
  const blur = new FoliageBlur(renderer, .25);
  const strokes = new StrokeEdges(renderer, brush, { band: .4, amount: 1, tile: .4, bite: 0, bands: 3 });
  const failed = new Error("occluder draw failed");
  const drawBlur = () => blur.render(scene, camera, anchor);
  const drawStrokes = () => strokes.render(scene, camera, anchor, .4);
  const expected = [
    { draw: drawBlur, during() { assert.equal(locked, true); assert.equal(colorWrite, false); } },
    { draw: drawStrokes, during() { assert.equal(bark.visible, false); assert.notEqual(scene.overrideMaterial, override); } },
  ];
  try {
    for (const { draw, during } of expected) {
      firstDraw = () => { during(); throw failed; };
      assert.throws(draw, failed);
      assert.equal(locked, false);
      assert.equal(colorWrite, true);
      assert.equal(bark.visible, true);
      assert.equal(hiddenHull.visible, false);
      assert.equal(scene.background, background);
      assert.equal(scene.overrideMaterial, override);
      assert.equal(target, previous);
      assert.equal(clear.getHex(), 0x654321);
      assert.equal(alpha, .5);
      assert.equal(renderer.autoClear, true);
      firstDraw = undefined;
      draw();
    }
  } finally {
    blur.dispose();
    strokes.dispose();
    override.dispose();
    brush.dispose();
    previous.dispose();
  }
  assert.deepEqual([...targets.values()], [1, 1, 1, 1, 1, 1]);
});
