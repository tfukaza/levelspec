import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { launchBrowser } from "../../tools/browser.mjs";
import {buildTealTower} from "../../plugins/buildings/teal-tower.ts";
import { buildFramedWindow, framedWindowGenerator } from "../../plugins/buildings/framed-window.ts";

const root = resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm" };
const server = createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = resolve(root, name === "/" ? "index.html" : `.${name}`);
    if (!file.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    const bytes = await readFile(file);
    response.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" }).end(bytes);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/?builder=1`);
  const aml = page.locator("#aml");
  const panel = page.locator(".level-building-panel");
  const scope = panel.getByRole("combobox", { name: "Building", exact: true });
  const element = panel.getByRole("combobox", { name: "Element", exact: true });
  const add = panel.getByRole("combobox", { name: "Add element", exact: true });
  const field = name => panel.locator(`form [name="${name}"]`);
  const button = name => panel.getByRole("button", { name, exact: true });
  const choose = async label => {
    assert.ok((await element.locator("option").allTextContents()).includes(label), `Missing building element ${label}`);
    await element.selectOption({ label });
  };
  const ready = async () => {
    await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status").dataset.state), null,
      {timeout:Number(process.env.STUDIO_READY_TIMEOUT_MS ?? 90_000)});
    assert.equal(await page.locator("#status").getAttribute("data-state"), "ready", await page.locator("#diagnostics").textContent());
  };
  const open = async source => {
    await page.locator("#open-aml").setInputFiles({ name: "buildings.aml", mimeType: "application/xml", buffer: Buffer.from(source) });
    await ready();
    assert.equal(await aml.inputValue(), source.replaceAll("\r\n", "\n"));
  };
  const apply = async (action, expected) => {
    await button(action).click();
    assert.match(await aml.inputValue(), expected);
    await ready();
  };

  await ready();
  await page.getByRole("combobox", { name: "Preview materials" }).selectOption("draft");
  const params = {width:14.4,depth:10.4,floors:3};
  const attr = data => JSON.stringify(data).replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;");
  const shell = buildFramedWindow({parameters:params,context:{},seed:0,signal:new AbortController().signal});
  const starter = '<architecture version="1" id="building-edit">\n'
    + '  <!-- Preserve comments and source entities. 東京 -->\n'
    + `  <object id="office" position="20 5 0" rotation="0 0 90" build="${attr({generator:framedWindowGenerator,parameters:params})}" prefab="${attr(shell)}"/>\n`
    + '</architecture>';
  await open(starter);
  await page.getByText("Edit buildings", { exact: true }).click();
  await add.selectOption("interior");
  await field("theme").selectOption("graphic-pop");
  await apply("Add fitted ground floor", /<interior storey="ground" theme="graphic-pop">/);
  assert.match(await aml.inputValue(), /framed-floorplan/);
  assert.match(await aml.inputValue(), /<!-- Preserve comments and source entities\. 東京 -->/);
  await choose("Room · lobby");
  await field("ceiling-height").fill("2.85");
  await apply("Apply changes", /role="lobby"[^\n]+ceiling-height="2\.85"/);
  await add.selectOption("interior-room");
  await field("id").fill("meeting-room");
  await field("role").selectOption("commons");
  await field("footprint").fill("-6.74 -0.22; 3.52 -0.22; 3.52 3.34; -6.74 3.34");
  await apply("Add room", /<room id="meeting-room" role="commons"/);
  await add.selectOption("interior-door");
  await field("id").fill("meeting-entry");
  await field("from").selectOption("lobby");
  await field("to").selectOption("meeting-room");
  await field("at").fill("-1.25 -0.22");
  await field("width").fill("1.10");
  await field("height").fill("2.15");
  await field("open").selectOption("true");
  await apply("Add door", /<door id="meeting-entry" from="lobby" to="meeting-room" at="-1\.25 -0\.22"/);
  await choose("Door · entry");
  assert.equal(await field("slot").inputValue(), "storefront-entry");
  assert.ok(await field("width").isHidden());
  await field("open").selectOption("false");
  await apply("Apply changes", /slot="storefront-entry" open="false"/);
  await add.selectOption("building-membership");
  assert.equal(await field("members").inputValue(), "office");
  await field("id").fill("office-composition");
  await field("label").fill('Office & "meeting room"');
  await apply("Add building membership", /<building-membership id="office-composition" label="Office &amp; &quot;meeting room&quot;" members="office"/);
  assert.equal(await scope.locator("option:checked").textContent(), 'Building membership · Office & "meeting room"');

  const hybrid = await readFile(new URL("../../crates/engine/src/studiospec/fixtures/teal/hybrid.aml", import.meta.url), "utf8");
  await open(hybrid);
  await scope.selectOption({ label: "Building membership · teal" });
  await choose("Building membership · teal");
  await field("members").fill("upper podium street");
  await apply("Apply changes", /<building-membership id="teal" members="upper podium street"/);
  await choose("Teal Tower · upper");
  await field("floors").fill("18");
  await apply("Apply changes", /floors&quot;:18,?&quot;shell&quot;:&quot;upper-storeys&quot;/);
  await choose("Wall · inside-wall");
  await field("material").fill("room-white");
  await apply("Apply changes", /<wall id="inside-wall"[^\n]*material="room-white"/);
  await add.selectOption("face-material");
  assert.equal(await field("host").inputValue(), "inside-wall");
  await field("id").fill("inside-wall-room-face");
  await field("face").selectOption("back");
  await field("material").fill("room-red");
  await apply("Add face finish", /<face-material id="inside-wall-room-face" host="inside-wall" face="back" material="room-red"/);
  await choose("Visual item · east-detached-skin");
  assert.equal(await field("facade-path").inputValue(), "east-glass-guide");
  assert.ok(await field("offset").isHidden());
  await choose("Visual item · wing-glass");
  await field("offset").fill("0.02");
  await apply("Apply changes", /host="wing-wall"[^\n]+offset="0\.02"/);
  await choose("Cubic · east-glass-guide · 1");
  assert.match(await field("controls").inputValue(), /-20\.18/);
  const saved = await aml.inputValue();
  const editedTower = await page.evaluate(source => {
    const object = new DOMParser().parseFromString(source, "application/xml").querySelector('object[id="upper"]');
    return {build:JSON.parse(object.getAttribute("build")),prefab:JSON.parse(object.getAttribute("prefab"))};
  }, saved);
  assert.equal(editedTower.build.parameters.floors,18);
  assert.equal(editedTower.build.parameters.roofUnit,"paired-vents");
  assert.deepEqual(editedTower.prefab,buildTealTower({...editedTower.build,context:{},signal:new AbortController().signal}));
  const expected = hybrid.replaceAll("\r\n", "\n")
    .replace('members="upper podium"', 'members="upper podium street"')
    .replace(/(<object id="upper"[^>]*?) build="[^"]*" prefab="[^"]*"/, (_,prefix)=>prefix+' build="'+attr(editedTower.build)+'" prefab="'+attr(editedTower.prefab)+'"')
    .replace('material="room-red" alignment="right"', 'material="room-white" alignment="right"')
    .replace("  </group>", '    <face-material id="inside-wall-room-face" host="inside-wall" face="back" material="room-red"/>\n  </group>')
    .replace(/(host="wing-wall"[^\n]*?)\/>/, '$1 offset="0.02"/>');
  assert.equal(saved, expected);
  const [download] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", { name: "Download AML", exact: true }).click(),
  ]);
  const downloaded = await readFile(await download.path(), "utf8");
  assert.equal(downloaded, saved);
  await open(downloaded);
  await choose("Teal Tower · upper");
  assert.equal(await field("floors").inputValue(), "18");

  const authored = `<architecture version="1" id="authored-building">
  <building-membership id="house" members="shell"/>
  <profile id="floor-plan" points="0 0; 4 0; 4 4; 0 4"/>
  <definition id="storey">
    <slab id="deck" profile="floor-plan" thickness="0.20"/>
  </definition>
  <group id="shell" position="5 0 0" rotation="0 0 90">
    <instance id="street-floor" ref="storey"/>
    <instance id="upper-floor" ref="storey" position="0 0 3"/>
  </group>
</architecture>`;
  await open(authored);
  await choose("Slab · deck");
  await field("thickness").fill("0.25");
  await apply("Apply changes", /<slab id="deck" profile="floor-plan" thickness="0\.25"/);
  assert.equal(await aml.inputValue(), authored.replace('thickness="0.20"', 'thickness="0.25"'));
} finally {
  await browser?.close();
  server.close();
}
