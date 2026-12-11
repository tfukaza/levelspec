import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";
import { launchBrowser } from "../browser.mjs";

const concepts = new URL("../../generated/plaza-generator/concepts/", import.meta.url);
const variants = [
  ["west-dining-blueprint", "Dining terrace", "Six café tables share the striped paving between two planted terraces."],
  ["west-garden-blueprint", "Garden court", "Two seating pockets face curved beds across the paved court."],
  ["port-reefer-court", "Reefer court", "Refrigerated units and pallet staging flank the marked service aisle."],
];

// The entrance markers survive changes in paper margins, foliage and wall linework.
// The port reference also has orange pavement stripes. Isolate the compact
// circular marker in each gate neighborhood, including markers with white labels.
function findGate({ data, width, height }, east) {
  const xs = [], ys = [];
  const startX = east ? Math.floor(width * .8) : 0;
  const endX = east ? width : Math.ceil(width * .2);
  for (let y = Math.floor(height * .43); y < height * .57; y++) {
    for (let x = startX; x < endX; x++) {
      const i = (y * width + x) * 4;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r > 145 && r - g > 70 && g < 140 && b > 12 && b < 125 && g - b > 10) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  if (xs.length < 100) throw new Error(`Missing ${east ? "east" : "west"} entrance marker`);
  const midpoint = values => {
    values.sort((a,b) => a-b);
    const trim = Math.floor(values.length * .01);
    return (values[trim] + values[values.length - 1 - trim] + 1) / 2;
  };
  return [midpoint(xs), midpoint(ys)];
}

const panelWidth = 1060, panelHeight = 1000, registeredSpan = 950;
const gateX = (panelWidth - registeredSpan) / 2, gateY = 550;
const panels = await Promise.all(variants.map(async ([id, title, detail]) => {
  const bytes = await readFile(new URL(`${id}.png`, concepts));
  const png = PNG.sync.read(bytes);
  const [ax, ay] = findGate(png, false);
  const [bx, by] = findGate(png, true);
  const span = Math.hypot(bx - ax, by - ay);
  if (span < png.width * .5) throw new Error(`Invalid gate spacing in ${id}`);
  const scale = registeredSpan / span;
  const angle = -Math.atan2(by - ay, bx - ax) * 180 / Math.PI;
  return `<article><h2>${title}</h2><p>${detail}</p>
    <svg width="${panelWidth}" height="${panelHeight}" viewBox="0 0 ${panelWidth} ${panelHeight}">
      <g transform="translate(${gateX} ${gateY}) scale(${scale}) rotate(${angle}) translate(${-ax} ${-ay})">
        <image width="${png.width}" height="${png.height}" href="data:image/png;base64,${bytes.toString("base64")}"/>
      </g>
    </svg></article>`;
}));

const pageWidth = panelWidth * variants.length + 2 * 56 + 2 * 28;
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: pageWidth, height: 1200 } });
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box}body{margin:0;padding:40px 56px 32px;background:#f6f7f4;color:#263f36;
      font-family:"Source Sans 3","Segoe UI",sans-serif}header{display:flex;align-items:baseline;justify-content:space-between;
      border-bottom:2px solid #385246;padding-bottom:22px}h1,h2{font-family:"Baskervville",Georgia,serif;
      font-weight:400;margin:0}h1{font-size:64px}header p{font-size:24px;margin:0}
    main{display:grid;grid-template-columns:repeat(3,${panelWidth}px);gap:28px;padding-top:22px}
    h2{font-size:42px}article p{font-size:23px;margin:6px 0 16px;color:#4d5b4f}
    svg{display:block;outline:1px solid #c9ccc0;background:#fbfaf7}
  </style><header><h1>Stoa West Court</h1><p>AI blueprint studies · West and east entrances aligned</p></header>
  <main>${panels.join("")}</main>`, { waitUntil: "load" });
  const target = fileURLToPath(new URL("west-blueprint-variants.png", concepts));
  await page.screenshot({ path: target, fullPage: true });
  console.log(target);
} finally {
  await browser.close();
}
