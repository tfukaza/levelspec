/**
 * KTX2 delivery in the built Material Studio through the production Wasm worker:
 * - Download GLB stores block-aligned KTX2 (KHR_texture_basisu) by default, keeps other images
 *   in PNG at their source dimensions, and writes PNG only when unchecked;
 * - a KTX2 GLB over the former 16 MB limit opens in Studio and renders compressed textures;
 * - with NATIVE_STUDIO set (a native superspec-studio command), the saved project rebuilt natively
 *   gives byte-identical GLBs, so browser and native share one encoder semantics.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, extname, sep } from "node:path";
import validator from "gltf-validator";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";
import { openProject, projectFile } from "../../editor/studio/project.ts";

const root = resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor");
const out = resolve("generated/material-ktx2-browser");
await mkdir(out, { recursive: true });
const server = createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (name === "/favicon.ico") { response.writeHead(204).end(); return; }
    const path = resolve(root, name === "/" ? "index.html" : `.${name}`);
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    response.setHeader("Content-Type", { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png" }[extname(path)] ?? "application/octet-stream");
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise(done => server.listen(0, "127.0.0.1", done));

/** The JSON document of a GLB. */
function document(bytes) {
  const length = bytes.readUInt32LE(12);
  return JSON.parse(bytes.subarray(20, 20 + length).toString("utf8"));
}
function embeddedImage(bytes, doc, image) {
  const view = doc.bufferViews[image.bufferView], binary = 28 + bytes.readUInt32LE(12);
  const offset = binary + (view.byteOffset ?? 0);
  return bytes.subarray(offset, offset + view.byteLength);
}
async function validate(bytes, name) {
  const report = await validator.validateBytes(new Uint8Array(bytes), { uri: name, maxIssues: 50 });
  assert.equal(report.issues.numErrors, 0, `${name}: ${JSON.stringify(report.issues.messages.filter(m => m.severity === 0), null, 1)}`);
  return report;
}

const timings = {};
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // The item catalog is served by the native Studio alone; this static server answers it with 404, which the page ignores.
  page.on("console", message => {
    if (message.type() === "error" && !message.location().url.includes("/api/geometry-catalog")) errors.push(message.text());
  });
  const ready = async () => {
    await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status")?.dataset.state), {}, { timeout: 300000 });
    assert.equal(await page.locator("#status").getAttribute("data-state"), "ready", await page.locator("#status").textContent());
  };
  const rebuilt = async action => {
    const before = Number(await page.locator("#viewport").getAttribute("data-input-revision") ?? 0);
    await action();
    await page.waitForFunction(start => Number(document.querySelector("#viewport").dataset.inputRevision ?? 0) > start, before, { timeout: 300000 });
    await ready(); await waitForFrames(page);
  };
  const download = async button => {
    const pending = page.waitForEvent("download", { timeout: 300000 });
    await page.locator(button).click();
    return readFile(await (await pending).path());
  };

  await page.goto(`http://127.0.0.1:${server.address().port}/geometry.html`);
  await ready();
  await rebuilt(() => page.locator("#starter").selectOption("concrete-yard"));
  // Wait out the draft refinement so the export uses the full-size bake.
  await page.waitForTimeout(4000); await ready();

  // 1. KTX2 by default, PNG when unchecked; both valid glTF.
  assert.equal(await page.locator("#export-ktx2").isChecked(), true);
  // Records every status message, to check that texture encoding reports its progress.
  await page.evaluate(() => {
    const status = document.querySelector("#status");
    window.statusLog = [];
    new MutationObserver(() => window.statusLog.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
  });
  let started = Date.now();
  const ktx2 = await download("#export-glb");
  timings.ktx2Export = Date.now() - started;
  await ready();
  const log = await page.evaluate(() => window.statusLog);
  const encoding = log.filter(text => /encoding KTX2 textures \d+ of \d+/.test(text));
  assert.ok(encoding.length >= 2 && encoding.at(-1).match(/(\d+) of \1/), `export progress: ${JSON.stringify(log)}`);
  timings.ktx2Progress = encoding.at(-1);
  await page.locator("#export-ktx2").uncheck();
  started = Date.now();
  const png = await download("#export-glb");
  timings.pngExport = Date.now() - started;
  await ready();
  await page.locator("#export-ktx2").check();
  const ktx2Document = document(ktx2);
  const pngDocument = document(png);
  assert.deepEqual(ktx2Document.extensionsRequired, ["KHR_texture_basisu"]);
  assert.ok(pngDocument.images.every(image => image.mimeType === "image/png"));
  assert.equal(ktx2Document.images.length, pngDocument.images.length);
  for (const [index, image] of ktx2Document.images.entries()) {
    const original = pngDocument.images[index];
    assert.equal(image.name, original.name);
    const source = embeddedImage(png, pngDocument, original), payload = embeddedImage(ktx2, ktx2Document, image);
    const width = source.readUInt32BE(16), height = source.readUInt32BE(20);
    if (width % 4 || height % 4) {
      assert.equal(image.mimeType, "image/png");
      assert.ok(payload.equals(source), `unaligned image changed: ${image.name}`);
    } else {
      assert.equal(image.mimeType, "image/ktx2");
      assert.deepEqual([payload.readUInt32LE(20), payload.readUInt32LE(24)], [width, height]);
    }
  }
  await validate(ktx2, "studio-ktx2.glb");
  await validate(png, "studio-png.glb");
  timings.ktx2Bytes = ktx2.length; timings.pngBytes = png.length;
  assert.ok(ktx2.length < png.length, `KTX2 ${ktx2.length} bytes, PNG ${png.length}`);
  await writeFile(resolve(out, "studio-ktx2.glb"), ktx2);
  await writeFile(resolve(out, "studio-png.glb"), png);
  const project = await download("#save-project");
  await writeFile(resolve(out, "yard.studio.json"), project);
  // Studio saves projects with large companions as .studio.zip archives; this one is written with
  // the archive threshold at zero, then reopened through Open project and exported again.
  const archive = Buffer.from(await projectFile(await openProject(new Blob([project]), "geometry"), 0).content.arrayBuffer());
  assert.equal(archive.readUInt32LE(0), 0x04034b50, "the test project uses the ZIP archive path");
  await writeFile(resolve(out, "yard.studio.zip"), archive);
  await rebuilt(() => page.locator("#open-project").setInputFiles({ name: "yard.studio.zip", mimeType: "application/zip", buffer: archive }));
  await page.waitForTimeout(4000); await ready();
  assert.ok(Buffer.compare(await download("#export-glb"), ktx2) === 0, "GLB from the reopened archive differs");
  await ready();

  // 2. Native parity: the same saved project, built natively, gives the same bytes.
  if (process.env.NATIVE_STUDIO) {
    const native = textures => execFileSync(process.env.NATIVE_STUDIO_SHELL ?? process.env.NATIVE_STUDIO,
      [...(process.env.NATIVE_STUDIO_SHELL ? [process.env.NATIVE_STUDIO] : []), "glb", process.env.NATIVE_PROJECT ?? resolve(out, "yard.studio.json"), "--textures", textures],
      { maxBuffer: 1024 * 1024 * 1024 });
    assert.ok(Buffer.compare(native("png"), png) === 0, "native PNG GLB differs from the browser's");
    assert.ok(Buffer.compare(native("ktx2"), ktx2) === 0, "native KTX2 GLB differs from the browser's");
    // The same project as a .studio.zip archive (how Studio saves large projects) builds the same GLB.
    const archived = execFileSync(process.env.NATIVE_STUDIO_SHELL ?? process.env.NATIVE_STUDIO,
      [...(process.env.NATIVE_STUDIO_SHELL ? [process.env.NATIVE_STUDIO] : []), "glb", process.env.NATIVE_ARCHIVE ?? resolve(out, "yard.studio.zip"), "--textures", "ktx2"],
      { maxBuffer: 1024 * 1024 * 1024 });
    assert.ok(Buffer.compare(archived, ktx2) === 0, "native KTX2 GLB from the project archive differs");
    timings.nativeParity = true;
  }

  // 3. A KTX2 GLB larger than the former 16 MB limit opens and renders compressed textures.
  const large = process.env.LARGE_GLB;
  if (large) {
    // From a fresh page: a scene project composes its own models and ignores an opened base.
    await page.goto(`http://127.0.0.1:${server.address().port}/geometry.html`);
    await ready();
    started = Date.now();
    await rebuilt(() => page.locator("#open-glb").setInputFiles(large));
    timings.largeOpen = Date.now() - started;
    const kinds = await page.evaluate(() => JSON.parse(document.querySelector("#viewport").dataset.textureKinds ?? "{}"));
    // KTX2 maps upload compressed; PNG maps as images.
    const delivered = document(await readFile(large));
    const compressed = (delivered.extensionsRequired ?? []).includes("KHR_texture_basisu");
    assert.equal((kinds.compressed ?? 0) > 0, compressed, `textures ${JSON.stringify(kinds)}`);
    if (!compressed) assert.ok((kinds.image ?? 0) > 0);
    timings.largeTextures = kinds;
  }
  assert.deepEqual(errors.filter(error => !/Source could not be compiled|MS_/.test(error)), [], errors.join("\n"));
} finally {
  await browser?.close();
  server.close();
}
console.log(`Material KTX2 browser acceptance passed: ${JSON.stringify(timings)}`);
