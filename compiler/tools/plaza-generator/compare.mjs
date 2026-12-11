import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PNG } from "pngjs";
import { launchBrowser } from "../browser.mjs";

const root = fileURLToPath(new URL("../../generated/plaza-generator/", import.meta.url));
const studies = [
  ["stoa-court", "court-stoa-plaza"],
  ["stoa-elbow", "elbow-stoa-plaza"],
  ["industrial-elbow", "elbow-industrial-yard"],
  ["stoa-west", "stoa-west-stoa-plaza"],
  ["stoa-terrace", "stoa-terrace-stoa-plaza"],
  ["stoa-north-forecourt", "stoa-north-forecourt-stoa-plaza"],
  ["stoa-upper-arcade", "stoa-upper-arcade-stoa-plaza"],
  ["stoa-open-court", "stoa-upper-hall-stoa-plaza"],
  ["port-open-pad", "stoa-upper-hall-industrial-yard"],
  ["port-reefer-court", "stoa-west-industrial-yard"],
  ["port-freight-apron", "stoa-north-forecourt-industrial-yard"],
  ["industrial-repair-hall", "stoa-hall-crossing-industrial-yard"],
  ["port-shore-power", "stoa-upper-arcade-industrial-yard"],
  ["port-chamfered-quay", "quay-apron-industrial-yard"],
];

// Both plan styles outline the site in dark green. Long runs locate the parcel independently
// of the concept's paper margins and the generator's sheet legend. Preserve its aspect ratio.
function parcelBounds({ width, height, data }) {
  let left = width,
    right = -1,
    top = height,
    bottom = -1;
  const verticalRun = new Uint32Array(width);
  for (let y = 0; y < height; y++) {
    let run = 0;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const ink = data[i] < 79 && data[i + 1] < 110 && data[i + 2] < 102 && data[i + 1] - data[i] > 8;
      run = ink ? run + 1 : 0;
      verticalRun[x] = ink ? verticalRun[x] + 1 : 0;
      if (run >= width * 0.17) {
        left = Math.min(left, x - run + 1);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
      if (verticalRun[x] >= height * 0.14) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y - verticalRun[x] + 1);
        bottom = Math.max(bottom, y);
      }
    }
  }
  // Short side landings can project beyond the walls with the longest runs.
  // Recover those side faces between the established top and bottom extents.
  const shortRun = Math.max(6, Math.ceil(height * .035));
  verticalRun.fill(0);
  for (let y = top; y <= bottom; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const ink = data[i] < 79 && data[i + 1] < 110 && data[i + 2] < 102 && data[i + 1] - data[i] > 8;
      verticalRun[x] = ink ? verticalRun[x] + 1 : 0;
      if (verticalRun[x] >= shortRun) {
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
  }
  return right - left > width * 0.25 && bottom - top > height * 0.25
    ? [left, top, right - left + 1, bottom - top + 1]
    : [0, 0, width, height];
}

async function drawing(file, rendered) {
  const bytes = rendered ?? await readFile(file);
  const png = PNG.sync.read(bytes);
  const [x, y, w, h] = parcelBounds(png);
  const margin = Math.ceil(Math.max(w, h) * 0.026);
  const left = Math.max(0, x - margin),
    top = Math.max(0, y - margin);
  const width = Math.min(png.width, x + w + margin) - left,
    height = Math.min(png.height, y + h + margin) - top;
  const crop = new PNG({ width, height });
  PNG.bitblt(png, crop, left, top, width, height, 0, 0);
  return `<img src="data:image/png;base64,${PNG.sync.write(crop).toString("base64")}" alt="">`;
}

const args = process.argv.slice(2);
if (args.length && args.length !== 3 && args.length !== 5)
  throw Error("Supply reference.png generated.png output.png [left-label right-label], or omit arguments for all study pairs.");
const captions = args.length === 5 ? args.slice(3) : ["AI concept", "Generated blueprint"];
const pairs = args.length
  ? [args.slice(0, 3).map((p) => resolve(p))]
  : studies.map(([concept, generated]) => [
      join(root, "concepts", concept + ".png"),
      join(root, "redesign", generated + ".png"),
      join(root, "redesign", "pair-" + concept + ".png"),
    ]);
if (!args.length) await import("./build.mjs");
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 1680, height: 870 } });
  const plans = new Map();
  if (!args.length) {
    const editor = await browser.newPage({ viewport: { width: 1530, height: 1050 } });
    await editor.goto(pathToFileURL(join(root, "index.html")).href);
    await mkdir(join(root, "redesign"), { recursive: true });
    for (const [, name] of studies) {
      const theme = name.endsWith("industrial-yard") ? "industrial-yard" : "stoa-plaza";
      await editor.locator("#demo").selectOption(name.slice(0, -theme.length - 1));
      await editor.locator("#theme").selectOption(theme);
      const svg = await editor.locator("#blueprint").evaluate((el) => {
        if (!el.querySelector("[data-prop]"))
          throw Error("Generator did not produce a furnished blueprint.");
        return el.outerHTML;
      });
      await page.setContent("<style>*{margin:0}svg{display:block;width:1000px;height:auto}</style>" + svg);
      const file = join(root, "redesign", name + ".png");
      await page.locator("svg").screenshot({ path: file });
      await page.locator("[data-sheet-key]").evaluate(key => key.remove());
      plans.set(file, await page.locator("svg").screenshot());
    }
  }
  for (const [concept, generated, output] of pairs) {
    const drawings = await Promise.all([drawing(concept), drawing(generated, plans.get(generated))]);
    await page.setContent(
      `<style>*{box-sizing:border-box}body{margin:0;display:flex;background:#fbf8f0;color:#254438;font:600 22px system-ui}figure{width:50%;margin:0;padding:12px}figure+figure{border-left:1px solid #b9beac}figcaption{padding:6px 12px 10px}img{display:block;width:100%;height:795px;object-fit:contain}</style>` +
        drawings
          .map(
            (svg, i) =>
              `<figure><figcaption>${captions[i].replaceAll("&","&amp;").replaceAll("<","&lt;")}</figcaption>${svg}</figure>`,
          )
          .join(""),
    );
    await mkdir(dirname(output), { recursive: true });
    await page.screenshot({ path: output });
    console.log(output);
  }
} finally {
  await browser.close();
}
