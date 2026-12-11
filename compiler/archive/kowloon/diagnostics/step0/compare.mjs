// node compare.mjs A.png B.png [DIFF.png]: mean and 99th-percentile per-pixel difference (0-255), and mean luma of each.
import sharp from "sharp";
const [a, b, out] = process.argv.slice(2);
const load = path => sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true });
const [x, y] = await Promise.all([load(a), load(b)]);
const n = x.info.width * x.info.height, diffs = new Float64Array(n), image = Buffer.alloc(n);
let sum = 0, lx = 0, ly = 0;
for (let i = 0; i < n; i++) {
  let d = 0;
  for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(x.data[i * 3 + c] - y.data[i * 3 + c]));
  diffs[i] = d; sum += d; image[i] = Math.min(255, d * 4);
  lx += .2126 * x.data[i * 3] + .7152 * x.data[i * 3 + 1] + .0722 * x.data[i * 3 + 2];
  ly += .2126 * y.data[i * 3] + .7152 * y.data[i * 3 + 1] + .0722 * y.data[i * 3 + 2];
}
diffs.sort();
console.log({ mean: +(sum / n).toFixed(2), p99: diffs[Math.floor(n * .99)], changed: +(diffs.filter(d => d > 8).length / n * 100).toFixed(2) + "%",
  lumaA: +(lx / n).toFixed(1), lumaB: +(ly / n).toFixed(1) });
if (out) await sharp(image, { raw: { width: x.info.width, height: x.info.height, channels: 1 } }).png().toFile(out);
