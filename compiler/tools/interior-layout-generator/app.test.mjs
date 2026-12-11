import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createServer } from "vite";
import { launchBrowser, testContext } from "../browser.mjs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
async function download(page, control) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(control).click()]);
  return readFile(await file.path(), "utf8");
}

test("the interior study edits walls, fits furnishings, switches ceilings, and exports the active layout", async () => {
  const server = await createServer({ root, configFile: false, logLevel: "error", server: { host: "127.0.0.1", port: 0 } });
  let browser;
  try {
    await server.listen();
    browser = await launchBrowser();
    const context = await testContext(browser, { acceptDownloads: true, viewport: { width: 1440, height: 930 } });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`);
    await page.locator("#blueprint").waitFor();
    const starter = JSON.parse(await download(page, "#download-json"));
    assert.equal(starter.rooms.length, 2);
    assert.equal(starter.rooms[0].tableCircle.points.length, 4);
    assert.ok(starter.rooms[1].furniture.filter(p => p.kind === "chair").length >= 8);
    assert.ok(starter.rooms[1].furniture.find(p => p.kind === "display").fullWall);
    assert.equal(await page.locator('[data-opening="window"]').count(), 1);
    if (process.env.INTERIOR_LAYOUT_CAPTURE) {
      await page.getByRole("button", { name: /R02 · Graphic Pop/ }).click();
      await page.screenshot({ path: "generated/interior-layout-generator/layout.png", fullPage: true });
      await page.getByRole("button", { name: /R01 · Sculpted White/ }).click();
    }

    await page.locator("#source-seams").check();
    await page.getByRole("button", { name: "Add wall between reception-east and reception-west", exact: true }).click();
    assert.equal(JSON.parse(await download(page, "#download-json")).rooms.length, 3);
    await page.getByRole("button", { name: "Remove wall between reception-east and reception-west", exact: true }).click();
    assert.equal(JSON.parse(await download(page, "#download-json")).rooms.length, 2);
    await page.locator("#source-seams").uncheck();
    await page.locator("#ceiling").selectOption("bars");
    assert.ok((await download(page, "#download-svg")).includes('aria-label="Reflected ceiling plan"'));
    assert.equal(JSON.parse(await download(page, "#download-json")).rooms[0].ceiling.mode, "bars");
    await page.locator("#ceiling").selectOption("cove");
    if (process.env.INTERIOR_LAYOUT_CAPTURE) {
      await page.screenshot({ path: "generated/interior-layout-generator/ceiling.png", fullPage: true });
    }

    await page.locator("#preset").selectOption("compact");
    await page.locator("#plan-view").click();
    const compact = JSON.parse(await download(page, "#download-json"));
    assert.equal(compact.rooms.length, 1);
    assert.ok(compact.rooms[0].tableCircle.points.length < 4);

    for (const [preset, windows, fullWall] of [["lounge", 2, true], ["glazed-gallery", 4, false]]) {
      await page.locator("#preset").selectOption(preset);
      assert.equal(await page.locator('[data-opening="window"]').count(), windows);
      const study = JSON.parse(await download(page, "#download-json"));
      const shelf = study.rooms[0].furniture.find(p => p.kind === "display");
      assert.equal(shelf.fullWall, fullWall);
      if (process.env.INTERIOR_LAYOUT_CAPTURE) {
        await page.screenshot({ path: `generated/interior-layout-generator/${preset}-windows.png`, fullPage: true });
      }
    }

    await page.locator("#preset").selectOption("blue-glass");
    const meeting = JSON.parse(await download(page, "#download-json")).rooms[0];
    assert.equal(meeting.theme, "blue-glass");
    assert.match(await page.locator("#inspector").textContent(), /6 seats/);
    assert.equal(await page.locator('[data-furniture="conference-table"]').count(), 1);
    assert.equal(await page.locator('[data-opening="window"]').count(), 1);
    assert.equal(await page.locator("#furniture-controls").isVisible(), false);
    if (process.env.INTERIOR_LAYOUT_CAPTURE) {
      await page.screenshot({ path: "generated/interior-layout-generator/blue-glass.png", fullPage: true });
    }
    const defaultTable = meeting.furniture.find(item => item.kind === "conference-table");
    await page.locator("#scale").press("ArrowLeft");
    await page.waitForFunction(() => document.getElementById("scale-value").value === "95%");
    const resized = JSON.parse(await download(page, "#download-json")).rooms[0];
    const resizedTable = resized.furniture.find(item => item.kind === "conference-table");
    assert.match(await page.locator("#inspector").textContent(), /6 seats/);
    assert.ok(resizedTable.length < defaultTable.length && resizedTable.width < defaultTable.width);
    await page.locator("#scale").press("End");
    await page.waitForFunction(() => document.getElementById("scale-value").value === "135%");
    const expanded = JSON.parse(await download(page, "#download-json")).rooms[0];
    const expandedTable = expanded.furniture.find(item => item.kind === "conference-table");
    assert.match(await page.locator("#inspector").textContent(), /10 seats/);
    assert.ok(expandedTable.length > defaultTable.length && expandedTable.width > defaultTable.width);
    if (process.env.INTERIOR_LAYOUT_CAPTURE) {
      await page.screenshot({ path: "generated/interior-layout-generator/blue-glass-expanded.png", fullPage: true });
    }

    await page.locator("#preset").selectOption("media-display-lounge");
    const media = JSON.parse(await download(page, "#download-json")).rooms[0];
    assert.equal(media.theme, "media-display-lounge");
    assert.equal(media.ceiling.mode, "cove");
    assert.equal(await page.locator('[data-furniture="media-console"]').count(), 1);
    assert.equal(await page.locator('[data-furniture="media-shelves"]').count(), 1);
    if (process.env.INTERIOR_LAYOUT_CAPTURE) {
      await page.screenshot({ path: "generated/interior-layout-generator/media-display-lounge.png", fullPage: true });
      await page.locator("#ceiling-view").click();
      await page.screenshot({ path: "generated/interior-layout-generator/media-display-ceiling.png", fullPage: true });
      await page.locator("#plan-view").click();
    }

    await page.locator("#edit-source").click();
    await page.locator("#aml").fill("<broken>");
    await page.locator("#apply-source").click();
    await page.locator("#source-error").waitFor();
    assert.match(await page.locator("#source-error").textContent(), /well-formed/);
    await page.locator("#import-file").setInputFiles({
      name: "two-levels.aml", mimeType: "application/xml",
      buffer: Buffer.from(`<architecture version="1"><profile id="shape" points="0 0; 8 0; 8 7; 0 7"/>
        <slab id="entry" profile="shape" indoors="true" theme="sculpted-white"/><group position="0 0 3.4">
        <floor id="upper" indoors="true" theme="graphic-pop" points="0 0; 8 0; 8 7; 0 7"/></group></architecture>`),
    });
    await page.locator("#source-dialog").waitFor({ state: "hidden" });
    await page.locator("#level").selectOption("3.4");
    const imported = JSON.parse(await download(page, "#download-json"));
    assert.equal(imported.elevation, 3.4);
    assert.deepEqual(imported.rooms[0].floors, ["upper"]);
    assert.equal(imported.rooms[0].theme, "graphic-pop");

    await page.locator("#edit-source").click();
    await page.locator("#aml").fill(`<architecture version="1"><interior storey="ground" theme="graphic-pop">
      <room id="left" footprint="0 0; 4 0; 4 6; 0 6"/>
      <room id="center" footprint="4 0; 8 0; 8 6; 4 6"/>
      <room id="right" footprint="8 0; 12 0; 12 6; 8 6"/>
      <join from="left" to="center"/>
      <door id="entry" from="exterior" to="left" slot="storefront-entry"/>
    </interior></architecture>`);
    await page.locator("#apply-source").click();
    await page.locator("#source-dialog").waitFor({ state: "hidden" });
    assert.deepEqual(JSON.parse(await download(page, "#download-json")).rooms.map(room => room.floors),
      [["center", "left"], ["right"]]);
    assert.match(await page.locator("#source-warnings").textContent(), /entry needs a plan position/);
    await page.locator("#source-seams").check();
    assert.equal(await page.getByRole("button", { name: "Remove wall between center and right", exact: true }).count(), 0);

    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth < innerWidth + 2));
    if (process.env.INTERIOR_LAYOUT_CAPTURE) {
      await page.locator("#preset").selectOption("suite");
      await page.locator("#source-seams").uncheck();
      await page.screenshot({ path: "generated/interior-layout-generator/mobile.png", fullPage: true });
    }
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); }
    finally { await server.close(); }
  }
});
