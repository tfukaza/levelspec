/** Exercise a multi-parcel authoring session with only the production static editor available. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { preview } from "vite";
import { launchBrowser } from "../../tools/browser.mjs";

const root = process.cwd();
const server = await preview({configFile:false,root,build:{outDir:resolve(process.env.STUDIO_UI_ROOT ?? "generated/rust-editor")},
  preview:{host:"127.0.0.1",port:0}});
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage({viewport:{width:1340,height:850}, deviceScaleFactor:0.65});
  const errors = [];
  page.on("pageerror",e => errors.push(e.message));
  await page.route("**/*", route => {
    const req = route.request();
    if (req.method() !== "GET" || new URL(req.url()).pathname.startsWith("/api/")) {
      errors.push(req.method() + " " + req.url());
      return route.abort();
    }
    return route.continue();
  });
  await page.goto("http://127.0.0.1:" + server.httpServer.address().port + "/?builder=1");
  assert.equal(await page.getByLabel("Preview materials").inputValue(), "draft");
  const aml = page.locator("#aml");
  const status = page.locator("#status");
  async function ready() {
    await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector("#status").dataset.state), null, {timeout:180000});
    assert.equal(await status.getAttribute("data-state"),"ready",await page.locator("#diagnostics").innerText());
  }
  await ready();
  const starterPlan = page.locator(".site-plan");
  await starterPlan.locator("summary").first().click();
  await starterPlan.locator('svg g[data-feature="yard"] path').first().waitFor();
  await starterPlan.locator("summary").first().click();
  const markup = '<architecture version="1" id="street-plan" theme="modern-industrial">\n' +
    '  <floor id="west" src="@standard/plaza.prefab.json" points="0 0; 20 0; 20 18; 0 18" program="industrial" density="sparse"/>\n' +
    '  <floor id="east" src="@standard/plaza.prefab.json" points="0 0; 20 0; 20 18; 0 18" position="20 0 0" program="industrial" density="sparse"/>\n' +
    '  <box id="store" width="3" depth="4" height="2" position="2 13 0"/>\n' +
    '  <marker id="start" kind="spawn" position="4 8 0"/>\n</architecture>';
  await page.locator("#open-aml").setInputFiles({name:"street.aml",mimeType:"application/xml",buffer:Buffer.from(markup)});
  await page.waitForFunction(text => document.querySelector("#aml").value === text || document.querySelector("#status").dataset.state === "error", markup,{timeout:180000});
  await ready();
  // Draw the third parcel through the same coordinate controls as a keyboard author.
  await page.locator('[data-tool="plaza"]').click();
  const coordinates = page.locator(".level-plan-coordinates");
  await coordinates.locator("summary").click();
  for (const [x,y] of [[40,0],[60,0],[60,18],[40,18]]) {
    await page.locator('[data-value="vertex-x"]').fill(String(x));
    await page.locator('[data-value="vertex-y"]').fill(String(y));
    await page.locator('[data-action="add-vertex"]').click();
  }
  const beforeStudy = await aml.inputValue();
  const [study] = await Promise.all([
    page.context().waitForEvent("page"), page.getByRole("button", {name:/Study outline in Plaza Lab/}).click(),
  ]);
  await study.getByRole("heading", {name:"study",exact:true}).waitFor();
  assert.equal(await study.locator("#dimensions").textContent(), "20 × 18 m");
  assert.equal(await study.locator("#site-area").textContent(), "360 m²");
  assert.ok(await study.locator("#download-aml").isEnabled());
  await study.close();
  assert.equal(await aml.inputValue(),beforeStudy);
  await page.locator('[data-action="finish-outline"]').click();
  await ready();
  const beforeFit = await aml.inputValue();
  assert.match(beforeFit,/id="lb-parcel-1"/);
  const site = page.locator(".site-plan");
  await site.locator("summary").first().click();
  const picker = site.getByLabel("Site feature");
  await picker.selectOption("lb-parcel-1");
  const form = site.locator(".site-plaza");
  await form.locator('[name="seed"]').fill("17");
  await form.locator('[name="density"]').selectOption("sparse");
  await form.getByRole("button",{name:"Fit plaza"}).click();
  await page.waitForFunction(() => document.querySelector("#aml").value.includes("<?levelspec-plaza "));
  await ready();
  let fitted = await aml.inputValue();
  assert.ok(fitted.includes('<group id="lb-parcel-1"') && fitted.includes('id="store"'));
  await picker.selectOption("lb-parcel-1");
  assert.equal(await form.locator('[name="seed"]').inputValue(),"17");
  const authored = fitted.replace(/(<material id="lb-parcel-1\/[^"]+"[^>]*roughness=")0.86"/, '$10.34"')
    .replace("</group>\n<?end-levelspec-plaza",'<box id="custom-seat" width="1" depth="1" height="0.4" position="48 14 0"/>\n</group>\n<?end-levelspec-plaza');
  assert.ok(authored.includes('roughness="0.34"') && authored.includes('id="custom-seat"'));
  await page.locator("#open-aml").setInputFiles({name:"authored.aml",mimeType:"application/xml",buffer:Buffer.from(authored)});
  await page.waitForFunction(text => document.querySelector("#aml").value === text, authored,{timeout:180000});
  await picker.selectOption("lb-parcel-1");
  await form.locator('[name="boundary"]').fill("40 0; 62 0; 62 18; 40 18");
  await form.getByRole("button",{name:"Fit plaza"}).click();
  await page.waitForFunction(text => document.querySelector("#aml").value !== text,authored,{timeout:60000});
  await ready();
  fitted = await aml.inputValue();
  assert.ok(fitted.includes('roughness="0.34"') && fitted.includes('id="custom-seat"'),"Fitting the larger parcel retains hand-authored material and placement changes");
  await form.locator('[name="boundary"]').fill("0 0; 4 4; 0 4; 4 0");
  await form.getByRole("button",{name:"Fit plaza"}).click();
  await page.waitForFunction(() => /boundary/i.test(document.querySelector(".site-plaza output").value));
  assert.equal(await aml.inputValue(), fitted, "A failed fit keeps the usable site");
  const street = site.locator(".site-street");
  await street.locator("summary").click();
  await street.locator("textarea").fill("0 8; 20 8; 40 8; 62 8");
  await street.getByRole("button",{name:"Apply street"}).click();
  await page.waitForFunction(() => !document.querySelector(".site-street output").value.startsWith("Fitting"),null,{timeout:120000});
  assert.equal(await street.locator("output").textContent(),"Connected 3 floor parcels.");
  await ready();
  await street.locator("textarea").fill("0 9; 20 9; 40 9; 62 9");
  await street.getByRole("button",{name:"Apply street"}).click();
  await page.waitForFunction(() => document.querySelector("#aml").value.includes('gates="0 9; 20 9"'),null,{timeout:120000});
  await ready();
  const joined = await aml.inputValue();
  assert.ok(joined.includes('id="store"') && joined.includes('<?levelspec-plaza '));
  assert.ok(joined.includes('id="custom-seat"') && joined.includes('roughness="0.34"'));
  const gates = await aml.evaluate(el => [...new DOMParser().parseFromString(el.value,"application/xml").querySelectorAll("architecture > floor")].map(floor => floor.getAttribute("gates")));
  assert.deepEqual(gates,["0 9; 20 9","0 9; 20 9"]);
  const recipe = JSON.parse(decodeURIComponent(joined.match(/<\?levelspec-plaza (\S+?)\?>/)[1])).request;
  assert.deepEqual(recipe.entrances,[[40,9],[62,9]]);
  await site.locator("summary").first().click();
  await page.getByRole("button",{name:"Generate level"}).click();
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Validation completed"), null,{timeout:180000});
  assert.equal(await status.getAttribute("data-preview-stage"), "draft");
  await page.getByLabel("Walk start").selectOption("start");
  await page.getByRole("button",{name:"Walk",exact:true}).click();
  await page.waitForFunction(() => !!document.querySelector("#viewport canvas")?.dataset.walkFeet,null,{timeout:60000});
  await page.keyboard.press("Escape");
  await page.locator("#open-aml").setInputFiles({name:"reopened.aml",mimeType:"application/xml",buffer:Buffer.from(joined)});
  await ready();
  await site.locator("summary").first().click();
  await picker.selectOption("lb-parcel-1");
  assert.equal(await form.locator('[name="seed"]').inputValue(),"17");
  // The office fixture's south doorway is at local X -1.25. Approach it from an authored plaza.
  const fixture = "crates/engine/src/construction/fixtures/";
  const build = JSON.stringify({generator:"construction.framed-window", seed:1, context:{amlInterior:true},
    parameters:{width:14.4, depth:10.4, floors:3, shell:"ground-access", planter:"reception", roofUnit:"paired-vents"}});
  const interior = (await readFile(fixture + "framed-ground.aml","utf8")).replace('position="30 40 3" rotation="0 0 90"', 'position="0 0 0" build=\'' + build + '\'')
    .replace("</architecture>",'<floor id="forecourt" points="-9 -16; 9 -16; 9 -4.16; -9 -4.16" program="industrial" use="pedestrian" density="none"/>\n' +
      '<marker id="entrance" kind="spawn" position="-1.25 -6.5 0"/>\n</architecture>');
  await page.goto("http://127.0.0.1:" + server.httpServer.address().port + "/?builder=1&camera=-1.25,-12,1.6&target=-1.25,0,1.6");
  await page.getByLabel("Preview materials").selectOption("draft");
  await page.locator("#open-aml").setInputFiles([
    {name:"office.aml",mimeType:"application/xml",buffer:Buffer.from(interior)},
    {name:"framed-ground.prefab.json",mimeType:"application/json",buffer:await readFile(fixture + "framed-ground.prefab.json")},
  ]);
  await page.waitForFunction(() => document.querySelector("#aml").value.includes('id="forecourt"') ||
    document.querySelector("#status").dataset.state === "error",null,{timeout:180000});
  await ready();
  await site.locator("summary").first().click();
  await picker.selectOption("office");
  await site.getByRole("button",{name:"Building settings"}).click();
  const building = page.locator(".level-building-editor");
  await building.locator('[name="floors"]').fill("4");
  await building.getByRole("button",{name:"Apply changes"}).click();
  await ready();
  const baked = await aml.evaluate(el => {
    const office = new DOMParser().parseFromString(el.value, "application/xml").getElementById("office");
    return [office.getAttribute("src"), Boolean(office.getAttribute("prefab")), JSON.parse(office.getAttribute("build")).parameters.floors];
  });
  assert.deepEqual(baked, [null,true,4],"Edit a companion-backed kit as a single ordinary inline prefab");
  await building.locator("summary").click();
  await page.getByLabel("Walk start").selectOption("entrance");
  await page.getByRole("button",{name:"Walk",exact:true}).click();
  await page.waitForFunction(() => document.querySelector("#viewport canvas")?.dataset.walkFeet);
  await page.keyboard.down("KeyW");
  try {
    await page.waitForFunction(() => {
      const feet = JSON.parse(document.querySelector("#viewport canvas").dataset.walkFeet ?? "null");
      return feet && Math.abs(feet[0] + 1.25) < .35 && feet[1] > -3.6 && feet[1] < -.22;
    },null,{timeout:60000});
  } finally { await page.keyboard.up("KeyW"); }
  await page.keyboard.press("Escape");
  const sourceRoute = (await readFile("tests/fixtures/aml/rust-navigation-tiles.aml","utf8")).replace('to="end"','to="end" min-distance="500"');
  await page.locator("#open-aml").setInputFiles({name:"route.aml",mimeType:"application/xml",buffer:Buffer.from(sourceRoute)});
  await page.waitForFunction(() => document.querySelector("#aml").value.includes('id="cross-long"'),null,{timeout:180000});
  await ready();
  await page.getByRole("button",{name:"Generate level"}).click();
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Validation found errors"),null,{timeout:60000});
  assert.equal(await page.locator("#walk").isDisabled(),true);
  assert.equal(await page.locator("#download-project").isDisabled(),true);
  assert.equal(await page.locator("#download-pack").isDisabled(),true);
  await page.locator("#diagnostics button").filter({hasText:"ROUTE_DISTANCE"}).click();
  assert.ok(await aml.isVisible());
  await aml.fill(sourceRoute.replace('min-distance="500"','min-distance="1"'));
  await ready();
  await page.getByRole("button",{name:"Generate level"}).click();
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Validation completed"),null,{timeout:60000});
  assert.equal(await page.locator("#walk").isEnabled(),true);
  assert.equal(await page.locator("#download-pack").isEnabled(),true);
  assert.deepEqual(errors,[]);
  console.log("Static site generation passed: drawn parcel, fitted physical AML, shared street, walk and reopen.");
} finally {
  await browser?.close();
  await server.close();
}
