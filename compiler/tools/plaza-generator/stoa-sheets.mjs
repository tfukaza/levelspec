import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launchBrowser } from "../browser.mjs";
import { pixelsPerMeter, renderBlueprint } from "./blueprint.mjs";
import { demos } from "./demos.mjs";
import { bounds } from "./geometry.mjs";
import { themes } from "./layout.mjs";
import "./build.mjs";

const root = fileURLToPath(new URL("../../generated/plaza-generator/", import.meta.url));
const samples = join(root, "stoa-samples");
await mkdir(samples, { recursive: true });
const browser = await launchBrowser();
try {
  const editor = await browser.newPage();
  const sheet = await browser.newPage({ viewport: { width: 1670, height: 980 } });
  await editor.goto(pathToFileURL(join(root, "index.html")).href);
  const studies = Object.entries(demos).filter(([, demo]) => demo.metricKit === "stoa");
  for (const [id, demo] of studies) await writeFile(join(samples, id + ".outline.svg"), demo.source);

  for (const [theme, { label }] of Object.entries(themes)) {
    const cards = [];
    for (const [id, demo] of studies) {
      await editor.locator("#demo").selectOption(id);
      await editor.locator("#theme").selectOption(theme);
      if (!await editor.locator("#download-json").isEnabled()) {
        throw Error(`${id}, ${theme}: ${await editor.locator("#notice").textContent()}`);
      }
      const stem = `${id}-${theme}`;
      const [json] = await Promise.all([editor.waitForEvent("download"), editor.locator("#download-json").click()]);
      await json.saveAs(join(samples, stem + ".json"));
      const plan = JSON.parse(await readFile(join(samples, stem + ".json"), "utf8"));
      const { width, height, min: [x], max: [, y] } = bounds(plan.boundary);
      if (theme === "stoa-plaza") {
        await sheet.setContent('<style>*{margin:0}svg{display:block;width:1000px;height:auto}</style>' +
          renderBlueprint({ name: demo.name, boundary: plan.boundary, entrances: plan.entrances.map(g => g.position) }));
        await sheet.locator("[data-sheet-key]").evaluate(el => el.remove());
        await sheet.locator("svg").screenshot({ path: join(samples, id + ".outline.png") });
      }
      const svg = editor.locator("#blueprint");
      await writeFile(join(samples, stem + ".svg"), await svg.evaluate(el => el.outerHTML));
      const crop = await svg.evaluate((el, { x, y, width, height, pixelsPerMeter }) => {
        const copy = el.cloneNode(true);
        copy.querySelector("[data-sheet-key]").remove();
        const pad = 1.6;
        copy.setAttribute("viewBox", [x-pad, -y-pad, width+2*pad, height+2*pad].join(" "));
        copy.setAttribute("width", (width+2*pad) * pixelsPerMeter);
        copy.setAttribute("height", (height+2*pad) * pixelsPerMeter);
        return copy.outerHTML;
      }, { x, y, width, height, pixelsPerMeter });
      cards.push(`<figure><figcaption><h2>${demo.name.split(" · ").at(-1)}</h2>
        <span>${+width.toFixed(2)} × ${+height.toFixed(2)} m</span></figcaption>
        <div class="plan"><img alt="${demo.name} plan" src="data:image/svg+xml;base64,${Buffer.from(crop).toString("base64")}"></div>
        <footer><span>${demo.note}</span><nav><a href="../index.html?site=${id}&amp;theme=${theme}">Edit</a> · <a href="${stem}.svg">SVG</a> · <a href="${stem}.json">JSON</a></nav></footer></figure>`);
    }
    const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Stoa map studies · ${label}</title>
      <style>*{box-sizing:border-box}body{margin:0;background:#eeeae0;color:#203e34;font:18px system-ui}
      header,figcaption,footer{display:flex;align-items:baseline;justify-content:space-between;gap:1em}
      main{width:max-content;min-width:100%;padding:26px}header{padding:8px 0 16px;border-bottom:2px solid #25483d;margin-bottom:14px}
      h1,h2{margin:0;font:36px Georgia,serif}h2{font-size:24px}header p{margin:6px 0 0}header aside{text-align:right}
      .bar{display:inline-block;width:${10*pixelsPerMeter}px;height:7px;border:1px solid;background:linear-gradient(to right,#203e34 50%,transparent 50%)}
      section{display:grid;grid-template-columns:repeat(2,1fr);gap:14px}
      figure{margin:0;padding:16px 18px 12px;background:#fbf8f0;border:1px solid #c8c5b7;display:grid;grid-template-rows:auto 1fr auto}
      figcaption span,footer,aside{font-size:15px}footer{border-top:1px solid #d6d4c8;padding-top:8px}
      .plan{align-self:center;justify-self:center;padding:8px 0}.plan img{display:block}a{color:#285c49}
      </style><main><header><div><h1>Stoa map studies</h1><p>${label}</p></div>
      <aside>10 m &nbsp;<span class="bar"></span><p>${pixelsPerMeter} px per meter at original size</p></aside></header>
      <section>${cards.join("")}</section></main></html>`;
    const sheetFile = join(samples, `studies-${theme}.html`);
    await writeFile(sheetFile, html);
    await sheet.goto(pathToFileURL(sheetFile).href);
    await sheet.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
    await sheet.locator("main").screenshot({ path: join(samples, `studies-${theme}.png`) });
  }
} finally {
  await browser.close();
}
