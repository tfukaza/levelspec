import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createProject, importAssetPack, openProject } from "@superspec/studio/project";
import { launchBrowser } from "../../compiler/tools/browser.mjs";

const root = fileURLToPath(new URL("../../compiler/",import.meta.url));
let server, browser, staticViewer;
try {
  let url = process.env.LEVELSPEC_EDITOR_URL;
  if (!url && process.env.LEVELSPEC_EDITOR_MODE === "wasm") {
    const {preview} = await import("vite");
    staticViewer = await preview({configFile:false,root,build:{outDir:"generated/rust-editor"},preview:{host:"127.0.0.1",port:0}});
    url = "http://127.0.0.1:" + staticViewer.httpServer.address().port + "/";
  }
  if (!url) {
    server = spawn(process.env.STUDIO_CLI ?? "superspec-studio",["serve","--ui","generated/native-viewer","--port","0"],
      {cwd:root,stdio:["ignore","ignore","pipe"],windowsHide:true});
    url = await new Promise((ok,fail) => {
      const lines = createInterface({input:server.stderr});
      const timer = setTimeout(() => fail(Error("LevelSpec Studio startup timed out")),30000);
      lines.on("line",line => {
        const address = line.match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0];
        if (address) { clearTimeout(timer); lines.close(); ok(address+"?backend=native"); }
      });
      server.once("error",fail);
      server.once("exit",code => {clearTimeout(timer);fail(Error("Studio exited " + code));});
    });
  }
  browser = await launchBrowser();
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror",error => errors.push(error.message));
  await page.goto(url);
  await page.locator("#open-aml").setInputFiles({name:"courts.aml",mimeType:"application/xml",
    buffer:Buffer.from('<architecture version="1" id="courts"><box id="platform" width="6" depth="6" height="0.3"/><object id="gate" src="@standard/gates/garden.prefab.json"/></architecture>')});
  await page.waitForFunction(() => document.querySelector("#status")?.dataset.state === "ready"
    && document.querySelector("#aml")?.value.includes('id="courts"'),{},{timeout:120000});
  const [download] = await Promise.all([
    page.waitForEvent("download",{timeout:120000}),
    page.getByRole("button",{name:"Export asset pack"}).click(),
  ]);
  assert.equal(download.suggestedFilename(),"courts.sspack");
  const {project,entries} = await importAssetPack(createProject("game"),await readFile(await download.path()));
  assert.deepEqual(entries,["courts/level"]);
  for (const kind of ["material","prefab","mesh","resource"]) assert.ok(project.assets.some(a=>a.kind===kind),kind);
  const [game] = await Promise.all([
    page.waitForEvent("download",{timeout:120000}),
    page.getByRole("button",{name:"Export SuperSpec project"}).click(),
  ]);
  assert.equal(game.suggestedFilename(),"courts.ssproject");
  const opened = await openProject(await readFile(await game.path()));
  assert.deepEqual(opened.scenes[opened.startupScene].objects,[{id:"level",prefab:entries[0]}]);
  assert.deepEqual(opened.assets.map(a => a.id).sort(),project.assets.map(a => a.id).sort());
  const provider = opened.assets.find(asset => asset.id === opened.modules["garden.hinge"]);
  assert.ok(provider,"exported dataset includes the interactive gate implementation");
  assert.equal(project.modules["garden.hinge"],provider.id);
  assert.match(new TextDecoder().decode(provider.files[provider.entry]),/export default hinge/);
  assert.deepEqual(errors,[]);
  console.log("Browser export imported",project.assets.length,"editable assets.");
} finally {
  await browser?.close();
  server?.kill();
  await staticViewer?.close();
}
