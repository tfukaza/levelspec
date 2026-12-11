import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { PNG } from "pngjs";
import { launchBrowser, waitForFrames } from "../../tools/browser.mjs";

/** Open an ordinary AML through Studio, inspect two behaviors, then stop at the original revision. */
export async function checkStudioPlay(browser, origin, fixture = "gates") {
  const page = await browser.newPage({ viewport: { width: 1050, height: 760 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    const files = fixture === "signs" ? ["signs.aml", "swing-sign.prefab.json"] : ["gates.aml"];
    await page.goto(new URL("index.html?starter=room&camera=5,-6,3&target=2,0.8,0.7", origin).href,
      { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.locator("#open-aml").setInputFiles(await Promise.all(files.map(async name => ({
      name, mimeType: name.endsWith(".aml") ? "application/xml" : "application/json",
      buffer: await readFile(new URL("../../crates/engine/src/studiospec/fixtures/" + name, import.meta.url)),
    }))));
    await page.waitForFunction(() => document.querySelector("#studio-play")?.hidden === false ||
      document.querySelector("#status")?.dataset.state === "error", undefined, { timeout: 90000 });
    assert.equal(await page.locator("#status").getAttribute("data-state"), "ready", await page.locator("#diagnostics").textContent());
    const viewport = page.locator("#viewport");
    const revision = await viewport.getAttribute("data-revision");
    const authored = await page.locator("#aml").inputValue();
    const canvas = viewport.locator("canvas:visible").last();
    await waitForFrames(page);
    const editView = PNG.sync.read(await canvas.screenshot());
    const play = page.locator("#studio-play");
    const panel = page.getByRole("form", { name: "Game object commands" });
    const send = async (path, command, arg) => {
      await panel.getByRole("combobox", { name: "Component", exact: true }).selectOption(path);
      const name = panel.getByRole("combobox", { name: "Command", exact: true });
      await name.fill(command);
      await name.press("Tab");
      if (arg !== undefined) await panel.getByLabel("Argument (JSON)").fill(JSON.stringify(arg));
      await panel.getByRole("button", { name: "Send" }).click();
      return panel.getByRole("status").textContent();
    };
    await play.click();
    assert.equal(await play.textContent(), "Stop", await page.locator("#studio-play + output").textContent());
    assert.equal(await send("east/leaf/hinge", "state"), '"closed"');
    await waitForFrames(page);
    const rest = PNG.sync.read(await canvas.screenshot());
    assert.equal(await send("east/leaf/hinge", "setOpen", true), "Sent setOpen");
    await page.waitForFunction(() => {
      const form = document.querySelector('form[aria-label="Game object commands"]');
      form.elements.command.value = "state";
      form.elements.argument.value = "";
      form.requestSubmit();
      return form.querySelector("output").value === '"open"';
    });
    assert.equal(await send("west/leaf/hinge", "state"), '"closed"');
    const moved = PNG.sync.read(await canvas.screenshot());
    assert.equal(moved.width, rest.width);
    assert.equal(moved.height, rest.height);
    let changed = 0;
    for (let i = 0; i < rest.data.length; i += 4) {
      if (Math.abs(rest.data[i] - moved.data[i]) > 15) changed++;
    }
    assert.ok(changed > 200, `Opening a gate in the AML viewport changed only ${changed} pixels`);
    await play.click();
    await waitForFrames(page);
    assert.equal(await viewport.getAttribute("data-revision"), revision);
    assert.equal(await page.locator("#aml").inputValue(), authored);
    const restored = PNG.sync.read(await canvas.screenshot());
    assert.equal(restored.width, editView.width);
    assert.equal(restored.height, editView.height);
    let different = 0;
    for (let i = 0; i < restored.data.length; i += 4) {
      if (Math.abs(restored.data[i] - editView.data[i]) > 15) different++;
    }
    assert.ok(different < restored.width * restored.height * 0.003, `Stop left ${different} changed pixels in the edit viewport`);
    await play.click();
    assert.equal(await send("east/leaf/hinge", "state"), '"closed"');
    await page.locator("#aml").fill('<architecture version="1" id="empty"><box id="floor" width="2" height=".2" depth="2"/></architecture>');
    await page.waitForFunction(() => document.querySelector("#studio-play").hidden && document.querySelector("#status").dataset.state === "ready");
    assert.equal(await panel.isVisible(), false);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const origin = process.env.STUDIO_URL;
  const server = origin ? undefined : await preview({ configFile: false, build: { outDir: resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor") },
    preview: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    browser = await launchBrowser();
    const url = origin ?? `http://127.0.0.1:${server.httpServer.address().port}`;
    await checkStudioPlay(browser, url);
    await checkStudioPlay(browser, url, "signs");
    console.log("Verified Play, commands, independent placements and Stop in the AML Studio viewport.");
  } finally {
    await browser?.close();
    if (server) await server.close();
  }
}
