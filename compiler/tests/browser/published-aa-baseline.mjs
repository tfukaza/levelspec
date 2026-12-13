/** Manual hardware baseline. WEBGPU_WASHROOM is the baked Rustwater Station GLB. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { HalfFloatType, RedFormat, RGBAFormat } from "three";
import { build } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";
import { sceneStyle } from "../../adapters/three/src/style.ts";

const source = process.env.WEBGPU_WASHROOM;
if (!source) throw Error("Set WEBGPU_WASHROOM to the baked Rustwater Station GLB.");
const scale = Number(process.env.AA_RENDER_SCALE ?? 1);
const graphOnly = process.argv.includes("--verify-graph-only");
const lineOnly = process.argv.includes("--verify-line-only");
const smoothPreview = process.argv.includes("--smooth-preview");
const glintPreview = process.argv.includes("--glint-preview");
const glintOnly = process.argv.includes("--verify-glint-only");
if (!Number.isFinite(scale) || scale < .5 || scale > 1.5) throw Error("AA_RENDER_SCALE must be between .5 and 1.5.");
const repository = fileURLToPath(new URL("../../", import.meta.url));
const fixture = fileURLToPath(new URL("./published-aa-baseline.fixture.ts", import.meta.url));
const bytes = await readFile(source);
const digest = data => createHash("sha256").update(data).digest("hex");

// Keep all original maps, glTF BIN, operations and framing. Older Rustwater
// exports lacked an explicit display-AA request, which must be present in all arms.
assert(bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "glTF" && bytes.readUInt32LE(4) === 2
  && bytes.readUInt32LE(8) === bytes.length && bytes.toString("ascii", 16, 20) === "JSON", "Expected a complete GLB.");
const jsonEnd = 20 + bytes.readUInt32LE(12);
assert(jsonEnd <= bytes.length, "Truncated GLB scene.");
const json = JSON.parse(bytes.toString("utf8", 20, jsonEnd)), tail = bytes.subarray(jsonEnd);
const scene = json.scenes[json.scene ?? 0];
assert(scene.extras?.worldSpec === true, "Expected a published Rustwater scene with WorldSpec lighting.");
assert(!scene.extras.cityLod, "The AA fixture must keep its source binary and does not republish a city LOD sidecar.");
const request = scene.extras.worldSpecRender ??= { version: 1, style: json.extras?.superspec?.style ?? { version: 1 } };
const authoredDisplay = (request.effects ?? []).includes("displayAntialiasing");
let asset = bytes;
const encode = content => {
  const body = Buffer.from(JSON.stringify(content)), size = (body.length + 3) & ~3;
  const header = Buffer.alloc(20 + size, 0x20);
  bytes.copy(header, 0, 0, 20);
  header.writeUInt32LE(header.length + tail.length, 8);
  header.writeUInt32LE(size, 12);
  body.copy(header, 20);
  return Buffer.concat([header, tail]);
};
if (!authoredDisplay) {
  request.effects = [...request.effects ?? [], "displayAntialiasing"];
  asset = encode(json);
}
const glintAssets = new Map();
if (glintPreview) {
  const style = sceneStyle({ render: request });
  for (const [mode, glintBlur] of [["glint-off", 0], ["glint-on", .75]]) {
    scene.extras.worldSpecRender = { ...request, version: 1, style: { ...style, glintBlur } };
    glintAssets.set(`/asset/rustwater-${mode}.glb`, encode(json));
  }
}
const edgeGlintMaterials = (json.materials ?? []).filter(material =>
  material.extras?.materialSpec?.live?.some(operation => operation.id === "edgeGlint")).length;

const outputParent = resolve(process.env.AA_OUTPUT ?? "generated/verification/screen-aa");
await mkdir(outputParent, { recursive: true });
const output = await mkdtemp(resolve(outputParent, "baseline-"));
const three = process.env.AA_THREE_PEER && resolve(process.env.AA_THREE_PEER);
const peer = three ? JSON.parse(await readFile(resolve(three, "package.json"), "utf8")) : undefined;
const alias = three && [
  { find: /^three$/, replacement: resolve(three, "build/three.module.js") },
  { find: /^three\/webgpu$/, replacement: resolve(three, "build/three.webgpu.js") },
  { find: /^three\/tsl$/, replacement: resolve(three, "build/three.tsl.js") },
  { find: /^three\/addons\//, replacement: resolve(three, "examples/jsm") + "/" },
];
await build({ configFile: false, root: repository, publicDir: false, resolve: { dedupe: ["three"], ...(alias ? { alias } : {}) }, build: {
  target: "esnext", outDir: resolve(output, "app"), minify: false,
  rollupOptions: { input: fixture, output: { entryFileNames: "benchmark.js" } },
} });
const input = { source: resolve(source), sha256: digest(bytes), fixtureSha256: digest(asset), authoredDisplay,
  displayRequestAddedToFixture: !authoredDisplay, edgeGlintMaterials, ...(peer ? { threePeer: peer.version } : {}) };
await writeFile(resolve(output, "input.json"), JSON.stringify(input, null, 2) + "\n");
if (process.argv.includes("--prepare-only")) {
  console.log(JSON.stringify({ output, input }));
  process.exit(0);
}

const assetDirectory = dirname(resolve(source));
const appDirectory = resolve(output, "app");
const basis = three ? resolve(three, "examples/jsm/libs/basis")
  : dirname(fileURLToPath(import.meta.resolve("three/addons/libs/basis/basis_transcoder.js")));
const mime = { ".js": "text/javascript", ".wasm": "application/wasm", ".png": "image/png",
  ".glb": "model/gltf-binary", ".json": "application/json" };
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url, "http://localhost").pathname;
    if (path === "/") {
      return response.writeHead(200, { "Content-Type": "text/html" }).end(
        '<!doctype html><meta charset="UTF-8"><style>body{margin:0;overflow:hidden}</style><script type="module" src="/app/benchmark.js"></script>');
    }
    if (path === "/asset/rustwater.glb") return response.writeHead(200, { "Content-Type": mime[".glb"], "Cache-Control": "no-store" }).end(asset);
    if (glintAssets.has(path)) return response.writeHead(200, { "Content-Type": mime[".glb"], "Cache-Control": "no-store" }).end(glintAssets.get(path));
    if (path === "/favicon.ico") return response.writeHead(204).end();
    const [, namespace, ...parts] = path.split("/");
    const root = { asset: assetDirectory, app: appDirectory, basis }[namespace];
    if (!root) return response.writeHead(404).end();
    const file = resolve(root, ...parts.map(decodeURIComponent));
    if (!file.startsWith(root + sep)) return response.writeHead(403).end();
    const info = await stat(file);
    if (!info.isFile()) return response.writeHead(404).end();
    const { size } = info;
    const stream = createReadStream(file);
    stream.on("error", error => response.destroy(error));
    response.writeHead(200, { "Content-Type": mime[extname(file)] ?? "application/octet-stream", "Content-Length": size, "Cache-Control": "no-store" });
    stream.pipe(response);
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const url = "http://127.0.0.1:" + server.address().port;

const metrics = values => {
  const finite = values.filter(Number.isFinite).sort((a, b) => a - b);
  const percentile = p => finite[Math.ceil(finite.length * p) - 1];
  return finite.length ? { median: percentile(.5), p95: percentile(.95), count: finite.length } : null;
};
const colorDelta = (a, b) => {
  assert(a.length === b.length);
  let changed = 0, error = 0;
  for (let offset = 0; offset < a.length; offset += 4) {
    let delta = 0;
    for (let channel = 0; channel < 3; channel++) delta += Math.abs(a[offset + channel] - b[offset + channel]);
    if (delta) changed++;
    error += delta;
  }
  return { changed, meanChannelDelta: error / (a.length / 4 * 3) };
};
const reports = [], stills = new Map();
let browser;
try {
  browser = await launchBrowser();
  if (glintOnly || glintPreview) {
    const page = await browser.newPage({ viewport: { width: 64, height: 64 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    try {
      await page.goto(url);
      await page.waitForFunction(() => typeof window.validateGlintBlur === "function");
      const proof = await page.evaluate(() => window.validateGlintBlur());
      assert.deepEqual(errors, [], "Unexpected browser or device errors.");
      await writeFile(resolve(output, "glint-energy.json"), JSON.stringify(proof, null, 2) + "\n");
      console.log(JSON.stringify({ output, proof }));
    } finally { await page.close(); }
  }
  if (lineOnly) {
    const page = await browser.newPage({ viewport: { width: 64, height: 64 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    try {
      await page.goto(url);
      await page.waitForFunction(() => typeof window.validateLineFilter === "function");
      const proof = await page.evaluate(() => window.validateLineFilter());
      assert.deepEqual(errors, [], "Unexpected browser or device errors.");
      await writeFile(resolve(output, "screen-line.json"), JSON.stringify(proof, null, 2) + "\n");
      console.log(JSON.stringify({ output, proof }));
    } finally { await page.close(); }
  }
  if (graphOnly || process.argv.includes("--verify-graph")) {
    const page = await browser.newPage({ viewport: { width: 96, height: 64 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    try {
      await page.goto(url);
      await page.waitForFunction(() => typeof window.validateAaGraph === "function");
      const graph = await page.evaluate(async () => {
        window.aaGraph = await window.validateAaGraph();
        return window.aaGraph.info;
      });
      assert.equal(graph.hostSamples, 4);
      assert.deepEqual(graph.borrowed, [{ samples: 1, color: true, selected: false }]);
      assert.deepEqual(graph.direct, [{ samples: 4, color: false, selected: false }]);
      const outlines = [{ samples: 1, color: true, selected: false }, { samples: 1, color: true, selected: true }];
      assert.deepEqual(graph.outlineOne.sort((a, b) => a.selected - b.selected), outlines);
      assert.deepEqual(graph.outlineFour.sort((a, b) => a.selected - b.selected), outlines.map(draw => ({ ...draw, samples: 4 })));
      assert.deepEqual(graph.layer, [{ samples: 1, color: true, selected: false }]);
      const frame = PNG.sync.read(await page.locator("canvas").screenshot({ path: resolve(output, "screen-layer.png") }));
      const pixel = (x, y) => [...frame.data.subarray(4 * (y * frame.width + x), 4 * (y * frame.width + x) + 4)];
      const colors = { writer: pixel(67, 32), ordinary: pixel(29, 32), background: pixel(0, 0) };
      assert.ok(colors.writer[0] >= 185 && colors.writer[0] <= 196, `Expected a visible narrow layer writer. Got ${colors.writer}.`);
      assert.deepEqual(colors.ordinary, [0, 0, 0, 255]);
      assert.deepEqual(colors.background, [0, 0, 0, 255]);
      await page.evaluate(() => window.aaGraph.dispose());
      assert.deepEqual(errors, [], "Unexpected browser or device errors.");
      await writeFile(resolve(output, "screen-graph.json"), JSON.stringify({ graph, colors }, null, 2) + "\n");
      console.log(JSON.stringify({ output, graph, colors }));
    } finally { await page.close(); }
  }
  const modes = graphOnly || lineOnly || glintOnly ? [] : glintPreview ? ["glint-off", "glint-on"]
    : smoothPreview ? ["msaa", "smooth-unfiltered", "smooth"] : ["none", "display", "msaa"];
  for (const mode of modes) {
    const page = await browser.newPage({ viewport: { width: 960, height: 640 }, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    try {
      await page.goto(url);
      await page.waitForFunction(() => typeof window.startAaBaseline === "function");
      const info = await page.evaluate(async ({ mode, scale }) => {
        window.aaBaseline = await window.startAaBaseline(mode, scale);
        return window.aaBaseline.info;
      }, { mode, scale });
      assert(info.adapter.isFallbackAdapter !== true || process.env.SOFTWARE_RENDERING === "1", "Select the hardware browser for the AA baseline.");
      const timings = await page.evaluate(async () => {
        const runs = [];
        for (let i = 0; i < 24; i++) runs.push(await window.aaBaseline.frame(i / 23, true));
        return runs;
      });
      await page.evaluate(() => window.aaBaseline.frame(.5));
      const canvas = page.locator("canvas");
      const still = PNG.sync.read(await canvas.screenshot({ path: resolve(output, mode + "-still.png") }));
      const pixels = still.data;
      const colors = new Set();
      for (let i = 0; i < pixels.length; i += 4 * 17) colors.add(pixels.readUIntBE(i, 3));
      assert(colors.size > 25, "The benchmark camera missed the lit Rustwater geometry.");
      stills.set(mode, pixels);
      // Move the camera in small increments to expose unstable thin edges. Captures are outside the timed frames.
      const motion = [];
      let previous;
      for (let frame = 0; frame < 8; frame++) {
        await page.evaluate(t => window.aaBaseline.frame(t), frame / 7);
        const sample = PNG.sync.read(await canvas.screenshot({ path: resolve(output, mode + "-" + frame + ".png") })).data;
        if (previous) motion.push(colorDelta(previous, sample));
        previous = sample;
      }
      await page.evaluate(() => window.aaBaseline.dispose());
      assert.deepEqual(errors, [], "Unexpected browser or device errors.");
      const report = { ...info, timings: { submitMs: metrics(timings.map(r => r.submitMs)),
        queueDrainMs: metrics(timings.map(r => r.drainMs)), gpuTimestampMs: metrics(timings.map(r => r.gpuMs)) }, motion };
      reports.push(report);
      console.log(JSON.stringify(report));
    } finally { await page.close(); }
  }
  if (modes.length) {
    const pairs = glintPreview ? { glintBlur: ["glint-off", "glint-on"] }
      : smoothPreview ? { lineFilter: ["smooth-unfiltered", "smooth"], smoothToMsaa: ["msaa", "smooth"] }
      : { displayEffect: ["none", "display"], multisampling: ["display", "msaa"] };
    const comparisons = Object.fromEntries(Object.entries(pairs).map(([name, [first, second]]) => {
      const delta = colorDelta(stills.get(first), stills.get(second));
      assert(delta.changed > 0, `Expected ${first} and ${second} to differ at the matched pose.`);
      return [name, delta];
    }));
    if (glintPreview) {
      const [off, on] = reports;
      const color = report => report.draws.filter(pass => pass.scene && pass.attachments.some(output => output.name === "output"));
      assert.equal(color(on).length, color(off).length, "Glint blur should share the main scene draw.");
      assert.ok(!color(off).flatMap(draw => draw.attachments).some(attachment => ["glint", "keepSharp"].includes(attachment.name)));
      const draws = on.draws.filter(pass => pass.name.startsWith("Glint blur "));
      const [width, height] = on.buffer, half = [Math.ceil(width / 2), Math.ceil(height / 2)];
      assert.equal(draws.length, 2 * color(on).length);
      for (const draw of draws) { assert.deepEqual(draw.size, half); assert.equal(draw.samples, 1); }
      const main = color(on)[0];
      const attachments = main.attachments.filter(attachment => ["glint", "keepSharp"].includes(attachment.name));
      assert.deepEqual(attachments, [
        { name: "glint", format: RGBAFormat, type: HalfFloatType }, { name: "keepSharp", format: RedFormat, type: HalfFloatType },
      ]);
      const stores = main.samples === 1 ? 1 : main.samples + 1;
      comparisons.glintTargets = { extraBytes: 10 * width * height * stores + 16 * half[0] * half[1],
        samples: main.samples, sceneSize: [width, height], blurSize: half };
    }
    await writeFile(resolve(output, "receipt.json"), JSON.stringify({ input, scale, reports, ...comparisons }, null, 2) + "\n");
    console.log(JSON.stringify({ output, ...comparisons }));
  }
} finally {
  try { await browser?.close(); }
  finally { await new Promise(done => server.close(done)); }
}
