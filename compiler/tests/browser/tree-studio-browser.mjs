import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";
import { createHash } from "node:crypto";
import { planTreeGrowth } from "../../plugins/treespec/growth.ts";

export async function checkBranchExports(exportTree) {
  const fixture = new URL("../../crates/engine/src/treespec/fixtures/trees/editable-canopy.tree.json", import.meta.url);
  const hashes = new Set();
  for (const [i, arrangement] of [{ kind: "single" }, { kind: "alternating" }, { kind: "whorled", count: 3 }].entries()) {
    const plant = JSON.parse(await readFile(fixture, "utf8"));
    const limb = plant.growth.rules.limb;
    limb.shape.count = 4 + i;
    limb.arrangement = arrangement;
    plant.growth.crown = { profile: [[0, 2], [3, 1.7 + i * 0.1], [9, 0.1]] };
    const raw = JSON.stringify(plant).replace(/"seed":\d+/, '"seed":18446744073709551615');
    const planned = planTreeGrowth(raw);
    assert.equal(JSON.parse(planned).growth.rules.limb.arrangement.kind, "angles");
    const digest = bytes => createHash("sha256").update(bytes).digest("hex");
    const reference = digest(await exportTree(raw));
    assert.equal(digest(await exportTree(planned)), reference, arrangement.kind);
    hashes.add(reference);
  }
  assert.equal(hashes.size, 3);
}

export const specimenAml = '<architecture version="1" id="tree" theme="standard-painterly"><foliage id="plant" src="tree.tree.json"/></architecture>';

/** Exercise the same placed TreeSpec in a static editor and the native Studio server. */
export async function checkTreeStudio(browser, origin) {
  const page = await browser.newPage();
  try {
    await page.goto(new URL("index.html?treespec=1", origin).href);
    const status = page.locator("#status");
    const source = page.getByLabel("TreeSpec source", { exact: true });
    const ready = async () => {
      await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status")?.dataset.state), undefined, { timeout: 90_000 });
      assert.equal(await status.getAttribute("data-state"), "ready", await page.locator("#diagnostics").textContent());
    };
    await ready();
    const original = JSON.parse(await source.inputValue());
    assert.equal(original.format, "treespec");
    const initial = await page.locator("#viewport").getAttribute("data-revision");
    await source.fill("{");
    await page.waitForFunction(() => document.querySelector("#status")?.dataset.state === "error");
    assert.equal(await page.locator("#viewport").getAttribute("data-revision"), initial);
    const revised = JSON.stringify(original, null, 2);
    await source.fill(revised);
    await ready();
    assert.notEqual(await page.locator("#viewport").getAttribute("data-revision"), initial);

    await page.getByText("Growth controls", { exact: true }).click();
    const height = page.getByLabel("Trunk height (m)", { exact: true });
    await height.fill(String(original.trunk.height * 0.9));
    await height.press("Tab");
    await ready();
    const edited = await source.inputValue();
    assert.equal(JSON.parse(edited).trunk.height, original.trunk.height * 0.9);
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download TreeSpec" }).click();
    const file = await pending;
    assert.equal(await readFile(await file.path(), "utf8"), edited);
    await page.getByLabel("Open TreeSpec and companions").setInputFiles({
      name: "saved.tree.json", mimeType: "application/json", buffer: Buffer.from(edited),
    });
    await ready();
    assert.equal(await source.inputValue(), edited);
    assert.match(await page.locator("#aml").inputValue(), /<object id="specimen"/);
    await page.getByLabel("Foliage starter").selectOption("@standard/grass/painted.grass.json");
    await ready();
    assert.equal(JSON.parse(await source.inputValue()).kind, "grass");
  } finally { await page.close(); }
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const wasm = await import("../../generated/wasm/superspec_wasm.js");
  wasm.initSync({ module: await readFile(new URL("../../generated/wasm/superspec_wasm_bg.wasm", import.meta.url)) });
  const compiler = new wasm.Compiler();
  try {
    await checkBranchExports(source => {
      compiler.set_asset("tree.tree.json", new TextEncoder().encode(source));
      return compiler.export_glb(specimenAml, false, false);
    });
  } finally { compiler.free(); }
  const origin = process.env.STUDIO_URL;
  const server = origin ? undefined : await preview({ configFile: false, build: { outDir: resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor") },
    preview: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    browser = await launchBrowser();
    await checkTreeStudio(browser, origin ?? "http://127.0.0.1:" + server.httpServer.address().port);
    console.log("Verified TreeSpec editing, invalid draft recovery, downloaded sources, reopen, and grass.");
  } finally {
    await browser?.close();
    if (server) await server.close();
  }
}
