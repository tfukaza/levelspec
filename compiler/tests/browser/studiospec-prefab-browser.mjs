import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";

const server = await preview({ configFile: false, build: { outDir: resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor") },
  preview: { host: "127.0.0.1", port: 0 } });
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/index.html?prefabs=1`);
  const picker = page.getByLabel("Catalog prefab");
  const source = page.getByLabel("Prefab source");
  const viewport = page.locator("#viewport");
  async function readyAfter(previous) {
    await page.waitForFunction(prior => {
      const state = document.querySelector("#status")?.dataset.state;
      const revision = document.querySelector("#viewport")?.dataset.revision;
      return state === "error" || (state === "ready" && revision && revision !== prior);
    }, previous, { timeout: 120000 });
    assert.equal(await page.locator("#status").getAttribute("data-state"), "ready", await page.locator("#diagnostics").textContent());
  }
  await readyAfter(null);
  assert.equal(await picker.inputValue(), "@standard/gates/garden.prefab.json");
  for (const [asset, root] of [["signs/critical-power-01", "industrial-critical-power-01"], ["concrete/slab", "concrete-slab"]]) {
    const revision = await viewport.getAttribute("data-revision");
    await picker.selectOption(`@standard/${asset}.prefab.json`);
    await readyAfter(revision);
    assert.equal(JSON.parse(await source.inputValue()).root.id, root);
    assert.equal(await page.getByLabel("Game object", { exact: true }).inputValue(), root);
  }
  await page.getByText("Generate prefab", { exact: true }).click();
  await page.getByLabel("Build generator").selectOption("construction.framed-office");
  await page.getByLabel("Generator parameters").fill('{"floors":3}');
  const revision = await viewport.getAttribute("data-revision");
  await page.getByRole("button", { name: "Build prefab" }).click();
  await readyAfter(revision);
  const built = JSON.parse(await source.inputValue());
  assert.equal(built.format, "studiospec-prefab");
  assert.ok(built.root.children.length >= 3);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download prefab" }).click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), built.root.id + ".prefab.json");
  assert.deepEqual(JSON.parse(await readFile(await download.path(), "utf8")), built);
  assert.deepEqual(errors, []);
  console.log("Prefab Studio opened catalog models and geometry, built an office, and downloaded its definition.");
} finally {
  await browser?.close();
  await server.close();
}
