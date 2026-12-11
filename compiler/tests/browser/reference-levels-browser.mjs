/** Exercise real reference projects on a plain static server, including editable source and game handoff. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { createProject, importAssetPack, openProject, saveProject } from "@superspec/studio/project";
import { readArchive } from "@superspec/studio/archive";
import { launchBrowser } from "../../tools/browser.mjs";

const host = await preview({configFile:false, root:resolve("."), build:{outDir:resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor")},
  preview:{host:"127.0.0.1", port:0}});
const timeout = 600_000;
const url = "http://127.0.0.1:" + host.httpServer.address().port + "/?builder=1";
let browser;
try {
  browser = await launchBrowser();
  for (const id of (process.argv.slice(2).length ? process.argv.slice(2) : ["photographic","stoa"])) {
    const page = await browser.newPage({viewport:{width:1440,height:980}});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const forbidden = [];
    await page.route(/\/(api|lighting-builds)\//, route => { forbidden.push(route.request().url()); return route.abort(); });
    try {
      await page.goto(url);
      const ready = page.locator("#status[data-state=ready]");
      await ready.waitFor({timeout});
      await page.getByRole("combobox", {name:"Preview materials"}).selectOption("draft");
      await page.locator('#status[data-state=ready][data-preview-stage=draft]').waitFor({timeout});
      await page.locator(".level-plan-files > summary").click();
      await page.locator("#industrial-courtyard").selectOption(id);
      const start = performance.now();
      await page.locator("#open-industrial-courtyard").click();
      await page.waitForFunction(() => ["error","ready"].includes(document.querySelector("#status").dataset.state),null,{timeout});
      assert.equal(await page.locator("#status").getAttribute("data-state"),"ready",await page.locator("#diagnostics").innerText());
      const source = await page.locator("#aml").inputValue();
      assert.ok(source.includes(id === "stoa" ? "klali-stoa-modern-industrial" : "Industrial Courtyard"));
      const memory = await page.evaluate(() => performance.memory?.usedJSHeapSize);
      console.log(id, await ready.innerText(), "elapsed ms",Math.round(performance.now()-start),"JS heap bytes after display",memory);
      if (id === "stoa") {
        const expected = await readFile("../projects/klali-stoa-modern-industrial/scene.aml","utf8");
        assert.equal(source, expected.replace(/\r\n?/g,"\n"),"browser rebuilt the entire authored survey");
        const saved = await takeDownload("#save-level-source");
        const entries = await readArchive(await readFile(await saved.path()), () => {});
        const json = path => JSON.parse(new TextDecoder().decode(entries.get(path)));
        const {assets} = json("project.studio.json");
        assert.equal(json(assets[".superspec-project-settings.json"]).views.length, 35);
        assert.ok(entries.has(assets[".superspec-graphics-delivery.json"]));
        await page.getByRole("button", {name:"Generate level"}).click();
        await page.waitForFunction(() => /^Validation (completed|found errors)/.test(document.querySelector("#status").textContent),null,{timeout});
        assert.match(await ready.innerText(), /Validation completed/, await page.locator("#diagnostics").innerText());
        assert.match(await page.locator("#details").innerText(), /court-office-north-entry-into-office/);
        await page.getByLabel("Walk start").selectOption("court-office-north-approach");
        await page.getByRole("button", {name:"Walk",exact:true}).click();
        await page.waitForFunction(() => !!document.querySelector("#viewport canvas")?.dataset.walkFeet, null, {timeout});
        await page.keyboard.press("Escape");
        console.log("Stoa validated its authored routes and entered Walk at the north approach.");
      } else {
        const saved = await takeDownload("#save-level-source");
        await page.locator("#open-aml").setInputFiles({name:saved.suggestedFilename(),mimeType:"application/zip",buffer:await readFile(await saved.path())});
        await ready.waitFor({timeout});
        assert.equal(await page.locator("#aml").inputValue(),source);
        for (const [button,format] of [["#download-project","ssproject"],["#download-pack","sspack"]]) {
          const download = await takeDownload(button);
          assert.ok(download.suggestedFilename().endsWith("."+format));
          const bytes = await readFile(await download.path());
          const game = format === "ssproject" ? await openProject(bytes) : (await importAssetPack(createProject("game"),bytes)).project;
          const prefab = game.assets.find(a => a.kind === "prefab" && !a.id.endsWith("/level"));
          const material = game.assets.find(a => a.kind === "material");
          assert.ok(prefab && material);
          const paint = JSON.parse(new TextDecoder().decode(material.files[material.entry]));
          paint.pbrMetallicRoughness.baseColorFactor = [0.2,0.4,0.6,1];
          material.files[material.entry] = new TextEncoder().encode(JSON.stringify(paint));
          game.scenes[game.startupScene].objects.push({id:"added-object",prefab:prefab.id,transform:{position:[3,4,0]}});
          const reopened = await openProject(await saveProject(game));
          const placement = reopened.scenes[reopened.startupScene].objects.find(object => object.id === "added-object");
          assert.equal(placement.prefab, prefab.id);
          assert.deepEqual(placement.transform.position,[3,4,0]);
          const finish = reopened.assets.find(a => a.id === material.id);
          assert.deepEqual(JSON.parse(new TextDecoder().decode(finish.files[finish.entry])).pbrMetallicRoughness.baseColorFactor,[0.2,0.4,0.6,1]);
          console.log(format,bytes.length,"bytes,",game.assets.length,"editable assets");
        }
      }
      assert.deepEqual(errors,[]);
      assert.deepEqual(forbidden,[]);
      async function takeDownload(button) {
        const [file] = await Promise.all([page.waitForEvent("download",{timeout}),page.locator(button).click()]);
        assert.equal(await file.failure(),null);
        return file;
      }
    } finally { await page.close(); }
  }
} finally {
  await browser?.close();
  await host.close();
}
