import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { writeArchive } from "../editor/studio/archive.ts";
import { buildProject, linkedImage, withLinkedPaintImage, withLinkedReceiverCoordinates } from "./studio/test-scene/build.mjs";
import { SceneUpdates } from "../browser/model/updates.ts";
import { decodePacket } from "../browser/model/packet.ts";
import { decodeNativeReport } from "../browser/runtime/native-report.ts";
import { NativeSession } from "../browser/runtime/native-session.ts";
import { nativeDeliveryLane } from "../tools/delivery/native-delivery-lane.mjs";
import { nativeExecutable, studioExecutable } from "../tools/native-executable.mjs";
import { libraryPath } from "../tools/libraries.mjs";
import { parseLighting, parseStyle, styleOf } from "#render-engine";

for (const filename of ["procedural-industrial.aml", "office-frontages.aml", "industrial-typologies.aml", "mid-rise-offices.aml"]) {
  test(`native/Wasm building packet parity for ${filename}`, { skip: process.env.CHECK_WASM_PARITY !== "1" }, async t => {
    const { Compiler, initSync } = await import("../generated/wasm/superspec_wasm.js");
    initSync({ module: await readFile("generated/wasm/superspec_wasm_bg.wasm") });
    const wasm = new Compiler();
    t.after(() => wasm.free());
    await mkdir("generated", { recursive: true });
    const directory = await mkdtemp(resolve("generated", "building-packet-parity-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const fixture = resolve("crates/engine/src/construction/fixtures", filename);
    const source = await readFile(fixture, "utf8");
    const assets = JSON.parse(wasm.library_assets(source, true));
    const names = Array.isArray(assets) ? assets : new Set([...assets.required, ...assets.optional]);
    for (const name of names) {
      wasm.set_asset(name, await readFile(libraryPath(name.replace(/^superspec-material:/, "@standard/images/"))));
    }
    const packetPath = resolve(directory, `${filename}.packet`);
    const file = await open(packetPath, "w+");
    try {
      // Large building fixtures include every encoded image in the scene packet. The CPU material
      // backend is the reference arithmetic Wasm shares; a native GPU bake may move a channel by one.
      const native = spawnSync(nativeExecutable("levelspec-compiler", process.env.RUST_CLI), ["scene", fixture], {
        stdio: ["ignore", file.fd, "pipe"], windowsHide: true, env: { ...process.env, SUPERSPEC_MATERIAL_BACKEND: "cpu" },
      });
      assert.ifError(native.error);
      assert.equal(native.status, 0, native.stderr.toString());
      const header = Buffer.alloc(8);
      assert.equal((await file.read(header, 0, header.length, 0)).bytesRead, header.length, filename);
      const manifestSize = header.readUInt32LE(4);
      assert.ok(manifestSize > 0 && header.length + manifestSize <= (await file.stat()).size, filename);
      const manifest = Buffer.alloc(manifestSize);
      assert.equal((await file.read(manifest, 0, manifest.length, header.length)).bytesRead, manifest.length, filename);
      assert.equal(JSON.parse(manifest.toString("utf8")).success, true, filename);
    } finally {
      await file.close();
    }
    const nativeHash = createHash("sha256");
    for await (const bytes of createReadStream(packetPath)) nativeHash.update(bytes);
    const actual = wasm.compile(source, 0);
    const bytes = Buffer.from(actual.buffer, actual.byteOffset, actual.byteLength);
    assert.equal(JSON.parse(bytes.toString("utf8", 8, 8 + bytes.readUInt32LE(4))).success, true, filename);
    assert.equal(createHash("sha256").update(actual).digest("hex"), nativeHash.digest("hex"), filename);
  });
}

test("native, Wasm, and the renderer agree on portable scene records", async t => {
  const records = JSON.parse(await readFile(new URL("../crates/engine/src/style/scene-records.fixture.json", import.meta.url), "utf8"));
  const generated = resolve("generated");
  await mkdir(generated, { recursive: true });
  const directory = await mkdtemp(resolve(generated, "scene-records-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const command = process.env.RUST_STUDIO || studioExecutable();
  const { project } = buildProject(16, 0, { batches: false, authoredUvs: true });
  delete project.lighting;
  delete project.style;

  let wasm;
  if (process.env.CHECK_WASM_PARITY === "1") {
    const { Authoring, initSync } = await import("../generated/wasm/superspec_wasm.js");
    initSync({ module: await readFile("generated/wasm/superspec_wasm_bg.wasm") });
    wasm = new Authoring();
    t.after(() => wasm.free());
    for (const [name, data] of Object.entries(project.assets)) wasm.set_asset(name, Buffer.from(data, "base64"));
    for (const name of JSON.parse(wasm.project_library_assets(JSON.stringify(project)))) {
      assert.match(name, /^superspec-material:[^/]+$/);
      wasm.set_asset(name, await readFile(resolve("crates/engine/src/materialspec/assets/images", name.split(":")[1])));
    }
  }

  const file = resolve(directory, "scene.project.json");
  for (const [index, { name, kind, record, findings, legacyStyle }] of records.entries()) {
    const source = JSON.stringify({ ...project, [kind]: record });
    await writeFile(file, source);
    const native = spawnSync(command, ["glb", file, "--textures", "png"], { maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    assert.ifError(native.error);
    if (findings) {
      assert.notEqual(native.status, 0, name);
      assert.equal(native.stdout.length, 0, name);
      const reportsInvalidRecord = message => kind === "style" ? message.includes("Invalid style:")
        : message.includes("Invalid lighting record:") && findings.some(field => message.includes(field));
      const { diagnostics } = JSON.parse(native.stderr.toString());
      assert.ok(diagnostics.some(({ code, sourceName, message }) => code === "AUTHORING_INPUT"
        && sourceName.endsWith("scene.project.json") && reportsInvalidRecord(message)), `${name}: ${native.stderr}`);
      if (wasm) assert.throws(() => wasm.export_project(source, index + 1, false), error => reportsInvalidRecord(String(error)), name);
      continue;
    }
    assert.equal(native.status, 0, native.stderr.toString());
    const { stdout: glb } = native;
    const scene = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
    const expected = kind === "style" ? parseStyle(record) : parseLighting(record);
    // Generic GLB omits Studio's editable camera. The city pack publishes the camera separately.
    if (kind === "style") delete expected.camera;
    assert.deepEqual(scene.extras.superspec[kind], expected, name);
    if (legacyStyle) assert.deepEqual(scene.extras.superspec.style, styleOf({ lighting: record }), name);
    if (wasm) assert.deepEqual(Buffer.from(wasm.export_project(source, index + 1, false)), glb, name);
  }
});

test("the offline publisher stages checked color and properties on the delivered slab", async () => {
  const command = process.env.RUST_STUDIO || studioExecutable();
  const { project } = buildProject(96, 0, { batches: false, authoredUvs: true });
  const slab = project.materials.find(material => material.id === "concrete-slab");
  const entry = "offline-color.material.ts";
  project.entry = entry;
  project.modules = { [entry]: `import { defineMaterial, external, mix, uv, vec3 } from "@superspec/material/v1";
const ink = external("ink", vec3(0.2, 0.4, 0.6));
const worn = external("worn", 0.625);
export default defineMaterial({ base: { baseColor: mix(ink, vec3(uv.x, uv.y, 0.7), 0.4), height: uv.x, roughness: worn, metalness: 0.25 } });` };
  project.materials = [{ ...slab, entry, parameters: {} }];
  const model = Buffer.from(project.assets["test-scene.glb"], "base64");
  delete project.assets;
  const mesh = slab.meshes[0];
  const archive = async fields => Buffer.from(await (await writeArchive([
    { name: "project.json", bytes: Buffer.from(JSON.stringify({ ...project, ...fields, assets: { "test-scene.glb": "assets/0" } })) },
    { name: "assets/0", bytes: model },
  ])).arrayBuffer());
  async function nativeReport(action, fields) {
    const input = await archive(fields);
    const native = spawnSync(command, ["bake-input", action], { input, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    assert.equal(native.status, 0, native.stderr?.toString() ?? String(native.error));
    return decodeNativeReport(Uint8Array.from(native.stdout).buffer, 1);
  }
  const { colorBake: plan } = await nativeReport("project-color-bake", { colorBakeMesh: mesh });
  assert.match(plan.source, /@compute @workgroup_size\(8, 8\)/);
  assert.deepEqual([...plan.settings.subarray(0, 2)], [plan.width, plan.height]);
  assert.equal(plan.samples.length, plan.width * plan.height * 8);
  assert.equal(plan.fields.length, 1);
  assert.equal(plan.fields[0].length, plan.width * plan.height * 4);
  assert.deepEqual(plan.fieldFormats, ["rgba32float"]);
  assert.ok(plan.fields[0].includes(Math.fround(0.6)));
  const { computeBake: properties } = await nativeReport("project-compute-bake", { computeBakeMesh: mesh, computeBakeOutput: "properties" });
  assert.equal(properties.output, "properties");
  assert.match(properties.source, /vec4<f32>\(1\.0, values\.roughness, values\.metalness, 1\.0\)/);
  assert.doesNotMatch(properties.source, /base_color:/);
  assert.deepEqual([properties.width, properties.height], [plan.width, plan.height]);
  assert.equal(properties.samples.length, properties.width * properties.height * 4);
  assert.equal(properties.fields.length, 1);
  assert.deepEqual(properties.fieldFormats, ["r32float"]);
  assert.equal(properties.fields[0].length, properties.width * properties.height);
  assert.ok(properties.fields[0].includes(0.625));
  const weather = "offline-weather.material.ts";
  const stain = "offline-stain.material.ts";
  const layered = { modules: { ...project.modules,
    [weather]: `import { defineLayer, vec3 } from "@superspec/material/v1";
export default defineLayer({ coverage: 0.25, roughness: 0.75, baseColor: vec3(0.3) });`,
    [stain]: `import { defineLayer, vec3 } from "@superspec/material/v1";
export default defineLayer({ coverage: 1, baseColor: vec3(0.1) });`,
  }, materials: [{ ...project.materials[0], layers: [{ entry: weather }, { entry: stain }] }] };
  const staged = new Map();
  for (const output of ["roughness", "metalness"]) {
    const { computeBake } = await nativeReport("project-compute-bake", { ...layered, computeBakeMesh: mesh, computeBakeOutput: output });
    assert.equal(computeBake.output, output);
    assert.match(computeBake.atlasKey, /^[a-f0-9]{64}$/);
    assert.equal(computeBake.atlasKey, properties.atlasKey);
    assert.doesNotMatch(computeBake.source, /base_color:/);
    staged.set(output, computeBake);
  }
  assert.match(staged.get("roughness").source, /vec4<f32>\(1\.0, values\.roughness, 0\.0, 1\.0\)/);
  assert.ok(staged.get("roughness").fields.some(field => field.includes(0.625)));
  assert.match(staged.get("metalness").source, /vec4<f32>\(1\.0, 1\.0, values\.metalness, 1\.0\)/);
  assert.deepEqual(staged.get("metalness").fields, []);
  const pixelBake = await nativeReport("project-bake-pixels", {});
  assert.ok(pixelBake.layouts.records.length > 0);
  assert.ok(pixelBake.layouts.receivers.some(receiver => receiver.id === mesh));
  const baked = decodePacket(pixelBake.packet);
  assert.equal(baked.manifest.success, true);
  const textureOn = (packet, id, role = "texture") => {
    const surface = packet.manifest.meshes.find(row => row.id === id);
    return packet.manifest.materials.find(material => material.id === surface.material)?.[role];
  };
  assert.ok(baked.manifest.assets.some(asset => asset.id === textureOn(baked, mesh)));
  assert.ok(baked.manifest.assets.some(asset => asset.id === textureOn(baked, mesh, "metallicRoughnessTexture")));
  const kept = decodePacket((await nativeReport("project-bake-pixels", { keepReceiverMaps: [mesh] })).packet);
  assert.equal(kept.manifest.success, true);
  assert.equal(textureOn(kept, mesh), null);
  const legacy = await nativeReport("project-fields", { fieldMeshes: [{ mesh, names: ["ink"] }] });
  const lane = nativeDeliveryLane(command, "project-fields-lane", "receiver fields");
  let open = true;
  try {
    const input = await archive({});
    await lane.exchange({ action: "open", bytes: input.length }, [input], 0);
    const missing = await lane.exchange({ action: "read", mesh: "missing-receiver", names: ["ink"] }, [], 16 * 1024);
    assert.equal(missing.response.error, true);
    assert.match(missing.payload.toString("utf8"), /missing-receiver/);
    const missingNormal = await lane.exchange({ action: "normal", mesh: "missing-receiver" }, [], 16 * 1024);
    assert.equal(missingNormal.response.error, true);
    assert.match(missingNormal.payload.toString("utf8"), /missing-receiver/);
    const normal = baked.manifest.assets.find(asset => asset.id === textureOn(baked, mesh, "normalTexture"));
    assert.ok(normal);
    const { payload: normalBytes } = await lane.exchange({ action: "normal", mesh }, [], 16 * 1024 * 1024);
    assert.deepEqual(normalBytes, Buffer.from(baked.assets.subarray(normal.byteStart, normal.byteStart + normal.byteLength)));
    for (let repeat = 0; repeat < 2; repeat++) {
      const { payload } = await lane.exchange({ action: "read", mesh, names: ["ink"] }, [], 16 * 1024 * 1024);
      const result = decodeNativeReport(Uint8Array.from(payload).buffer, 1).fields;
      assert.deepEqual(result.fields, legacy.projectFields[0].fields);
      assert.equal(result.width, legacy.projectFields[0].width);
      assert.equal(result.height, legacy.projectFields[0].height);
    }
    await lane.close();
    open = false;
  } finally {
    if (open) await lane.close(true);
  }
  const layerLane = nativeDeliveryLane(command, "project-fields-lane", "layered property samples");
  const roughness = staged.get("roughness");
  const stride = roughness.samples.length / (roughness.width * roughness.height);
  const texels = [];
  for (let pixel = 0; pixel < roughness.width * roughness.height; pixel += 37) {
    if (roughness.samples[pixel * stride]) texels.push(pixel);
    if (texels.length === 12) break;
  }
  assert.equal(texels.length, 12);
  const masks = Buffer.alloc(texels.length * 4);
  texels.forEach((texel, slot) => masks.writeUInt32LE(texel, slot * 4));
  const layeredExpected = texels.map(() => [167, 0]);
  const rgbExpected = texels.flatMap(() => [89, 89, 89]);
  const splitRow = Math.floor(roughness.height / 2);
  const rowRequests = [{ start: splitRow, count: roughness.height - splitRow }, { start: 0, count: splitRow }];
  const nativeWindows = [];
  let nativeColorKey;
  try {
    const input = await archive(layered);
    await layerLane.exchange({ action: "open", bytes: input.length }, [input], 0);
    const request = { action: "samples", mesh, output: "roughness", count: texels.length, sampleKey: roughness.sampleKey };
    const cold = await layerLane.exchange(request, [masks], 16 * 1024);
    assert.deepEqual(cold.payload, Buffer.from(layeredExpected.flat()));
    const stage = await layerLane.exchange({ action: "compute", mesh, output: "roughness" }, [], 16 * 1024 * 1024);
    assert.equal(stage.response.error, undefined);
    const layerStage = decodeNativeReport(Uint8Array.from(stage.payload).buffer, 1).computeBake;
    assert.deepEqual(layerStage, roughness);
    const invalidRows = await layerLane.exchange({ action: "compute", mesh, output: "roughness",
      rows: { start: roughness.height, count: 1 } }, [], 16 * 1024);
    assert.equal(invalidRows.response.error, true);
    assert.match(invalidRows.payload.toString("utf8"), /nonempty range within the .* atlas/);
    for (const rows of rowRequests) {
      const reply = await layerLane.exchange({ action: "compute", mesh, output: "roughness", rows }, [], 16 * 1024 * 1024);
      assert.equal(reply.response.error, undefined);
      const tile = decodeNativeReport(Uint8Array.from(reply.payload).buffer, 1).computeBake;
      assert.deepEqual([tile.width, tile.height, tile.rowStart, tile.atlasHeight], [roughness.width, rows.count, rows.start, roughness.height]);
      assert.deepEqual([tile.source, tile.atlasKey, tile.sampleKey], [roughness.source, roughness.atlasKey, roughness.sampleKey]);
      assert.deepEqual([...tile.settings], [roughness.width, rows.count, ...roughness.settings.subarray(2)]);
      const portion = array => {
        const rowStride = array.length / roughness.height;
        return array.slice(rows.start * rowStride, (rows.start + rows.count) * rowStride);
      };
      assert.deepEqual(tile.samples, portion(roughness.samples));
      assert.deepEqual(tile.fields, roughness.fields.map(portion));
      nativeWindows.push(tile);
    }
    const { computeBake: archivedRows } = await nativeReport("project-compute-bake", { ...layered, computeBakeMesh: mesh,
      computeBakeOutput: "roughness", computeBakeRows: rowRequests[0] });
    assert.deepEqual(archivedRows, nativeWindows[0]);
    const stale = await layerLane.exchange({ ...request, sampleKey: staged.get("metalness").sampleKey }, [masks], 16 * 1024);
    assert.equal(stale.response.error, true);
    assert.match(stale.payload.toString("utf8"), /staged pass's current source and receiver key/);
    const duplicate = Buffer.from(masks);
    duplicate.writeUInt32LE(texels[0], 4);
    const badOrder = await layerLane.exchange(request, [duplicate], 16 * 1024);
    assert.equal(badOrder.response.error, true);
    assert.match(badOrder.payload.toString("utf8"), /unique, ascending texel indices/);
    const exact = await layerLane.exchange(request, [masks], 16 * 1024);
    assert.deepEqual(exact.payload, Buffer.from(layeredExpected.flat()));
    const color = await layerLane.exchange({ action: "compute", mesh, output: "baseColor" }, [], 16 * 1024 * 1024);
    assert.equal(color.response.error, undefined);
    nativeColorKey = decodeNativeReport(Uint8Array.from(color.payload).buffer, 1).computeBake.sampleKey;
    const rgb = await layerLane.exchange({ action: "samples", mesh, output: "baseColor", count: texels.length,
      sampleKey: nativeColorKey }, [masks], 16 * 1024);
    assert.deepEqual([...rgb.payload], rgbExpected);
  } finally { await layerLane.close(); }
  if (process.env.CHECK_WASM_PARITY === "1") {
    const { Authoring, initSync } = await import("../generated/wasm/superspec_wasm.js");
    initSync({ module: await readFile("generated/wasm/superspec_wasm_bg.wasm") });
    const compiler = new Authoring();
    try {
      compiler.set_asset("test-scene.glb", model);
      const opened = JSON.parse(compiler.open_project_fields(JSON.stringify(project), 1));
      assert.equal(opened.success, true, JSON.stringify(opened.diagnostics));
      const stage = JSON.parse(compiler.stage_open_project_color_bake(mesh, 1));
      assert.equal(stage.success, true, JSON.stringify(stage.diagnostics));
      assert.equal(stage.source, plan.source);
      const equal = (a, b) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
      assert.ok(equal(compiler.color_bake_samples(), plan.samples));
      assert.ok(equal(compiler.color_bake_settings(), plan.settings));
      assert.ok(equal(compiler.color_bake_field(0), plan.fields[0]));
      const stageProperties = JSON.parse(compiler.stage_open_project_compute_bake(mesh, 2, "properties"));
      assert.equal(stageProperties.success, true, JSON.stringify(stageProperties.diagnostics));
      assert.equal(stageProperties.output, properties.output);
      assert.equal(stageProperties.source, properties.source);
      assert.deepEqual(stageProperties.fieldFormats, properties.fieldFormats);
      assert.ok(equal(compiler.compute_bake_samples(), properties.samples));
      assert.ok(equal(compiler.compute_bake_settings(), properties.settings));
      assert.ok(equal(compiler.compute_bake_field(0), properties.fields[0]));
      const unrelated = JSON.parse(compiler.stage_open_project_compute_bake(mesh, 3, "height"));
      assert.equal(unrelated.success, false);
      assert.match(unrelated.diagnostics[0].message, /Invalid compute bake output/);
      assert.deepEqual([compiler.compute_bake_samples().length, compiler.compute_bake_settings().length, compiler.compute_bake_field(0).length], [0, 0, 0]);
      const openedLayers = JSON.parse(compiler.open_project_fields(JSON.stringify({ ...project, ...layered }), 4));
      assert.equal(openedLayers.success, true, JSON.stringify(openedLayers.diagnostics));
      let revision = 5;
      for (const [output, native] of staged) {
        const layer = JSON.parse(compiler.stage_open_project_compute_bake(mesh, revision++, output));
        assert.equal(layer.success, true, JSON.stringify(layer.diagnostics));
        assert.deepEqual([layer.output, layer.source, layer.atlasKey, layer.fieldFormats], [output, native.source, native.atlasKey, native.fieldFormats]);
        assert.ok(equal(compiler.compute_bake_samples(), native.samples));
        assert.ok(equal(compiler.compute_bake_settings(), native.settings));
        for (const [index, field] of native.fields.entries()) assert.ok(equal(compiler.compute_bake_field(index), field));
      }
      const split = JSON.parse(compiler.stage_open_project_compute_bake(mesh, revision, "properties"));
      assert.equal(split.success, false);
      assert.match(split.diagnostics[0].message, /separate layer producers/);
      assert.equal(split.diagnostics[0].sourceName, entry);
      assert.deepEqual([compiler.compute_bake_samples().length, compiler.compute_bake_settings().length, compiler.compute_bake_field(0).length], [0, 0, 0]);
      const corrections = JSON.parse(compiler.read_open_project_property_samples(mesh, revision + 1,
        "roughness", roughness.sampleKey, Uint32Array.from(texels)));
      assert.equal(corrections.success, true, JSON.stringify(corrections.diagnostics));
      assert.deepEqual(corrections.samples, layeredExpected);
      for (const [index, { start, count }] of rowRequests.entries()) {
        const rows = JSON.parse(compiler.stage_open_project_compute_bake_rows(mesh, revision + 2 + index, "roughness", start, count));
        assert.equal(rows.success, true, JSON.stringify(rows.diagnostics));
        const native = nativeWindows[index];
        assert.deepEqual([rows.rowStart, rows.atlasHeight, rows.atlasKey, rows.sampleKey], [start, roughness.height, native.atlasKey, native.sampleKey]);
        assert.ok(equal(compiler.compute_bake_samples(), native.samples));
        assert.ok(equal(compiler.compute_bake_settings(), native.settings));
        for (const [field, values] of native.fields.entries()) assert.ok(equal(compiler.compute_bake_field(field), values));
      }
      const rgb = JSON.parse(compiler.read_open_project_sample_bytes(mesh, revision + 4, "baseColor", nativeColorKey, Uint32Array.from(texels)));
      assert.equal(rgb.success, true, JSON.stringify(rgb.diagnostics));
      assert.deepEqual(rgb.bytes, rgbExpected);
    } finally { compiler.free(); }
  }
});

test("a superseded, cancelled or closed native request aborts a partially read body", async t => {
  const signals = [];
  const controls = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    if (path === "/api/session") return Response.json({ session: "test" });
    if (path.endsWith("/complete")) return new Response(Uint8Array.of(17));
    if (!path.endsWith("/scene")) { controls.push(path); return new Response(null, { status: 204 }); }
    signals.push(options.signal);
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.of(42)); } }),
      { headers: { "X-Revision": options.headers["X-Revision"] } });
  });
  const session = new NativeSession();
  const opened = async () => {
    const response = await session.request("scene", new Blob());
    const reader = response.body.getReader();
    assert.deepEqual((await reader.read()).value, Uint8Array.of(42));
    return reader;
  };
  for (const stop of ["cancel", "close"]) {
    const old = await opened(), superseded = assert.rejects(old.read(), { name: "AbortError" });
    const current = await opened();
    await superseded;
    const cancelled = assert.rejects(current.read(), { name: "AbortError" });
    session[stop]();
    await cancelled;
    assert.ok(signals.every(signal => signal.aborted));
    assert.ok(controls.at(-1).endsWith("/" + stop));
  }
  const response = await session.request("complete", new Blob());
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(17));
  session.cancel();
  await Promise.resolve();
  assert.equal(controls.length, 2);
});

test("native chart deltas preserve float bits and reject incomplete baselines and masks", () => {
  const mesh = { id: "wall", material: "paint", width: 8, height: 8, density: 4, triangles: 1, offset: 0 };
  const make = (key, words, base) => {
    const header = {
      packetOffset: null, metadata: { materials: {}, shading: {} },
      layouts: { record: 38, gutter: 1, receivers: [mesh] }, layoutCount: 38, layoutOffset: 0,
      shadingBlocks: { version: 1, materials: {}, features: {}, charts: [["wall", "paint", key], ["copy", "paint", key]] },
      chartRecordSpans: [base === undefined ? [0, words.length * 4] : [0, words.length * 4, base]],
    };
    const json = new TextEncoder().encode(JSON.stringify(header));
    const offset = Math.ceil((4 + json.length) / 8) * 8;
    const out = new ArrayBuffer(offset + words.length * 4);
    new DataView(out).setUint32(0, offset - 4, true);
    new Uint8Array(out, 4, offset - 4).fill(32).set(json);
    new Uint32Array(out, offset).set(words);
    return out;
  };
  let held;
  const words = new Uint32Array(38);
  const before = decodeNativeReport(make("old", words), 1, undefined, next => { held = next; });
  const expected = words.slice();
  expected[0] = 0x80000000; expected[31] = 0xbf800000; expected[37] = 0x3f800000;
  const patch = [0x80000001, expected[0], expected[31], 32, expected[37]];
  const result = decodeNativeReport(make("new", patch, "old"), 2, held);
  assert.deepEqual(new Uint32Array(result.layouts.records.buffer), Uint32Array.from([...expected, ...expected]));
  assert.deepEqual(new Uint32Array(before.layouts.records.buffer), new Uint32Array(76));
  assert.throws(() => decodeNativeReport(make("new", patch, "unheld"), 3, held), /Missing retained/);
  for (const malformed of [[1], [0, 64, 1], [0, 0, 1]]) {
    assert.throws(() => decodeNativeReport(make("new", malformed, "old"), 3, held), /native chart delta/);
  }
  assert.deepEqual(decodeNativeReport(make("new", expected), 4).layouts, result.layouts);
});

test("a native Studio session publishes the latest valid test scene and recovers after invalid input", { timeout: 120000 }, async t => {
  const command = process.env.RUST_STUDIO || studioExecutable();
  const child = spawn(command, ["serve", "--ui", resolve("generated/native-viewer"), "--artifacts", resolve("tests/fixtures/aml")], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise(resolve => child.once("exit", resolve));
  t.after(async () => { child.kill(); if (child.pid) await exited; });
  const address = await new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stderr });
    lines.on("line", line => { const match = line.match(/listening at (http:\/\/[^/]+)/); if (match) resolve(match[1]); });
    child.once("error", reject);
    child.once("exit", code => reject(Error("Native Studio exited with status " + code)));
  });
  const headers = { "X-SuperSpec": "1" };
  const artifact = await fetch(address + "/artifacts/terrain-course/hill.png");
  assert.equal(artifact.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await artifact.arrayBuffer()), await readFile("tests/fixtures/aml/terrain-course/hill.png"));
  assert.equal((await fetch(address + "/artifacts/rust-stage1.aml")).status, 404);
  const open = await fetch(address + "/api/session", { method: "POST", headers });
  assert.equal(open.status, 201);
  const { session } = await open.json();
  const path = address + "/api/session/" + session + "/";
  const post = (action, revision, body, extra = {}) => fetch(path + action, {
    method: "POST", headers: { ...headers, "X-Revision": String(revision), ...extra }, body,
  });
  const bytes = async response => {
    assert.equal(response.status, 200, response.ok ? undefined : await response.text());
    return Buffer.from(await response.arrayBuffer());
  };
  const project = JSON.stringify(buildProject(64, 128).project);
  const packet = await bytes(await post("scene", 1, project));
  const manifest = JSON.parse(packet.toString("utf8", 8, 8 + packet.readUInt32LE(4)));
  assert.equal(manifest.revision, 1);
  assert.ok(manifest.success && manifest.meshes.length > 4);
  assert.ok(manifest.batches.length > 0);
  assert.equal((await post("scene", 1, project)).status, 409);
  assert.equal((await post("scene", 2, "{}")).status, 422);
  assert.deepEqual(await bytes(await fetch(path + "snapshot", { headers })), packet);
  assert.equal((await post("check", 3, project)).status, 200);
  const exported = await bytes(await post("glb-png", 4, project));
  assert.equal(exported.toString("ascii", 0, 4), "glTF");
  assert.equal((await post("cancel", 6)).status, 204);
  assert.equal((await post("scene", 5, project)).status, 409);
  const tree = await bytes(await post("scene", 7, await readFile("crates/engine/src/treespec/assets/trees/street.tree.json"), { "X-Input": "tree" }));
  const plant = JSON.parse(tree.toString("utf8", 8, 8 + tree.readUInt32LE(4)));
  assert.equal(plant.id, "street");
  assert.ok(plant.batches.length > 1);
  const source = await readFile("tests/fixtures/aml/rust-stage1.aml", "utf8");
  const document = { source, revision: 23 };
  const archive = writeArchive([{ name: "project.json", bytes: Buffer.from(JSON.stringify({ ...document, assets: {} })) }]);
  const world = await bytes(await post("aml-scene", 8, archive, { "X-Input": "archive" }));
  assert.equal(world.toString("ascii", 0, 4), "LSP1");
  const worldManifest = JSON.parse(world.toString("utf8", 8, 8 + world.readUInt32LE(4)));
  assert.equal(worldManifest.revision, 23);
  assert.equal(worldManifest.success, true);
  const offline = input => spawnSync(command, ["bake-input", "aml-scene"], {
    input, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  const rejected = offline(Buffer.from("invalid archive"));
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout.length, 0);
  assert.ok(JSON.parse(rejected.stderr).diagnostics.length);
  const baked = offline(Buffer.from(await archive.arrayBuffer()));
  assert.equal(baked.status, 0, baked.stderr.toString());
  assert.deepEqual(baked.stdout, world);
  assert.equal((await post("aml-validate", 9, JSON.stringify(document), { "X-Input": "reuse-8" })).status, 200);
  assert.equal((await post("aml-validate", 10, JSON.stringify(document), { "X-Input": "reuse-9" })).status, 412);
  const exportedWorld = await bytes(await post("aml-glb-png", 11, JSON.stringify(document), { "X-Input": "reuse-8" }));
  assert.equal(exportedWorld.toString("ascii", 0, 4), "glTF");
  const ktx = await bytes(await post("glb", 12, project));
  const gltf = JSON.parse(ktx.toString("utf8", 20, 20 + ktx.readUInt32LE(12)));
  assert.ok(gltf.extensionsUsed.includes("KHR_texture_basisu"));
  const sceneProject = JSON.parse(project);
  const companions = Object.entries(sceneProject.assets);
  sceneProject.assets = Object.fromEntries(companions.map(([name], i) => [name, "assets/" + i]));
  const shadingArchive = writeArchive([{ name: "project.json", bytes: Buffer.from(JSON.stringify(sceneProject)) },
    ...companions.map(([, value], i) => ({ name: "assets/" + i, bytes: Buffer.from(value, "base64") }))]);
  const full = await bytes(await post("shade-layouts", 13, shadingArchive, { "X-Input": "archive" }));
  const { assets: _paths, ...shadingInput } = sceneProject;
  const lean = await bytes(await post("shade-layouts", 14, JSON.stringify({ ...shadingInput, includeScenePacket: false }), { "X-Input": "reuse-13" }));
  const unpack = frame => {
    const end = 4 + frame.readUInt32LE(0);
    return { info: JSON.parse(frame.toString("utf8", 4, end)), data: frame.subarray(end) };
  };
  const normal = unpack(full), shadingOnly = unpack(lean);
  assert.ok(normal.data.length > normal.info.packetOffset && normal.info.layoutCount > 0);
  assert.deepEqual(shadingOnly.info, { ...normal.info, packetOffset: null });
  assert.deepEqual(shadingOnly.data, normal.data.subarray(0, normal.info.packetOffset));
  const update = async (serial, draft, mode, companions = []) => {
    const assets = Object.fromEntries(companions.map(({ name }, index) => [name, "assets/" + index]));
    const body = mode === "archive" ? writeArchive([
      { name: "project.json", bytes: Buffer.from(JSON.stringify({ ...draft, assets })) },
      ...companions.map(({ name, bytes }) => ({ name: assets[name], bytes })),
    ]) : JSON.stringify(draft);
    const data = await bytes(await post("aml-update", serial, body, { "X-Input": mode }));
    return { tag: data.toString("ascii", 0, 4), header: JSON.parse(data.toString("utf8", 8, 8 + data.readUInt32LE(4))), size: data.length, buffer: Uint8Array.from(data).buffer };
  };
  const first = await update(15, document, "archive");
  assert.equal(first.tag, "LSU1");
  assert.equal(first.header.baseRevision, null);
  const unknown = "<unrecognized/>";
  const badSource = source.replace("<box", "<!-- courtyard 🌿 -->" + unknown + "<box");
  const invalid = await update(16, { source: badSource, revision: 24, baseRevision: 23 }, "reuse-15");
  assert.equal(invalid.header.success, false);
  const [finding] = invalid.header.diagnostics;
  assert.equal(finding.code, "AML_CHILD");
  assert.equal(finding.source.offset, badSource.indexOf(unknown));
  assert.equal(badSource.slice(finding.source.offset, finding.source.end), unknown);
  const rename = { source: source.replace('id="rust-stage1"', 'id="court-revised"')
    .replace("<box", "<!-- courtyard 🌿 -->\n  <box"), revision: 25 };
  const edited = await update(17, { ...rename, baseRevision: 23 }, "reuse-15");
  assert.equal(edited.header.baseRevision, 23);
  assert.equal(edited.header.retainedScene, true);
  assert.ok(edited.header.meshes.every(Number.isInteger) && edited.size < first.size);
  const renamedScene = new SceneUpdates();
  renamedScene.decodePreview(first.buffer);
  assert.equal(renamedScene.decodePreview(invalid.buffer).manifest.success, false);
  assert.equal(renamedScene.revision, 23);
  const renamed = renamedScene.decodePreview(edited.buffer);
  const fresh = offline(Buffer.from(await writeArchive([{ name: "project.json", bytes: Buffer.from(JSON.stringify({ ...rename, assets: {} })) }]).arrayBuffer()));
  assert.equal(fresh.status, 0, fresh.stderr.toString());
  const independent = decodePacket(Uint8Array.from(fresh.stdout).buffer);
  for (const key of ["manifest", "positions", "normals", "colors", "uvs", "indices", "assets", "batches"])
    assert.deepEqual(renamed[key], independent[key], key);
  const recovered = await update(18, { source, revision: 26, baseRevision: 24 }, "reuse-15");
  assert.equal(recovered.header.baseRevision, null);
  assert.ok(recovered.header.meshes.every(id => id === null));
  const decoder = new SceneUpdates();
  decoder.decode(recovered.buffer);
  const moved = { source: source.replace('id="bench" position="1 2 0"', 'id="bench" position="2 2 0"'), revision: 27 };
  const delta = await update(19, { ...moved, baseRevision: 26 }, "reuse-15");
  assert.ok(delta.header.meshes.includes(null) && delta.header.meshes.some(Number.isInteger));
  const actual = decoder.decode(delta.buffer);
  const clean = offline(Buffer.from(await writeArchive([{ name: "project.json", bytes: Buffer.from(JSON.stringify({ ...moved, assets: {} })) }]).arrayBuffer()));
  assert.equal(clean.status, 0, clean.stderr.toString());
  const expected = decodePacket(Uint8Array.from(clean.stdout).buffer);
  for (const key of ["manifest", "positions", "normals", "colors", "uvs", "indices", "assets", "batches"])
    assert.deepEqual(actual[key], expected[key], key);
  const canopyName = "editable-canopy.tree.json";
  const canopy = await readFile("crates/engine/src/treespec/fixtures/trees/" + canopyName);
  const treeSource = '<architecture version="1" id="park">'
    + '<foliage id="elm" src="./editable-canopy.tree.json" position="0 0 0"/></architecture>';
  const translated = treeSource.replace('position="0 0 0"', 'position="1 2 0"');
  const park = await update(20, { source: treeSource, revision: 28, batchSpans: true }, "archive",
    [{ name: canopyName, bytes: canopy }]);
  const patch = await update(21, { source: translated, revision: 29, baseRevision: 28, batchSpans: true, foliageMassRefs: true }, "reuse-20");
  assert.equal(patch.header.batchSpans.length, 9);
  assert.ok(patch.header.foliageMassRefs.length > 0);
  for (const [index] of patch.header.foliageMassRefs) assert.equal(patch.header.manifest.batches[index].foliage.mass, undefined);
  assert.ok(patch.size < park.size);
  const trees = new SceneUpdates();
  trees.decode(park.buffer);
  const corrupt = structuredClone(patch.header);
  corrupt.foliageMassRefs[0][1] = park.header.manifest.batches.length;
  const message = Buffer.from(patch.buffer);
  const text = Buffer.from(JSON.stringify(corrupt));
  const headerLength = Math.ceil(text.length / 4) * 4;
  const frame = Buffer.alloc(8 + headerLength, 32);
  frame.write("LSU1");
  frame.writeUInt32LE(headerLength, 4);
  text.copy(frame, 8);
  const damaged = Buffer.concat([frame, message.subarray(8 + message.readUInt32LE(4))]);
  assert.throws(() => trees.decode(Uint8Array.from(damaged).buffer), /canopy/);
  assert.equal(trees.revision, 28);
  const movedTree = trees.decode(patch.buffer);
  const treeFull = await update(22, { source: translated, revision: 30 }, "reuse-20");
  assert.equal(treeFull.header.batchSpans, undefined);
  const cleanTree = new SceneUpdates().decode(treeFull.buffer);
  assert.equal(treeFull.header.foliageMassRefs, undefined);
  assert.deepEqual(movedTree.batches, cleanTree.batches);
  assert.deepEqual(movedTree.manifest, { ...cleanTree.manifest, revision: 29 });
  if (process.env.CHECK_WASM_PARITY === "1") {
    const wasm = await import("../generated/wasm/superspec_wasm.js");
    wasm.initSync({ module: await readFile("generated/wasm/superspec_wasm_bg.wasm") });
    const reference = new wasm.Compiler();
    try {
      assert.deepEqual(world, Buffer.from(reference.compile(source, document.revision)));
      const check = (frame, text, revision, base) => assert.deepEqual(Buffer.from(frame.buffer),
        Buffer.from(reference.preview_packet(text, revision, base)));
      check(first, source, 23);
      check(invalid, badSource, 24, 23);
      assert.throws(() => reference.compile_update_against(badSource, 24, 23));
      check(edited, rename.source, 25, 23);
      check(recovered, source, 26, 24);
      check(delta, moved.source, 27, 26);
      reference.set_asset(canopyName, canopy);
      const localTrees = new SceneUpdates();
      localTrees.decode(reference.compile_update_against(treeSource, 28, undefined, true).buffer);
      const localTree = localTrees.decode(reference.compile_update_against(translated, 29, 28, true, true).buffer);
      const cleanLocalTree = decodePacket(reference.compile(translated, 29).buffer);
      assert.deepEqual(localTree.batches, cleanLocalTree.batches);
      assert.deepEqual(localTree.manifest, cleanLocalTree.manifest);
    } finally { reference.free(); }
  }
  const referenceFrame = await bytes(await post("shade-layouts", 23, shadingArchive, { "X-Input": "archive" }));
  const decodeReport = (frame, base, retain) => decodeNativeReport(Uint8Array.from(frame).buffer, 1, base, retain);
  const expectedLayout = decodeReport(referenceFrame);
  const compactScene = { ...shadingInput, includeScenePacket: false, heldShadingBlocks: [], packedFeatureCoords: true, chartRecordDeltas: true };
  const chartFrame = async (revision, input) => bytes(await post("shade-layouts", revision, JSON.stringify(input), { "X-Input": "reuse-23" }));
  const baseline = await chartFrame(24, compactScene);
  let held;
  const firstReport = decodeReport(baseline, undefined, next => { held = next; });
  assert.deepEqual(firstReport.metadata, expectedLayout.metadata);
  assert.deepEqual(firstReport.layouts, expectedLayout.layouts);
  const inventory = held.keys();
  assert.ok(inventory.some(key => key.startsWith("c")) && inventory.some(key => key.startsWith("m")));
  const deltaReport = await chartFrame(25, { ...compactScene, heldShadingBlocks: inventory });
  assert.ok(deltaReport.length < baseline.length / 3);
  assert.equal(unpack(deltaReport).info.layoutCount, 0);
  assert.throws(() => decodeReport(deltaReport), /Missing retained/);
  assert.deepEqual(decodeReport(deltaReport, held).layouts, expectedLayout.layouts);
  // One changed receiver and one unadvertised feature block must be sent alongside
  // resident blocks, even though all native compiler caches are warm.
  const simple = expectedLayout.layouts.receivers.filter(r => r.density > 1)
    .sort((a, b) => a.triangles - b.triangles)[0];
  assert.ok(simple);
  const resized = { ...compactScene, texelDensities: { [simple.id]: 1 } };
  const partialInventory = inventory.filter((key, i) => key.startsWith("c") || i % 3 !== 0);
  const partial = await chartFrame(26, { ...resized, heldShadingBlocks: partialInventory });
  const independentReport = await chartFrame(27, { ...resized, heldShadingBlocks: undefined });
  const recoveredReport = decodeReport(partial, held);
  const allData = decodeReport(independentReport);
  assert.ok(unpack(partial).info.layoutCount > 0 && partial.length < independentReport.length);
  assert.ok(unpack(partial).info.chartRecordSpans.some(span => span.length === 3), "changed chart sent against its held baseline");
  assert.deepEqual(recoveredReport.metadata, allData.metadata);
  assert.deepEqual(recoveredReport.layouts, allData.layouts);
  const wgslEntry = "uv.material.ts";
  const otherEntry = "finish.material.ts";
  const atlasEntry = "atlas.material.ts";
  const paintEntry = "paint.material.ts";
  const recipe = `import { defineMaterial, param, mul, uv, vec3, seed, hash, alphaCutout, time } from "@superspec/material/v1";
    const gain = param.scalar({ default: 0.5, range: [0, 1] });
    export default defineMaterial({ base: { baseColor: vec3(mul(uv.x, gain), uv.y, hash(uv, seed("grain"))), roughness: 0.6, opacity: alphaCutout(uv.x, 0.4), height: mul(uv.x, gain) } });`;
  const atlasRecipe = `import { defineMaterial, external, uv, vec3 } from "@superspec/material/v1";
    const baked = vec3(uv.x, uv.y, external("ink", 0.2));
    export default defineMaterial({ base: { baseColor: baked } });`;
  const paintRecipe = `import { alphaCutout, defineMaterial, mix, normal, shadeBand, sunDirection, uv, vec3 } from "@superspec/material/v1";
    export default defineMaterial({ shading: "painted", base: { baseColor: vec3(0.4), opacity: alphaCutout(uv.y, 0.5) },
      paint: mix(vec3(0.2), vec3(0.4), shadeBand(normal, sunDirection, 0.3, 1, 0.02)) });`;
  const wgslProject = {
    schemaVersion: 1, kind: "material", entry: wgslEntry, modules: {
      [wgslEntry]: recipe, [otherEntry]: recipe.replace("roughness: 0.6", "roughness: time"),
      [atlasEntry]: atlasRecipe, [paintEntry]: paintRecipe,
    },
    parameters: {}, seed: 0, resolution: 16, inspection: "final", mapping: "uv", domain: [1, 1], assets: {},
    base: { kind: "swatch" }, target: { scope: "mesh", enabled: false },
    models: [{ id: "s", kind: "aml", source: `<architecture version="1" id="s"><material id="m" color="#888888"/>${["a", "b", "c", "d"].map(id =>
      `<box id="${id}" width="1" depth="1" height="1" material="m"/>`).join("")}</architecture>` }],
    materials: [{ id: "uv", entry: wgslEntry, parameters: { gain: 0.75 }, seed: 17, meshes: ["s/a"] },
      { id: "finish", entry: otherEntry, seed: 0, meshes: ["s/b"] },
      { id: "atlas", entry: atlasEntry, seed: 0, meshes: ["s/c"] },
      { id: "paint", entry: paintEntry, seed: 0, meshes: ["s/d"] }],
  };
  const wgslRequest = writeArchive([{ name: "project.json", bytes: Buffer.from(JSON.stringify({
    ...wgslProject, shaderTarget: "wgsl", includeScenePacket: false,
  })) }]);
  const { info: requested } = unpack(await bytes(await post("shade", 28, wgslRequest, { "X-Input": "archive" })));
  const { info: legacy } = unpack(await bytes(await post("shade", 29, JSON.stringify({
    ...wgslProject, includeScenePacket: false,
  }), { "X-Input": "reuse-28" })));
  const { wgsl: linked, wgslSeeds, ...uv } = requested.metadata.materials.uv;
  const { wgslError: unavailable, ...finish } = requested.metadata.materials.finish;
  const { wgslPlan, wgslError: atlasOnly, ...atlas } = requested.metadata.materials.atlas;
  const { wgsl: painted, ...paint } = requested.metadata.materials.paint;
  assert.deepEqual(linked.inputs, [
    { kind: "uv", symbol: "ms_uv" },
    { kind: "parameter", name: "gain", symbol: "ms_p0", type: "scalar" },
    { kind: "seed", name: "grain", symbol: "ms_seed0" },
  ]);
  assert.deepEqual(wgslSeeds, { grain: 1400658751 });
  assert.deepEqual(linked.outputs, [{ name: "base_color", type: "vec3" }, { name: "height", type: "scalar" },
    { name: "opacity", type: "scalar" }, { name: "roughness", type: "scalar" }]);
  assert.deepEqual(linked.relief.outputs, [{ name: "height", type: "scalar" }]);
  assert.deepEqual(linked.relief.inputs, linked.inputs.slice(0, 2));
  assert.equal(linked.alphaCutoff, 0.4);
  assert.ok(linked.source.startsWith(`fn ms_material_${linked.id}(`));
  assert.match(unavailable, /finish\.material\.ts:\d+:\d+.*bind Time/);
  assert.match(atlasOnly, /atlas\.material\.ts:\d+:\d+.*needs an atlas/);
  assert.deepEqual(wgslPlan.shader.inputs, [
    { kind: "texel", symbol: "ms_texel" },
    { kind: "cpu", field: { name: "baked", uniform: "ms_cpu0", type: "vec3", planes: ["ink"], images: [], edges: false, parameters: [], seed: false } },
  ]);
  assert.equal(painted.painted, true);
  assert.deepEqual(painted.outputs.at(-1), { name: "paint", type: "vec3" });
  assert.deepEqual(painted.inputs.filter(input => input.kind === "render").map(input => input.name), ["sun_direction", "cast_shadow"]);
  assert.deepEqual(painted.shadowMask.outputs, [{ name: "opacity", type: "scalar" }]);
  assert.deepEqual(painted.shadowMask.inputs, [{ kind: "uv", symbol: "ms_uv" }]);
  assert.deepEqual({ uv, finish, atlas, paint }, legacy.metadata.materials);
  if (process.env.CHECK_WASM_PARITY === "1") {
    const { Authoring } = await import("../generated/wasm/superspec_wasm.js");
    const compiler = new Authoring();
    try {
      const input = JSON.stringify(wgslProject);
      const wasm = JSON.parse(compiler.shade_project(input, 28, false, "wgsl"));
      assert.equal(wasm.success, true, JSON.stringify(wasm.diagnostics));
      assert.deepEqual(wasm.metadata, requested.metadata);
      const legacyWasm = JSON.parse(compiler.shade_project(input, 29, false));
      assert.deepEqual(legacyWasm.metadata, legacy.metadata);
    } finally { compiler.free(); }
  }
  const { project: paintedRoom } = buildProject(16, undefined, { painted: true, batches: false, authoredUvs: true });
  const paintedGlb = await bytes(await post("glb-png", 30, JSON.stringify(paintedRoom)));
  const sceneJson = JSON.parse(paintedGlb.toString("utf8", 20, 20 + paintedGlb.readUInt32LE(12)));
  const published = sceneJson.materials.find(material => material.extras?.materialSpec?.wgsl);
  assert.ok(published, "The world-mapped painted slab keeps a linked program alongside its maps.");
  assert.ok(published.pbrMetallicRoughness.baseColorTexture);
  const spec = published.extras.materialSpec;
  assert.equal(spec.shading, "painted");
  assert.ok(spec.program.source.includes("void ms_evaluate()"));
  assert.equal(spec.program.wgsl, undefined);
  assert.equal(spec.wgsl.version, 1);
  assert.equal(spec.wgsl.values.threshold, 0.55);
  assert.equal(spec.wgsl.shader.painted, true);
  withLinkedPaintImage(paintedRoom);
  const imageGlb = await bytes(await post("glb-png", 31, JSON.stringify(paintedRoom)));
  const imageJsonLength = imageGlb.readUInt32LE(12);
  const imageScene = JSON.parse(imageGlb.toString("utf8", 20, 20 + imageJsonLength));
  const imageMaterial = imageScene.materials.find(material => material.extras?.materialSpec?.wgsl);
  assert.ok(imageMaterial.pbrMetallicRoughness.baseColorTexture);
  const imageSpec = imageMaterial.extras.materialSpec;
  assert.equal(imageSpec.program, undefined);
  assert.equal(imageSpec.wgsl.mapping, "world");
  const imageId = imageSpec.wgsl.images[linkedImage];
  assert.deepEqual(Object.keys(imageSpec.wgslImageViews), [imageId]);
  const imageView = imageScene.bufferViews[imageSpec.wgslImageViews[imageId]];
  const imageStart = 28 + imageJsonLength + (imageView.byteOffset ?? 0);
  assert.deepEqual(imageGlb.subarray(imageStart, imageStart + imageView.byteLength), Buffer.from(paintedRoom.assets[linkedImage], "base64"));
  assert.deepEqual(imageSpec.wgsl.shader.inputs.filter(input => input.kind === "image").map(input => input.linear).sort(), [false, true]);
  const imageProject = process.env.CHECK_WASM_PARITY === "1" ? JSON.stringify(paintedRoom) : undefined;
  if (process.env.MATERIAL_WGSL_GLB_OUTPUT) await writeFile(process.env.MATERIAL_WGSL_GLB_OUTPUT, imageGlb);
  withLinkedReceiverCoordinates(paintedRoom);
  const coordinateGlb = await bytes(await post("glb-png", 32, JSON.stringify(paintedRoom)));
  const coordinateJsonLength = coordinateGlb.readUInt32LE(12);
  const coordinateScene = JSON.parse(coordinateGlb.toString("utf8", 20, 20 + coordinateJsonLength));
  const coordinateReceivers = coordinateScene.meshes.flatMap(mesh => mesh.primitives.flatMap(primitive => {
    const spec = coordinateScene.materials[primitive.material]?.extras?.materialSpec?.wgsl;
    return spec ? [{ primitive, spec, receiver: primitive.extras?.materialSpecReceiver }] : [];
  }));
  const uvReceiver = coordinateReceivers.find(value => value.spec.mapping === "uv");
  assert.ok(uvReceiver);
  assert.deepEqual(uvReceiver.spec.domain, [2.5, 3.5]);
  const { _MS_UV: authoredUv, TEXCOORD_0: atlasUv, POSITION: position } = uvReceiver.primitive.attributes;
  assert.notEqual(authoredUv, atlasUv);
  assert.equal(coordinateScene.accessors[authoredUv].count, coordinateScene.accessors[position].count);
  const anchors = coordinateReceivers.filter(value => value.spec.mapping === "anchored");
  assert.equal(anchors.length, 2);
  assert.deepEqual(anchors.map(value => value.receiver.anchor.origin[2]).sort(), [-1, 1]);
  assert.ok(anchors.every(value => value.primitive.attributes._MS_UV === undefined));
  const relief = coordinateReceivers.find(value => value.spec.shader.relief);
  assert.ok(relief);
  assert.equal(relief.spec.shader.painted, undefined);
  assert.deepEqual(relief.spec.shader.relief.outputs, [{ name: "height", type: "scalar" }]);
  assert.ok(relief.spec.shader.outputs.some(output => output.name === "receiver_normal"));
  assert.ok(relief.spec.shader.outputs.some(output => output.name === "normal_offset"));
  assert.ok(coordinateScene.materials[relief.primitive.material].normalTexture);
  if (imageProject) {
    const { Authoring } = await import("../generated/wasm/superspec_wasm.js");
    const compiler = new Authoring();
    try {
      const receiverProject = JSON.stringify(paintedRoom);
      for (const [name, payload] of Object.entries(paintedRoom.assets)) compiler.set_asset(name, Buffer.from(payload, "base64"));
      const catalog = new Set([imageProject, receiverProject].flatMap(input => JSON.parse(compiler.project_library_assets(input))));
      for (const name of catalog) {
        assert.match(name, /^superspec-material:[^/]+$/);
        compiler.set_asset(name, await readFile(resolve("crates/engine/src/materialspec/assets/images", name.split(":")[1])));
      }
      const image = Buffer.from(compiler.export_project(imageProject, 31, false));
      const receivers = Buffer.from(compiler.export_project(receiverProject, 32, false));
      assert.ok(image.equals(imageGlb), "Published shader image GLBs must agree byte for byte.");
      assert.ok(receivers.equals(coordinateGlb), "Published receiver GLBs must agree byte for byte.");
    } finally { compiler.free(); }
  }
  if (process.env.MATERIAL_WGSL_RECEIVER_GLB_OUTPUT) await writeFile(process.env.MATERIAL_WGSL_RECEIVER_GLB_OUTPUT, coordinateGlb);
  assert.equal((await post("close", 33)).status, 204);
  assert.equal((await fetch(path + "snapshot", { headers })).status, 410);
  const sessions = [];
  for (let i = 0; i < 5; i++) {
    const response = await fetch(address + "/api/session", { method: "POST", headers });
    assert.equal(response.status, 201);
    sessions.push((await response.json()).session);
  }
  assert.equal((await fetch(address + "/api/session/" + sessions[0] + "/snapshot", { headers })).status, 410);
  // An editor can retain an old revision after the native host starts a new session.
  // Changed charts must then be raw even if the client still owns that older chart key.
  const newSessionInput = { ...resized, assets: sceneProject.assets, heldShadingBlocks: inventory };
  const newSessionFrame = await bytes(await fetch(address + "/api/session/" + sessions.at(-1) + "/shade-layouts", {
    method: "POST", headers: { ...headers, "X-Revision": "1", "X-Input": "archive" },
    body: writeArchive([{ name: "project.json", bytes: Buffer.from(JSON.stringify(newSessionInput)) },
      ...companions.map(([, value], i) => ({ name: "assets/" + i, bytes: Buffer.from(value, "base64") }))]),
  }));
  assert.ok(unpack(newSessionFrame).info.chartRecordSpans.every(span => span.length === 2));
  assert.deepEqual(decodeReport(newSessionFrame, held).layouts, allData.layouts);
});
