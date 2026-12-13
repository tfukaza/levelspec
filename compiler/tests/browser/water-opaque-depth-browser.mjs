import assert from "node:assert/strict";
import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build, preview } from "vite";
import { isShaderFailure, launchBrowser } from "../../tools/browser.mjs";

const evidence = resolve("generated/water-opaque-depth-browser");
await mkdir(evidence, { recursive: true });
const outDir = await mkdtemp(join(evidence, "run-"));
await build({ configFile: false, root: "tests/browser", publicDir: false, logLevel: "error", resolve: { dedupe: ["three"] },
  build: { outDir, rollupOptions: { input: resolve("tests/browser/water-opaque-depth.html") } } });
const server = await preview({ configFile: false, logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await launchBrowser({ webgpu: true });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (isShaderFailure(message.text()) || /GL_INVALID|framebuffer is incomplete|feedback loop/i.test(message.text())) errors.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/water-opaque-depth.html`);
  const response = await page.waitForFunction(() => window.waterOpaqueDepth);
  const { result, error } = await response.jsonValue();
  assert.ok(result, error);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify(result));
} finally {
  await browser?.close();
  await new Promise(done => server.httpServer.close(done));
}
