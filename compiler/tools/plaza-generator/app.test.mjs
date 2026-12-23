import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { launchBrowser, testContext } from "../browser.mjs";

const root = fileURLToPath(new URL("../../editor/", import.meta.url));

async function download(page, id) {
  const [file] = await Promise.all([page.waitForEvent("download"), page.locator(id).click()]);
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}

async function clickSitePoint(page, x, y) {
  const client = await page.locator("#blueprint").evaluate((svg, [x, y]) => {
    const point = new DOMPoint(x, -y).matrixTransform(svg.getScreenCTM());
    return [point.x, point.y];
  }, [x, y]);
  await page.mouse.click(...client);
}

test("plaza editor imports, places entrances, recovers and downloads its current drawing", async () => {
  const server = await createServer({ root, configFile: false, logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: true, watch: null, hmr: false } });
  let browser;
  try {
    await server.listen();
    browser = await launchBrowser();
    const context = await testContext(browser, { acceptDownloads: true, viewport: { width: 1350, height: 950 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/plaza.html?site=truck-terminal`);
    await page.locator('[data-role="offloading-apron"]').waitFor({state: "attached"});
    const terminal = JSON.parse((await download(page,"#download-json")).text);
    const apron = terminal.regions.find(r => r.id === terminal.route.court);
    assert.equal(apron.openings.length,2);
    const stripeSamples = await page.locator("#blueprint").evaluate(async (el, range) => {
      // Sample the outgoing lane edge before, inside and after the room.
      // The terminal gates sit on y=22 m and its through lane is 6.4 m wide.
      const svg = el.cloneNode(true);
      svg.setAttribute("viewBox", "0 -25.3 88 .4");
      svg.setAttribute("width", "4400");
      svg.setAttribute("height", "20");
      svg.querySelectorAll("[data-prop],[data-decal]").forEach(p => p.remove());
      const img = new Image();
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 4400; canvas.height = 20;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return [range[0] - .6, (range[0] + range[1]) / 2, range[1] + .6].map(x => {
        const [r,g,b] = ctx.getImageData(Math.round(x*50), 8, 1, 1).data;
        return r > g + 35 && g > b + 55;
      });
    }, apron.centerlineRange);
    assert.deepEqual(stripeSamples, [true,false,true], "lane paint opens into the apron and resumes at its exit");
    await page.locator("#road-layout").selectOption("parking");
    await page.locator('[data-role="truck-parking"]').waitFor({state:"attached"});
    const parked = JSON.parse((await download(page,"#download-json")).text);
    assert.equal(parked.parameters.courtMode,"parking");
    assert.deepEqual(parked.entrances,terminal.entrances);
    await page.locator("#demo").selectOption("stoa-north-forecourt");
    await page.locator('[data-role="cargo-staging"]').first().waitFor({ state: "attached" });
    assert.equal(await page.locator("#yard-program").inputValue(), "port");
    const initialSvg = (await download(page, "#download-svg")).text;
    assert.equal(initialSvg.match(/id="yard-paint-corner"/g)?.length, 1);
    assert.ok(initialSvg.match(/href="#yard-paint-corner"/g).length >= 12);
    await page.locator("#surface-material").selectOption("asphalt");
    await page.locator("#road-shape").selectOption("sweep");
    await page.locator("#plot-shape").selectOption("chamfered");
    const quay = JSON.parse((await download(page, "#download-json")).text);
    assert.equal(quay.route.fittedStyle,"sweep");
    assert.equal(quay.regions[0].pattern.surfaceMaterial,"asphalt");
    const extension = quay.regions.find(r => r.role === "paved-plot" && r.plotShape === "chamfered");
    assert.ok(extension.serves.length > 0);
    assert.ok(extension.serves.every(id=>quay.regions.some(r=>r.id===id && r.role==="cargo-staging")));
    assert.equal(await page.locator("#blueprint #finish-asphalt").count(),1);
    await page.locator("#demo").selectOption("quay-apron");
    assert.equal(await page.locator("#surface-material").inputValue(),"quay-stripe");
    const striped = JSON.parse((await download(page,"#download-json")).text);
    const stripedAml = (await download(page,"#download-aml")).text;
    assert.match(stripedAml, /paving="quay-stripe"/);
    assert.ok(stripedAml.includes('paving-origin="' + striped.regions[0].pattern.origin.map(v => Number(v.toFixed(6))).join(" ") + '"'));
    assert.equal(striped.regions[0].pattern.surfaceMaterial,"quay-stripe");
    const stripedDrawing = (await download(page,"#download-svg")).text;
    assert.match(stripedDrawing,/id="finish-quay-stripe"[^>]+width="12" height="4"/);
    assert.match(stripedDrawing,/data-role="paving" fill="url\(#cast-concrete\)"/);
    const field = striped.regions[0].pattern.fields.find(f => f.use === "pedestrian-forecourt");
    const points = field.polygon.map(([x,y]) => [x,-y].map(v => Number(v.toFixed(5))).join(",")).join(" ");
    assert.ok(stripedDrawing.includes(`points="${points}" data-role="pedestrian-forecourt" fill="url(#paving)"`));
    assert.equal(await page.locator('#blueprint [data-role="travel-lane"] [stroke="url(#finish-asphalt)"]').count(), 1,
      "the asphalt travel lane covers the quay pavers");
    await page.locator("#theme").selectOption("stoa-plaza");
    await page.locator("#garden-style").selectOption("promenade");
    await page.locator("#demo").selectOption("curved");
    const curved = JSON.parse((await download(page, "#download-json")).text);
    assert.ok(curved.regions.some(({ form }) => form === "curved-edge"));

    // Independently surveyed bounds, union areas, and gate centers relative to each site's SW corner.
    for (const [id, width, height, area, gates] of [
      ["stoa-north-forecourt", 62, 22, 998, [[6, 4], [31, 0]]],
      ["stoa-hall-crossing", 38, 18, 404, [[0, 9], [38, 9]]],
      ["stoa-upper-arcade", 41, 24, 504, [[7.375, 21], [39, 24]]],
    ]) {
      await page.locator("#demo").selectOption(id);
      assert.equal(await page.locator("#dimensions").textContent(), `${width} × ${height} m`);
      assert.equal(await page.locator("#site-area").textContent(), `${area} m²`);
      assert.equal(await page.locator("#drawing-scale").inputValue(), "metric");
      assert.ok(Math.abs(await page.locator("#blueprint").evaluate(el => el.getScreenCTM().a) - 12) < .002);
      for (const theme of ["industrial-yard", "stoa-plaza"]) {
        await page.locator("#theme").selectOption(theme);
        const plan = JSON.parse((await download(page, "#download-json")).text);
        assert.equal(plan.parameters.metricKit, "stoa");
        if (theme === "industrial-yard" && id === "stoa-north-forecourt") {
          assert.equal(await page.locator("#yard-program").inputValue(), "port");
          const box = plan.props.find(p => p.role === "freight-container").footprint;
          assert.ok(Math.abs(Math.hypot(box[1][0]-box[0][0], box[1][1]-box[0][1]) - 6.058) < 1e-6);
        }
        if (theme === "industrial-yard" && id === "stoa-hall-crossing") {
          assert.ok(plan.props.some(p => p.role === "lathe"));
        }
        assert.deepEqual(plan.regions[0].pattern.panel, theme === "stoa-plaza" ? [2, 1] : [2, 2]);
        if (plan.route.treatment.bandLayout === "longitudinal") {
          assert.ok(plan.route.treatment.decoratedWidth <= plan.route.width);
        }
        plan.entrances.forEach((gate, i) => assert.ok(Math.hypot(
          gate.position[0] - gates[i][0], gate.position[1] - gates[i][1]) < 1e-5));
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(Math.abs(await page.locator("#blueprint").evaluate(el => el.getScreenCTM().a) - 12) < .002);
    await page.locator("#drawing-scale").selectOption("fit");
    await page.locator("#demo").selectOption("stoa-hall-crossing");
    assert.equal(await page.locator("#drawing-scale").inputValue(), "fit");
    assert.ok(await page.locator("#blueprint").evaluate(el => el.getScreenCTM().a < 10));
    await page.setViewportSize({ width: 1350, height: 950 });

    for (const [id, title, width, height] of [
      ["stoa-west", "West court", 21, 18],
      ["stoa-east", "East court", 12, 40],
      ["stoa-terrace", "Terrace and bridge", 24, 24],
    ]) {
      await page.locator("#demo").selectOption(id);
      assert.match(await page.locator("#site-name").textContent(), new RegExp(title));
      assert.equal(await page.locator("#dimensions").textContent(), `${width} × ${height} m`);
      assert.equal(await page.locator("[data-entrance]").count(), 2);
      assert.ok(Number(await page.locator("#prop-count").textContent()) > 0);
      assert.ok(await page.locator('[data-role="bench"]').count() > 0);
      assert.ok(await page.locator("#download-svg").isEnabled());
      const siteWidth = await page.locator("#path-width").inputValue();
      await page.locator("#theme").selectOption("industrial-yard");
      assert.equal(await page.locator("#path-width").inputValue(), siteWidth);
      assert.ok(Number(await page.locator("#prop-count").textContent()) > 0);
      await page.locator("#theme").selectOption("stoa-plaza");
    }
    // Rasterize the exported terrace at 200 px/m. Each row crosses the two
    // straight garden fronts. Hide the canopy overlay to expose the curb section.
    const curbPixels = await page.locator("#blueprint").evaluate(async (drawing) => {
      const svg = drawing.cloneNode(true);
      svg.querySelectorAll("[data-prop]").forEach(p => p.remove());
      svg.setAttribute("viewBox", "16 -24 8 24");
      svg.setAttribute("width", "1600");
      svg.setAttribute("height", "4800");
      const image = new Image();
      image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(svg));
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = 1600;
      canvas.height = 4800;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      return [5, 17, 19].flatMap(y => [17, 22].map(x => {
        const { data } = ctx.getImageData((x-16)*200, (24-y)*200, 200, 1);
        let width = 0;
        for (let i=0; i<data.length; i+=4) {
          const stroke = data[i] === 84 && data[i+1] === 98 && data[i+2] === 72;
          const stone = data[i] === 243 && data[i+1] === 237 && data[i+2] === 216;
          if (stroke || stone) width++;
        }
        return width;
      }));
    });
    assert.ok(curbPixels.every(px => px >= 32 && px <= 36), `0.18 m terrace curb, raster samples ${curbPixels}`);
    assert.ok(Math.max(...curbPixels) - Math.min(...curbPixels) <= 2);
    await page.locator("#path-width").fill("12");
    await page.locator("#path-width").press("Tab");
    assert.match(await page.locator("#notice").textContent(), /Could not find a clear route/);
    assert.ok(await page.locator("#download-svg").isDisabled());
    await page.locator("#path-width").fill("2.6");
    await page.locator("#path-width").press("Tab");
    await page.locator("#theme").selectOption("industrial-yard");
    assert.equal(await page.locator("#path-width").inputValue(), "2.6");
    assert.ok(await page.locator("#download-svg").isEnabled());

    await page.locator("#demo").selectOption("elbow");
    assert.equal(await page.locator("#path-width").inputValue(), "6");
    const json = await download(page, "#download-json");
    const svg = await download(page, "#download-svg");
    const layout = JSON.parse(json.text);
    assert.equal(layout.theme, "industrial-yard");
    assert.match(json.name, /^l-shaped-site-industrial-yard-1\.json$/);
    assert.equal(svg.name.replace(/\.svg$/, ""), json.name.replace(/\.json$/, ""));
    assert.equal((await download(page, "#download-json")).text, json.text);
    assert.equal((await download(page, "#download-svg")).text, svg.text);
    const drawingComparison = await page.locator("#blueprint").evaluate((preview, exported) => {
      const document = new DOMParser().parseFromString(exported, "image/svg+xml");
      const plan = document.documentElement;
      return {
        error: Boolean(document.querySelector("parsererror")),
        match: preview.isEqualNode(plan),
        route: plan.querySelector('[data-role="travel-lane"] polyline').getAttribute("points"),
        labels: [...plan.querySelectorAll("[data-entrance]")].map((node) => node.getAttribute("data-entrance")),
        propCount: plan.querySelectorAll('[data-prop]').length,
      };
    }, svg.text);
    assert.equal(drawingComparison.error, false);
    assert.equal(drawingComparison.match, true);
    assert.deepEqual(drawingComparison.labels, layout.entrances.map(({ id }) => id));
    assert.equal(drawingComparison.propCount, layout.props.length);
    assert.deepEqual(drawingComparison.route.split(" ").map((pair) => pair.split(",").map(Number)),
      layout.route.centerline.map(([x, y]) => [Number(x.toFixed(5)), Number((-y).toFixed(5))]));
    const reopened = await context.newPage();
    await reopened.goto("data:image/svg+xml;base64," + Buffer.from(svg.text).toString("base64"));
    assert.equal(await reopened.locator("[data-entrance]").count(), 2);
    assert.ok((await reopened.locator('[data-role="travel-lane"]').boundingBox()).width > 0);
    await reopened.close();

    const file = page.locator("#outline-file");
    await file.setInputFiles({ name: "invalid.svg", mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><polygon points="0,0 40,40 0,40 40,0"/></svg>') });
    await page.getByText("The outline crosses itself or has no usable area.").waitFor();
    assert.equal(await page.locator("#site-name").textContent(), "L-shaped site");
    assert.equal((await download(page, "#download-json")).text, json.text);

    await page.locator("#demo").selectOption("stoa-upper-hall");
    assert.equal(await page.locator("#circulation").inputValue(), "open");
    assert.equal(await page.locator("#dimensions").textContent(), "14 × 18 m");
    assert.ok(!await page.locator("#path-width").isVisible());
    await file.setInputFiles({ name: "open-floor.svg", mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="24" height="18"/></svg>') });
    await page.getByRole("heading", { name: "open-floor.svg" }).waitFor();
    for (const theme of ["industrial-yard", "stoa-plaza"]) {
      await page.locator("#theme").selectOption(theme);
      const data = await download(page, "#download-json");
      const open = JSON.parse(data.text);
      assert.match(data.name, /-open-1\.json$/);
      assert.equal(open.route, null);
      assert.deepEqual(open.entrances, []);
      assert.equal(await page.locator("[data-entrance]").count(), 0);
      assert.equal(await page.locator("#route-length").textContent(), "Open floor");
      assert.doesNotMatch((await download(page, "#download-svg")).text, /data-role="(travel-lane|pedestrian-crossing)"|>Travel lane<|>Main walk</);
    }
    await page.locator("#density").selectOption("none");
    await page.locator("#floor-pattern").selectOption("staggered");
    const bare = JSON.parse((await download(page, "#download-json")).text);
    assert.deepEqual(bare.props, []);
    assert.deepEqual(bare.regions.map(r => r.role), ["paving"]);
    assert.equal(bare.regions[0].pattern.kind, "staggered-saw-cut");
    await page.locator("#circulation").selectOption("crossing");
    assert.equal(await page.locator("#density").inputValue(), "standard");
    await page.getByText("Choose entrance A on the site outline.").waitFor();

    await file.setInputFiles({ name: "curve & court.svg", mimeType: "image/svg+xml",
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 H40 Q60 0 60 20 V36 H0 Z"/></svg>') });
    await page.getByText("Choose entrance A on the site outline.").waitFor();
    assert.ok(await page.locator("#download-svg").isDisabled());
    await clickSitePoint(page, 0, 18);
    await page.getByText("Choose entrance B on the site outline.").waitFor();
    await clickSitePoint(page, 60, 12);
    assert.ok(await page.locator("#download-svg").isEnabled());
    const imported = JSON.parse((await download(page, "#download-json")).text);
    assert.ok(imported.boundary.length > 8);
    assert.ok(Math.abs(imported.entrances[0].position[0]) < 0.1);
    assert.ok(Math.abs(imported.entrances[1].position[0] - 60) < 0.1);
    assert.match((await download(page, "#download-svg")).text, /curve &amp; court/);
    const slider = page.getByRole("slider", { name: "Entrance A position along the boundary" });
    const old = await slider.inputValue();
    await slider.press("ArrowRight");
    assert.notEqual(await slider.inputValue(), old);
    const pieces = {
      version: 1, frame: {unit: "meter", up: "Z", boundary: "parcel-local"},
      pavingDatum: {worldOrigin: [0,0], rotationRadians: 0},
      parcels: [
        {id: "hall", placement: [-6,-5,3.5], boundary: [[0,0],[12,0],[12,10],[0,10]]},
        {id: "bridge", placement: [6,-1.5,3.5], boundary: [[0,0],[16,0],[16,3],[0,3]]},
      ],
    };
    await file.setInputFiles({name: "parcels.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(pieces))});
    await page.getByRole("heading", {name: "hall", exact:true}).waitFor();
    for (const piece of pieces.parcels) {
      await page.locator("#demo").selectOption("parcel:" + piece.id);
      const plan = JSON.parse((await download(page, "#download-json")).text);
      assert.deepEqual(plan.parcel, {id: piece.id, placement: piece.placement});
      assert.deepEqual(plan.boundary, piece.boundary);
      assert.deepEqual(plan.regions[0].pattern.origin, piece.placement.slice(0,2).map(n => -n));
    }
    await page.locator("#demo").selectOption("elbow");
    assert.ok(await page.locator("#size").isEditable());
    await page.locator("#theme").selectOption("industrial-yard");
    await page.locator("#demo").selectOption("diagonal-yard");
    const fitted = JSON.parse((await download(page, "#download-json")).text);
    const aml = (await download(page, "#download-aml")).text;
    assert.match(aml, /<floor id="plaza\/base"/);
    assert.match(aml, /<terrain id="plaza\/route"/);
    for (const bay of fitted.regions.filter(r => r.workPad))
      assert.ok(aml.includes('id="plaza/' + bay.id + '"'), "fitted work bay exported in place");
    assert.match(aml, /program="industrial"/);
    assert.ok(fitted.regions.some(r => r.workPad));
    const drawing = (await download(page, "#download-svg")).text;
    for (const role of ["apron-hatch","channel-drain"]) assert.ok(drawing.includes(`data-role="${role}"`));

    await page.locator("#demo").selectOption("stair-recess");
    assert.equal(await page.locator("[data-entrance]").count(), 3);
    assert.equal(await page.locator("#site-area").textContent(), "2,536 m²");
    await page.locator('[data-study="port"]').click();
    assert.equal(await page.locator("[data-entrance]").count(), 2);
    await page.locator('[data-study="lawn"]').click();
    assert.equal(await page.locator("[data-entrance]").count(), 3);
    assert.ok(await page.locator('[data-role="timber-deck"]').count() > 0);
    await page.locator("#remove-gate").click();
    await page.locator("#remove-gate").click();
    assert.equal(await page.locator("[data-entrance]").count(), 1);
    assert.equal(await page.locator('[data-role="garden-path"]').count(), 1);
    await page.locator("#add-gate").click();
    await clickSitePoint(page,64,12);
    await page.locator("#add-gate").click();
    await clickSitePoint(page,32,23);
    const network = JSON.parse((await download(page, "#download-json")).text);
    assert.equal(network.walks.length, 3);
    assert.deepEqual(network.entrances.map(g => g.id), ["A","B","C"]);
    await page.locator("#draw-site").click();
    const draw = async (x,y) => {
      const client = await page.locator("#sketch svg").evaluate((svg,[x,y]) => {
        const p = new DOMPoint(x,-y).matrixTransform(svg.getScreenCTM());
        return [p.x,p.y];
      },[x,y]);
      await page.mouse.click(...client);
    };
    for (const [x,y] of [[5,5],[45,5],[45,21],[5,2]]) await draw(x,y);
    assert.ok(await page.locator("#finish-site").isDisabled());
    await page.locator("#undo-point").click();
    for (const [x,y] of [[23,21],[23,35],[5,35]]) await draw(x,y);
    await page.locator("#finish-site").click();
    await page.locator('[data-study="mosaic"]').click();
    const sketch = JSON.parse((await download(page,"#download-json")).text);
    assert.deepEqual(sketch.boundary, [[0,0],[40,0],[40,16],[18,16],[18,30],[0,30]]);
    assert.deepEqual(sketch.entrances, []);
    assert.equal(sketch.parameters.gardenStyle,"mosaic");
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
});
