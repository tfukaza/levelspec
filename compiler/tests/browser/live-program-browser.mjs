/**
 * Live programs (roadmap stage 5) in a browser: the generated GLSL of a painted program and of one that reads every
 * other render input agrees with the CPU evaluation on a sample grid, and the viewer's program material binds each
 * render input (instance root, tint and random, the placed position, a vertex attribute and its fallback, a scene
 * field and the sun) and draws the ground fields from a ground's own color.
 *
 * The CPU's values come from the engine; write them first:
 *   MATERIAL_LIVE_GLSL_OUTPUT=$PWD/generated/verification/material-live-glsl.json \
 *     cargo test -p superspec-engine --test material_live the_cpu_reference_fixture_is_written
 * Use the real GPU with BROWSER_ARGS="--use-angle=d3d11 --ignore-gpu-blocklist".
 * Set LIVE_WGSL=1 to run the lit WebGPU material on the built Studio Wasm compiler and check its normal frames.
 * Set LIVE_WGSL_COMPUTE=1 and MATERIAL_COMPUTE_OUTPUT when writing the Rust fixture to compare the compute baker.
 * Set LIVE_WGSL_COMPUTE_BATCH=1 for the larger sequential and grouped submission timings.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve, sep, extname } from "node:path";
import { build } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";

const fixturePath = resolve(process.env.LIVE_FIXTURE ?? "generated/verification/material-live-glsl.json");
let fixture;
try { fixture = JSON.parse(await readFile(fixturePath, "utf8")); }
catch { throw new Error(`Missing ${fixturePath}: run the engine's material_live fixture test with MATERIAL_LIVE_GLSL_OUTPUT set to it.`); }
const root = resolve("generated/live-program-browser");
await build({ configFile: false, resolve: { dedupe: ["three"] }, root: "tests/browser", publicDir: false, logLevel: "warn",
  build: { outDir: root, emptyOutDir: true, rollupOptions: { input: resolve("tests/browser/live-program.html") } } });
const server = createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (name === "/favicon.ico") { response.writeHead(204).end(); return; }
    const path = resolve(root, name === "/" ? "live-program.html" : `.${name}`);
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    response.setHeader("Content-Type", { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm" }[extname(path)] ?? "application/octet-stream");
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));

let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.liveProgram !== undefined);
  const renderer = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2"), info = gl.getExtension("WEBGL_debug_renderer_info");
    return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
  const grid = await page.evaluate(fixture => window.liveProgram.grid(fixture), fixture);
  for (const [name, result] of Object.entries(grid)) {
    // 32-bit floats against the CPU's 64: the band's steepest slope (1 / 0.05) times float error stays far below this.
    assert.ok(result.worst <= 1e-3, `${name}: GLSL and CPU differ by ${result.worst} at sample ${result.at}`);
  }
  const bound = await page.evaluate(fixture => window.liveProgram.bindings(fixture), fixture);
  for (const result of bound) {
    result.expected.forEach((value, index) => assert.ok(Math.abs(result.found[index] - value) <= result.tolerance,
      `${result.name} of instance ${result.instance}: found ${result.found}, expected ${result.expected}`));
  }
  const wgsl = process.env.LIVE_WGSL === "1" ? await page.evaluate(fixture => window.liveProgram.webgpu(fixture), fixture) : undefined;
  const normalFrame = process.env.LIVE_WGSL === "1" || process.env.LIVE_NORMAL_FRAME === "1"
    ? await page.evaluate(() => window.liveProgram.normalFrame()) : undefined;
  if (process.env.LIVE_WGSL_COMPUTE === "1" || process.env.LIVE_WGSL_COMPUTE_BATCH === "1") {
    const compute = JSON.parse(await readFile(resolve(process.env.MATERIAL_COMPUTE_OUTPUT ?? "generated/verification/material-compute-color.json"), "utf8"));
    const { buildProject } = await import("../studio/test-scene/build.mjs");
    const { project } = buildProject(136, 0, { batches: false, authoredUvs: true });
    const { source, entry, domain, parameters, seed } = compute.frames[0].request;
    const slab = project.materials.find(material => material.id === "concrete-slab");
    project.entry = entry;
    project.modules = { [entry]: source };
    project.domain = domain;
    project.materials = [{ ...slab, entry, parameters, seed }];
    const model = project.assets["test-scene.glb"];
    delete project.assets;
    const result = await page.evaluate(({ reference, delivered }) => window.liveProgram.computeColor(reference, delivered),
      { reference: compute, delivered: { project, mesh: slab.meshes[0], model } });
    assert.equal(result.failureClearsUpload, true);
    assert.equal(result.failurePreservesCpu, true);
    for (const [index, frame] of result.frames.entries()) {
      assert.equal(frame.sameContract, true, "Native and Wasm must stage the same shader, sample layout and exact uniforms.");
      assert.ok(frame.largestDifference <= 2e-6, JSON.stringify(frame));
      assert.equal(frame.pipelines, 1);
      const expected = compute.frames[index];
      console.log(`WebGPU color bake on ${result.adapter || result.vendor}, ${frame.texels} texels, max difference ${frame.largestDifference}. Native test prepare ${expected.nativePrepareMs.toFixed(2)} ms and CPU color ${expected.nativeColorMs.toFixed(2)} ms. Wasm prepare ${frame.prepareMs.toFixed(2)} ms and CPU color ${frame.wasmCpuMs.toFixed(2)} ms. GPU pipeline ${frame.compileMs.toFixed(2)} ms, upload and submit ${frame.submitMs.toFixed(2)} ms, queue and readback ${frame.queueAndReadbackMs.toFixed(2)} ms.`);
    }
    assert.ok(result.delivered.coveredTexels > 8000 && result.delivered.worstEncoded <= 1 && result.delivered.pipelines === 1 && result.delivered.auditedColors === 6,
      JSON.stringify(result.delivered));
    console.log(`Test Scene's published slab matched ${result.delivered.coveredTexels} compute texels within ${result.delivered.worstEncoded} sRGB bytes.`);
    const { property } = result;
    assert.equal(property.coveredTexels, result.delivered.coveredTexels);
    assert.ok(property.largestDifference <= 2e-6 && property.worstEncoded === 0 && property.pipelines === 1, JSON.stringify(property));
    console.log(`Test Scene's published slab matched all ${property.coveredTexels} roughness and metalness texels. Maximum linear difference ${property.largestDifference}. Wasm prepare ${property.prepareMs.toFixed(2)} ms and CPU fields ${property.wasmCpuMs.toFixed(2)} ms. GPU pipeline ${property.compileMs.toFixed(2)} ms, upload and submit ${property.submitMs.toFixed(2)} ms, queue and readback ${property.queueAndReadbackMs.toFixed(2)} ms.`);
    const layered = result.layered;
    assert.equal(layered.layeredCovered, property.coveredTexels);
    assert.ok(layered.layeredDiffers > 0 && layered.largestLayerDifference === 0 && layered.rejectedAtlas && layered.pipelines === 2 && layered.audited === 6, JSON.stringify(layered));
    assert.ok(layered.windowExact && layered.windowIndexed && layered.rejectedRows, JSON.stringify(layered));
    console.log(`Test Scene's layered slab matched all ${layered.layeredCovered} packed texels with two compute passes.`);
    if (process.env.LIVE_WGSL_COMPUTE_BATCH === "1") {
      const timing = await page.evaluate(delivered => window.liveProgram.benchmarkComputeBatches(delivered), {
        project: { ...project, resolution: 768, profile: "production" },
        mesh: slab.meshes[0],
        model,
      });
      assert.equal(timing.trials.length, 6);
      for (const trial of timing.trials) {
        assert.equal(trial.pipelines, 2, "Windows reuse one pipeline per map role.");
        assert.ok(trial.differences.baseColor.maxDelta <= 1, JSON.stringify(trial));
        assert.equal(trial.differences.properties.maxDelta, 0, JSON.stringify(trial));
      }
      const timingPath = resolve(process.env.COMPUTE_BATCH_OUTPUT ?? "generated/verification/material-compute-batches.json");
      await mkdir(dirname(timingPath), { recursive: true });
      await writeFile(timingPath, JSON.stringify(timing, null, 2) + "\n");
      console.log(`WebGPU cold atlas batches: ${JSON.stringify(timing)}`);
    }
  }
  if (wgsl) {
    assert.equal(wgsl.backend, "webgpu");
    assert.deepEqual(wgsl.shader, fixture.wgsl.shader, "Native and Wasm should link the same material contract.");
    const [first, changed] = wgsl.draws;
    assert.ok(first.programs > 0 && first.pipelines > 0);
    assert.deepEqual(wgsl.materialCalls, [1], "All channels should read the result of one material evaluation.");
    assert.equal(changed.programs, first.programs, "Changing a uniform should reuse the linked program.");
    assert.equal(changed.pipelines, first.pipelines, "Changing a uniform should reuse the GPU pipeline.");
    for (const [frame, draw] of wgsl.draws.entries()) {
      assert.deepEqual(draw.keys, fixture.wgsl.frames[frame].keys, "The browser must bind the exact Rust named seeds.");
      for (const [pixel, expected] of fixture.wgsl.frames[frame].channels.entries()) {
        for (const name of ["baseColor", "properties", "emissive"]) {
          const found = draw[name][pixel];
          assert.ok(found.every((value, channel) => Math.abs(value - expected[name][channel]) < 1e-5),
            `WGSL ${name} frame ${frame}, pixel ${fixture.wgsl.pixels[pixel]}: found ${found}, expected ${expected[name]}`);
        }
        assert.ok(draw.lit[pixel].every(value => value > 0 && Number.isFinite(value)), "Lit channels should draw finite color.");
      }
    }
    assert.notDeepEqual(changed.lit, first.lit, "The edited channels should change the lit output.");
    console.log(`WGSL material ${wgsl.shader.id} matched ${fixture.wgsl.pixels.length} CPU samples per frame with ${first.programs} linked stages reused.`);
    const { background, results } = wgsl.opacity;
    const [opaque, blend, cutout, zero] = results;
    assert.deepEqual(results.map(result => result.name), ["opaque", "blend", "cutout", "zero"]);
    assert.notDeepEqual(opaque.pixels, background);
    assert.equal(blend.blend, true);
    assert.equal(blend.writesDepth, false);
    assert.equal(cutout.blend, false);
    assert.equal(cutout.writesDepth, true);
    assert.equal(cutout.alphaToCoverage, true);
    assert.equal(cutout.shadowMask, true);
    assert.ok(wgsl.coveragePipelines > 0, "The cutout should issue a hardware 4× alpha-to-coverage pipeline.");
    for (const [index, alpha] of [0.25, 0.5, 0.75].entries()) {
      for (const [channel, source] of opaque.pixels[index].entries()) {
        const clear = background[index][channel];
        assert.ok(Math.abs(blend.pixels[index][channel] - (clear + alpha * (source - clear))) <= 2);
        const clipped = alpha >= 0.5 ? source : clear;
        assert.ok(Math.abs(cutout.pixels[index][channel] - clipped) <= 1);
        assert.ok(Math.abs(cutout.multisample[index][channel] - clipped) <= 1);
        assert.ok(Math.abs(zero.pixels[index][channel] - source) <= 1);
      }
    }
    console.log("WebGPU matched authored blending, inclusive cutout coverage and 4× MSAA.");
    const resources = wgsl.resources;
    assert.deepEqual(resources.imageShader, fixture.wgslImage.shader);
    const inputs = resources.imageShader.inputs.filter(input => input.kind === "image");
    assert.deepEqual(inputs.map(input => [input.name, input.linear]), [[fixture.wgslImage.name, false], [fixture.wgslImage.name, true]]);
    // Hardware filters the RGBA8 image with device precision, while the evaluator uses f64.
    const imageTolerance = 5e-3;
    for (const [index, found] of resources.image.entries()) {
      for (const mode of ["color", "data"]) {
        const expected = fixture.wgslImage.channels[index][mode];
        assert.ok(found[mode].every((value, channel) => Math.abs(value - expected[channel]) < imageTolerance),
          `WGSL image ${mode} at ${fixture.wgslImage.pixels[index]}: ${found[mode]} versus ${expected}`);
      }
    }
    const { names, found, expected } = resources.atlas;
    assert.deepEqual(names, ["baked"]);
    assert.ok(Math.abs(expected[0][1] - expected.at(-1)[1]) > 0.1, "The CPU plane should distinguish the top and bottom atlas rows.");
    assert.ok(found.every((pixel, index) => pixel.every((value, channel) => Math.abs(value - expected[index][channel]) < 2e-3)),
      `Hybrid WGSL atlas: ${JSON.stringify(found)} versus ${JSON.stringify(expected)}`);
    assert.ok(found.every((pixel, index) => pixel.every((value, channel) => {
      const filtering = resources.image[index].data[channel] - fixture.wgslImage.channels[index].data[channel];
      return Math.abs(value - expected[index][channel] - 0.25 * filtering) < 2e-6;
    })), "The CPU plane should preserve its float channels once the measured sampler tolerance is accounted for.");
    console.log("WebGPU matched the authored image’s color, data and alpha and composited an exact CPU atlas plane.");
    const variedReference = fixture.wgslImage.varied;
    assert.deepEqual(resources.varied.shader, variedReference.shader, "The native and Wasm varied-color entries must agree.");
    assert.deepEqual(resources.varied.keys, variedReference.keys);
    let variedWorst = 0, correctionResponse = 0;
    for (const [index, frame] of variedReference.frames.entries()) {
      const pixels = resources.varied.colors[index];
      for (const [pixel, pixelColor] of pixels.entries()) {
        for (const [channel, color] of pixelColor.entries()) {
          const expected = frame.colors[pixel][channel];
          variedWorst = Math.max(variedWorst, Math.abs(color - expected));
          if (index === 1) correctionResponse = Math.max(correctionResponse, Math.abs(color - resources.varied.colors[0][pixel][channel]));
        }
      }
    }
    assert.ok(variedWorst < 8e-3, "The varied sampler must match the CPU in magnification and in the coarsest mip. Maximum difference " + variedWorst);
    assert.ok(correctionResponse > 1e-2, "The sample grid must exercise the authored contrast correction.");
    console.log("WebGPU varied image matched negative UV, rotated gradients and coarse mip. Maximum linear difference " + variedWorst + ".");
    const receiver = wgsl.receiver;
    assert.deepEqual(receiver.shader.relief.outputs.map(output => output.name), ["height"]);
    const normalized = vector => {
      const length = Math.hypot(...vector);
      return vector.map(value => value / length);
    };
    const normal = rise => {
      const [x, , z] = normalized([-rise / 2, 0, 1]);
      const angle = Math.atan(0.1);
      return normalized([Math.cos(angle) * x + Math.sin(angle) * z, 0.12, -Math.sin(angle) * x + Math.cos(angle) * z]);
    };
    const close = (actual, expected) => assert.ok(expected.every((value, index) => Math.abs(actual[index] - value) < 2e-5),
      `WGSL receiver ${actual} versus ${expected}`);
    for (const [index, [x, y]] of receiver.pixels.entries()) {
      const u = (x + 0.5) / receiver.size, v = 1 - (y + 0.5) / receiver.size;
      close(receiver.sampled[index].color, [v / 2, v / 2, u / 2]);
      close(receiver.sampled[index].data, [0.5, 0.25, 0.25, 0.3]);
      close(receiver.relief[index].data, normal(0.4));
      close(receiver.raised[index].data, normal(0.8));
      close(receiver.gltf[index].color, receiver.sampled[index].color);
      close(receiver.gltf[index].data, normal(0.4));
    }
    console.log("WebGPU receiver mapping and authored physical relief matched analytic normals.");
    const threshold = wgsl.softThreshold;
    const feather = value => {
      const t = Math.min(1, Math.max(0, 0.5 + (value - 0.5) / (0.02 + 1 / threshold.size)));
      return t * t * (3 - 2 * t);
    };
    for (const [index, [x, y]] of threshold.pixels.entries()) {
      const u = (x + 0.5) / threshold.size, v = 1 - (y + 0.5) / threshold.size;
      const expected = u < 0.75 && v > 0.5 ? [feather(u), feather(v), feather((u + v) * 0.5)] : [0.25, 0.25, 0.25];
      close(threshold.samples[index].color, expected);
      close(threshold.samples[index].data, [feather(u), feather(v), feather(u)]);
    }
    console.log("WebGPU soft thresholds matched the analytic scalar, vec2 and vec3 screen gradients.");
    const { sample, writers, codeIds, textureBindings } = wgsl.layeredSurface;
    assert.deepEqual(writers, { base_color: "stack.3", emissive: "stack.base", metalness: "stack.base", roughness: "stack.1" });
    assert.equal(codeIds[1], codeIds[2], "The two finish layers must share WGSL declarations while binding separate coverage.");
    assert.equal(textureBindings, 0, "Predecessors must pass typed values without allocating any textures.");
    close(sample.color, [0.16, 0.65, 0.42]);
    close(sample.data, [0.03, 0.05, 0.07, 0.45]);
    console.log("WebGPU matched ordered layer composition and independent inherited surface channels.");
    const zones = wgsl.packedZones;
    assert.equal(zones.zoneCalls, 1, "All three authored zone channels must share one hit search.");
    assert.deepEqual(zones.texture, [14, 9], "The fixture must fold the rows, including its stops and holes.");
    const valid = [true, true, true, true, false];
    for (const [index, [x, y]] of zones.pixels.entries()) {
      const sample = zones.samples[index];
      if (!valid[index]) {
        close(sample.color, [0, 0, 0]);
        close(sample.data.slice(0, 3), [0, 0, 0]);
        continue;
      }
      const near = index === 1, top = near ? 0.45 : 0.9;
      const drop = top - (1 - 2 * (y + 0.5) / zones.size);
      close(sample.color, [(x + 0.5) / zones.size, (drop + 1) * 0.5, near ? 0.7 : 0.2]);
      close(sample.data, [near ? 0.36 : 0.55, near ? 0.8 : 0.3, 1, near ? 0.5 : 0.45]);
    }
    console.log("WebGPU matched packed zone overlaps, stable ties, stops, holes and empty samples.");
    const projection = wgsl.layerProjection;
    assert.deepEqual(projection.relief, [["stack.base", ["height"]], ["stack.2", ["height"]]]);
    assert.deepEqual(projection.shadowMask, [["stack.base", ["opacity"]], ["stack.2", ["opacity"]]]);
    assert.deepEqual(projection.masks, [1, 0]);
    close(projection.samples[0].color, [0.3, 0.4, 0.5]);
    close(projection.samples[0].data, [...normalized([-0.4, 0, 1]), 1]);
    assert.deepEqual(projection.samples[1], { color: [0, 0, 0], data: [0, 0, 0, 1] });
    console.log("WebGPU drew layered relief and cutout through their pruned physical stages.");
  }
  if (normalFrame) {
    for (const { name, webgpu } of normalFrame) assert.equal(webgpu[3], 1, `The ${name} normal readback should cover the test pixel.`);
    const [legacy, material, unit, quantized] = normalFrame;
    const same = (a, b, tolerance) => a.webgpu.every((value, channel) => Math.abs(value - b.webgpu[channel]) < tolerance);
    assert.ok(same(legacy, material, 1e-5), "The legacy vertex stream and the material value should give one frame.");
    assert.ok(same(legacy, quantized, 1e-3), "A quantized stream should give the same frame within its precision.");
    assert.ok(Math.abs(material.webgpu[1] - unit.webgpu[1]) > 0.05, "The chart should affect the cotangent frame.");
    console.log(`WebGPU normal frames held in ${normalFrame.length} cases.`);
  }
  assert.deepEqual(errors, []);
  const summary = { renderer, grid, wgsl, normalFrame, inputs: [...new Set(bound.map(result => result.name))] };
  await writeFile(resolve("generated/verification/live-program-browser.json"), JSON.stringify({ ...summary, bound }, null, 2) + "\n");
  console.log(`Live programs passed on ${renderer}: GLSL against CPU on ${Object.values(grid)[0].samples} samples (largest difference ${JSON.stringify(Object.fromEntries(Object.entries(grid).map(([name, result]) => [name, result.worst])))}); inputs bound: ${summary.inputs.join(", ")}.`);
} finally {
  await browser?.close();
  server.close();
}
