// Pixel difference of before/after pairs: stats plus a x8 amplified difference image and a side-by-side strip.
// Usage: node diff.mjs DIR name1 name2 ...   (reads NAME-before.png, NAME-after.png)
import sharp from "sharp";
import { resolve } from "node:path";

const [dir, ...names] = process.argv.slice(2);
for (const name of names) {
  const load = suffix => sharp(resolve(dir, `${name}-${suffix}.png`)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const [a, b] = await Promise.all([load("before"), load("after")]);
  const { width, height } = a.info;
  const diff = Buffer.alloc(a.data.length);
  let sum = 0, max = 0, changed = 0, brighter = 0, darker = 0;
  for (let i = 0; i < a.data.length; i += 3) {
    const d = [0, 1, 2].map(k => b.data[i + k] - a.data[i + k]);
    const m = Math.max(...d.map(Math.abs));
    sum += m; max = Math.max(max, m);
    if (m > 2) { changed++; (d[0] + d[1] + d[2] > 0 ? brighter++ : darker++); }
    for (let k = 0; k < 3; k++) diff[i + k] = Math.min(255, Math.abs(d[k]) * 8);
  }
  const pixels = width * height;
  console.log(name, { meanMaxChannelDelta: +(sum / pixels).toFixed(3), maxDelta: max,
    changedOver2: `${(100 * changed / pixels).toFixed(2)}%`, brighter, darker });
  await sharp(diff, { raw: { width, height, channels: 3 } }).png().toFile(resolve(dir, `${name}-diff-x8.png`));
  const half = Math.round(width / 2), h = Math.round(height / 2);
  const tiles = await Promise.all([`${name}-before.png`, `${name}-after.png`, `${name}-diff-x8.png`]
    .map(file => sharp(resolve(dir, file)).resize(half, h).png().toBuffer()));
  await sharp({ create: { width: half * 3, height: h, channels: 3, background: "#000" } })
    .composite(tiles.map((input, i) => ({ input, left: i * half, top: 0 }))).png().toFile(resolve(dir, `${name}-strip.png`));
}
