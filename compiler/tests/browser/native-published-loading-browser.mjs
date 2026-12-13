/** Run against the built native viewer. The delayed companion uses the ordinary Rustwater fixture. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { PNG } from "pngjs";
import { launchBrowser } from "../../tools/browser.mjs";
import { nativeExecutable } from "../../tools/native-executable.mjs";
import { buildProject } from "../studio/test-scene/build.mjs";

const viewer = resolve(process.env.STUDIO_UI_ROOT ?? "generated/native-viewer");
const packet = execFileSync(nativeExecutable("levelspec-compiler", process.env.RUST_CLI), ["scene", "tests/fixtures/aml/rust-materials.aml"]);
const glb = Buffer.from(buildProject(64).glb), jsonLength = glb.readUInt32LE(12);
const document = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
document.buffers[0].uri = "rustwater.bin";
// A texture can complete while the independent geometry buffer is still held.
const texture = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([255, 255, 255, 255]) });
const imageIndex = (document.images ??= []).push({ uri: "rustwater-color.png" }) - 1;
const textureIndex = (document.textures ??= []).push({ source: imageIndex }) - 1;
const material = document.materials[document.meshes[0].primitives[0].material];
(material.pbrMetallicRoughness ??= {}).baseColorTexture = { index: textureIndex };
const gltf = Buffer.from(JSON.stringify(document)), companion = glb.subarray(28 + jsonLength);
const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".gltf": "model/gltf+json", ".png": "image/png" };
  try {
    let bytes;
    if (pathname === "/fixtures/rustwater.gltf") bytes = gltf;
    else if (pathname === "/fixtures/rustwater.bin") bytes = companion;
    else if (pathname === "/fixtures/rustwater-color.png") bytes = texture;
    else if (pathname === "/artifacts/textured.packet") bytes = packet;
    else {
      const path = resolve(viewer, "." + pathname);
      if (!path.startsWith(viewer + sep)) { response.writeHead(403).end(); return; }
      bytes = await readFile(path);
    }
    response.writeHead(200, { "Content-Type": mime[extname(pathname)] ?? "application/octet-stream", "Cache-Control": "no-store" });
    response.end(request.method === "HEAD" ? undefined : bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const url = origin + "/native.html?gltf=/fixtures/rustwater.gltf&renderer=webgl&graphics=medium";

let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 720, height: 540 } });
  const requests = [], errors = [];
  await page.addInitScript(() => {
    window.publishedLoadStages = [];
    new MutationObserver(records => {
      for (const record of records)
        if (record.target.id === "status" && record.oldValue) window.publishedLoadStages.push(record.oldValue);
    }).observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ["data-stage"] });
  });
  page.on("request", request => requests.push(new URL(request.url()).pathname));
  page.on("pageerror", error => errors.push(error.message));

  let unlock;
  const gate = new Promise(resolve => { unlock = resolve; });
  await page.route("**/fixtures/rustwater.bin", async route => { await gate; await route.continue(); });
  const requested = page.waitForRequest("**/fixtures/rustwater.bin");
  await page.goto(url);
  const status = page.locator("#status"), overlay = page.locator("#published-loading");
  try {
    await requested;
    await page.waitForFunction(() => {
      const status = document.querySelector("#status");
      return status.dataset.stage === "resources" && /[1-9]\d* completed/.test(status.textContent);
    });
    assert.equal(await status.getAttribute("data-state"), "loading");
    assert.ok(requests.includes("/fixtures/rustwater-color.png"));
    assert.match(await overlay.locator("p").textContent(), /Loading scene resources/);
    assert.ok(await overlay.isVisible());
    assert.ok(!/%/.test(await overlay.locator("p").textContent()));
  } finally { unlock(); }
  await page.locator('#status[data-state="ready"][data-renderer="webgl"]').waitFor({ state: "visible" });
  assert.equal(await page.locator("#viewport canvas").count(), 1);
  assert.equal(await overlay.isVisible(), false);
  const stages = await page.evaluate(() => window.publishedLoadStages);
  let previous = -1;
  for (const stage of ["scene", "renderer", "resources", "first-frame", "visible"]) {
    const next = stages.indexOf(stage);
    assert.ok(next > previous, JSON.stringify(stages));
    previous = next;
  }
  assert.ok(!requests.some(url => /\/(?:native-)?webgpu-[^/]*\.js$/.test(url)), "a WebGL scene does not load the other backend");
  assert.deepEqual(errors, []);
  await page.close();

  for (const chunk of ["native-published", "native-gltf"]) {
    const retry = await browser.newPage({ viewport: { width: 720, height: 540 } });
    const module = new RegExp("/assets/" + chunk + "-[^/]*\\.js$");
    const block = route => route.abort();
    await retry.route(module, block);
    await retry.goto(url);
    await retry.locator('#status[data-state="error"]').waitFor({ state: "attached" });
    const recovery = retry.getByRole("button", { name: "Reload scene" });
    assert.ok(await recovery.isVisible());
    await retry.unroute(module, block);
    await recovery.click();
    await retry.locator('#status[data-state="ready"][data-renderer="webgl"]').waitFor({ state: "visible" });
    assert.equal(retry.url(), url);
    await retry.close();
  }

  const editable = await browser.newPage({ viewport: { width: 720, height: 540 } });
  // Loopback is a secure context. Emulate the Web Crypto surface of a plain LAN origin.
  await editable.addInitScript(() => Object.defineProperty(window.crypto, "subtle", { value: undefined }));
  const editableUrl = origin + "/native.html?scene=/artifacts/textured.packet&renderer=webgl";
  const packetRoute = "**/artifacts/textured.packet";
  let releasePacket;
  const packetGate = new Promise(resolve => { releasePacket = resolve; });
  const unavailable = async route => { await packetGate; await route.fulfill({ status: 503 }); };
  await editable.route(packetRoute, unavailable);
  await editable.goto(editableUrl);
  const editableOverlay = editable.locator("#published-loading");
  try {
    await editable.locator('#status[data-stage="resources"]').waitFor({ state: "attached" });
    assert.ok(await editableOverlay.isVisible());
    assert.match(await editableOverlay.locator("p").textContent(), /Downloading scene assets/);
  } finally { releasePacket(); }
  const reload = editable.getByRole("button", { name: "Reload scene" });
  await reload.waitFor({ state: "visible" });
  assert.match(await editableOverlay.locator("p").textContent(), /Request failed \(503\)/);
  await editable.unroute(packetRoute, unavailable);
  await reload.click();
  await editable.locator('#status[data-state="ready"]').waitFor({ state: "visible" });
  assert.ok(await editable.locator("#viewport canvas").isVisible());
  assert.equal(await editableOverlay.isVisible(), false);
  assert.equal(editable.url(), editableUrl);
  await editable.close();

  console.log("Published and editable resource status, failure and same-scene reload passed.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
