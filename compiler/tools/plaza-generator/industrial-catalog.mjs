import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "../browser.mjs";
import { demos } from "./demos.mjs";
import { area, bounds } from "./geometry.mjs";

const folder = new URL("../../generated/plaza-generator/concepts/", import.meta.url);
const gallery = new URL("port-blueprints.html", folder);
const sheet = new URL("port-blueprints.png", folder);
const studies = [
  ["freight-apron", "Freight apron", "stoa-north-forecourt", "A one-way freight lane runs past container stacks and two paved staging areas."],
  ["shore-power", "Shore power", "stoa-upper-arcade", "A service bridge connects two equipment platforms with striped access zones."],
  ["reefer-court", "Reefer court", "stoa-west", "Four refrigerated units frame the service aisle and pallet staging area."],
  ["open-pad", "Open pad", "stoa-upper-hall", "A cable reel and crate sit along one edge. The center is intentionally clear."],
];

const cards = studies.map(([id, name, demoId, description]) => {
  const demo = demos[demoId];
  const source = demo.source.match(/<polygon\b[^>]*\bpoints="([^"]+)"/)?.[1];
  if (!source) throw Error(`Missing surveyed polygon in ${demoId}`);
  const perimeter = source.trim().split(/\s+/).map(point => point.split(",").map(Number));
  const { width, height } = bounds(perimeter);
  const dimensions = `${width} × ${height} m · ${area(perimeter)} m²`;
  const file = `port-${id}.png`;
  return `<article><header><h2>${name}</h2><p class="dimensions">${dimensions}</p></header>
    <p class="location">${demo.name.replace("Stoa · ", "")}</p>
    <a class="plan" href="${file}" aria-label="Open full-resolution ${name.toLowerCase()} concept"><img src="${file}" alt="${description}"></a>
    <p class="caption">${description}</p>
    <a class="editor" href="../index.html?site=${demoId}&amp;theme=industrial-yard">Open generated plan</a></article>`;
});

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Stoa port blueprints</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f7f4;color:#233e34;font-family:"Source Sans 3","Segoe UI",sans-serif}
main{max-width:1800px;margin:auto;padding:32px 38px}.masthead{display:flex;align-items:baseline;justify-content:space-between;
  border-bottom:2px solid #435b4b;padding-bottom:12px;gap:18px}.masthead p{margin:4px 0 0;color:#4d5b4f}
h1,h2{font-family:Baskervville,Georgia,serif;font-weight:400;margin:0}h1{font-size:clamp(32px,3.4vw,54px)}h2{font-size:clamp(22px,1.8vw,34px)}
a{color:#305b49;text-underline-offset:3px}section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px;margin-top:20px}
article{min-width:0}
article header{display:flex;align-items:baseline;justify-content:space-between;gap:8px}.dimensions{font-size:15px;white-space:nowrap;margin:0}
.location{font-size:14px;color:#59665b;margin:3px 0 8px}.plan{display:block;border:1px solid #c6c9b9;background:#fcf9f4}
.plan img{display:block;width:100%;height:clamp(300px,28vw,480px);object-fit:contain}.caption{font-size:15px;margin:8px 0 0}
.editor{display:inline-block;margin-top:4px;font-size:14px}
@media(max-width:700px){main{padding:18px 14px}section{display:block}article{margin:22px 0}.masthead{display:block}
  .download{display:inline-block;margin-top:10px}article header{flex-wrap:wrap}.plan img{height:auto}}
@media print{.download,.editor{display:none}body{print-color-adjust:exact}}
</style></head><body><main><div class="masthead"><div><h1>Stoa port blueprints</h1>
<p>Dimensions give each surveyed parcel’s overall span and area. These AI studies idealize freight equipment proportions and doorway clearances.</p></div>
<a class="download" href="port-blueprints.png">Open contact sheet</a></div>
<section aria-label="Port layout references">${cards.join("\n")}</section></main></body></html>`;

await writeFile(gallery, html);
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
  await page.goto(gallery.href);
  await page.locator(".plan img").evaluateAll(images => Promise.all(images.map(img => img.decode())));
  await page.emulateMedia({ media: "print" });
  await page.screenshot({ path: fileURLToPath(sheet), fullPage: true });
} finally {
  await browser.close();
}
console.log(fileURLToPath(gallery), fileURLToPath(sheet));
