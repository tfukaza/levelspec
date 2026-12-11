import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../browser.mjs";
import { area, distance } from "./geometry.mjs";
import "./build.mjs";

const folder = new URL("../../generated/plaza-generator/", import.meta.url);
const editor = new URL("index.html", folder);
const truckCourts = process.argv.includes("--truck-courts");
const output = truckCourts ? "truck-courts" : "industrial-variants";
const heading = truckCourts ? "Truck terminal circulation" : "Stoa surface and layout studies";
const intro = truckCourts ? "The first three plans use the same terminal, gates and drawing scale. Select a plan to edit it."
  : "The first three plans share the North Forecourt boundary, entrances and drawing scale. Select a plan to edit it.";
const studies = truckCourts ? [
  ["Through lane", "truck-terminal", "industrial-yard", "asphalt", "direct", "site", "none"],
  ["Truck parking", "truck-terminal", "industrial-yard", "asphalt", "direct", "site", "parking"],
  ["Offloading apron", "truck-terminal", "industrial-yard", "asphalt", "direct", "site", "offloading"],
  ["West Court transfer floor", "stoa-west", "industrial-yard", "site", "direct", "site", "offloading"],
] : [
  ["Concrete freight apron", "stoa-north-forecourt", "industrial-yard", "site", "direct", "site"],
  ["Asphalt service road", "stoa-north-forecourt", "industrial-yard", "asphalt", "offset", "chamfered"],
  ["Granite quay", "stoa-north-forecourt", "industrial-yard", "granite", "sweep", "rounded"],
  ["Chamfered quay apron", "quay-apron", "industrial-yard", "asphalt", "sweep", "chamfered"],
  ["Dock garden", "dock-court", "stoa-plaza", "clay", "offset", "rounded"],
  ["Open cargo pad", "stoa-upper-hall", "industrial-yard", "granite", "direct", "chamfered"],
];

async function courtCaption(page, mode) {
  const downloading = page.waitForEvent("download");
  await page.locator("#download-json").click();
  const file = await downloading;
  const layout = JSON.parse(await readFile(await file.path(), "utf8"));
  const court = layout.regions.find(r => ["truck-parking", "offloading-apron"].includes(r.role));
  if (mode === "none") {
    if (court) throw Error("Through-lane control unexpectedly has a truck court.");
    return `${layout.route.width} m through lane`;
  }
  if (court?.role !== (mode === "parking" ? "truck-parking" : "offloading-apron"))
    throw Error(`Terminal failed to fit ${mode}.`);
  if (mode === "parking") {
    const occupied = court.stalls.filter(stall => stall.occupied).length;
    return `${court.stalls.length} truck spaces · ${occupied} occupied · ${distance(...court.mouth).toFixed(1)} m open frontage`;
  }
  const widths = court.openings.map(opening => Number(distance(...opening).toFixed(1)));
  const portals = widths[0] === widths[1] ? `two ${widths[0]} m road openings` : `${widths.join(" and ")} m road openings`;
  return `${Math.round(area(court.polygon)).toLocaleString("en-US")} m² apron · ${portals}`;
}

const browser = await launchBrowser();
const pairs = [];
try {
  const page = await browser.newPage({viewport: {width: 1750, height: 1000}, deviceScaleFactor: 1.5});
  const cards = [];
  let mapStudy = "";
  for (const [title, site, theme, material, road, plots, court] of studies) {
    const search = new URLSearchParams({site, theme, material, road, plots});
    if (court) search.set("court", court);
    await page.goto(editor.href + "?" + search);
    const [svg, dimensions, siteName, note] = await Promise.all([
      page.locator("#blueprint").evaluate(el => {
        const plan = el.cloneNode(true);
        if (!plan.querySelector("[data-prop]")) throw Error("Study did not fit");
        plan.querySelector("[data-sheet-key]").remove();
        const box = el.querySelector('[data-role="paving"]').getBBox();
        const margin = Math.max(1.5, Math.max(box.width, box.height) * .023);
        plan.setAttribute("viewBox",[box.x-margin, box.y-margin,box.width+2*margin,box.height+2*margin].join(" "));
        plan.setAttribute("width", box.width+2*margin);
        plan.setAttribute("height", box.height+2*margin);
        return plan.outerHTML;
      }),
      page.locator("#dimensions").innerText(), page.locator("#site-name").innerText(), page.locator("#notice").textContent(),
    ]);
    const href = "index.html?" + search.toString().replaceAll("&","&amp;");
    const finish = await page.locator("#surface-material option:checked").innerText();
    const edges = await page.locator("#plot-shape option:checked").innerText();
    const alignment = site === "stoa-upper-hall" ? "Open floor" : await page.locator("#road-shape option:checked").innerText();
    const caption = court ? await courtCaption(page, court) : `${finish} · ${alignment} · ${edges}`;
    const isMapStudy = truckCourts && site === "stoa-west";
    const pair = isMapStudy ? "pair-stoa-west-offloading" : "pair-truck-offloading";
    const comparison = court === "offloading" ? `<br><a href="redesign/${pair}.png">Compare with the reefer court reference</a>`
      : site === "quay-apron" ? '<br><a href="redesign/pair-port-chamfered-quay.png">Compare with the AI reference</a>' : "";
    const card = `<article><h2><a href="${href}">${title}</a></h2><p>${siteName} · ${dimensions}${isMapStudy ? " · enlarged view" : ""}</p>
      <a href="${href}" class="plan"><img alt="${title}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"></a>
      <footer>${caption}${note ? "<br>" + note : ""}${comparison}</footer></article>`;
    if (isMapStudy) mapStudy = `<section class="map-study">${card}</section>`;
    else cards.push(card);
    if (court === "offloading") {
      const planName = site + "-offloading";
      pairs.push([planName, pair, title]);
      await mkdir(new URL("redesign/",folder),{recursive:true});
      await page.setContent('<style>*{margin:0}svg{display:block;width:1100px;height:auto}</style>' + svg);
      await page.locator("svg").screenshot({path:fileURLToPath(new URL("redesign/"+planName+".png",folder))});
    }
  }
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${heading}</title>
    <style>*{box-sizing:border-box}body{margin:0;background:#faf8f0;color:#243e34;font:16px "Segoe UI",sans-serif}
    main{max-width:1800px;margin:auto;padding:25px 32px}h1,h2{font-family:Georgia,serif;font-weight:400;margin:0}
    h1{font-size:38px}header{border-bottom:2px solid #29463a;padding-bottom:10px}p{margin:4px 0;color:#526255}
    section{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:22px}
    article{padding:16px 0 10px;border-bottom:1px solid #adb7a5;min-width:0}h2{font-size:24px}a{color:inherit;text-underline-offset:4px}
    .plan{height:245px;display:block;margin:10px 0}.plan img{width:100%;height:100%;object-fit:contain}
    footer{font-size:14px}.map-study{display:block}.map-study article{display:grid;grid-template-columns:minmax(210px,340px) 1fr;column-gap:30px;align-content:center}
    .map-study .plan{grid-column:1;grid-row:1/4;height:205px;margin:0}.map-study h2,.map-study p,.map-study footer{grid-column:2;align-self:center}
    .map-study h2{align-self:end}.map-study footer{align-self:start}
    @media(max-width:900px){section{grid-template-columns:repeat(2,1fr)}}@media(max-width:600px){main{padding:16px}section,.map-study article{display:block}.plan{height:auto}.plan img{max-height:290px}}</style>
    <main><header><h1>${heading}</h1><p>${intro}</p></header>
    <section>${cards.join("")}</section>${mapStudy}</main></html>`;
  const gallery = new URL(output + ".html", folder);
  await writeFile(gallery, html);
  await page.goto(gallery.href);
  await page.locator("img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
  await page.locator("main").screenshot({path:fileURLToPath(new URL(output + ".png",folder))});
  console.log(fileURLToPath(gallery));
} finally {
  await browser.close();
}
for (const [plan, pair, title] of pairs) {
  const comparison = ["concepts/port-reefer-court.png", "redesign/" + plan + ".png", "redesign/" + pair + ".png"];
  execFileSync(process.execPath, [fileURLToPath(new URL("./compare.mjs", import.meta.url)),
    ...comparison.map(file => fileURLToPath(new URL(file, folder))), "Reefer court · AI reference", title + " · generated blueprint"],
    {stdio:"inherit", windowsHide:true});
}
