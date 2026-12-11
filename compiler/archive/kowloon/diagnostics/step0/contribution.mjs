// node contribution.mjs ON_A OFF_A ON_B OFF_B OUT.png: each renderer's added light (on minus off), its total and where it lands.
import sharp from "sharp";
const [onA, offA, onB, offB, out] = process.argv.slice(2);
const load = async path => (await sharp(path).removeAlpha().raw().toBuffer({ resolveWithObject: true }));
const [a1, a0, b1, b0] = await Promise.all([onA, offA, onB, offB].map(load));
const { width, height } = a1.info, n = width * height;
const luma = (d, i) => .2126 * d[i * 3] + .7152 * d[i * 3 + 1] + .0722 * d[i * 3 + 2];
const da = new Float32Array(n), db = new Float32Array(n);
let sa = 0, sb = 0, ab = 0, aa = 0, bb = 0, touchedA = 0, touchedB = 0, both = 0;
for (let i = 0; i < n; i++) {
  da[i] = luma(a1.data, i) - luma(a0.data, i); db[i] = luma(b1.data, i) - luma(b0.data, i);
  sa += da[i]; sb += db[i]; ab += da[i] * db[i]; aa += da[i] * da[i]; bb += db[i] * db[i];
  const ta = da[i] > 4, tb = db[i] > 4; touchedA += ta; touchedB += tb; both += ta && tb;
}
console.log({ addedA: +(sa / n).toFixed(3), addedB: +(sb / n).toFixed(3), touchedA: +(touchedA / n * 100).toFixed(2) + "%",
  touchedB: +(touchedB / n * 100).toFixed(2) + "%", overlap: +(both / Math.max(1, Math.max(touchedA, touchedB)) * 100).toFixed(1) + "%",
  correlation: +(ab / Math.sqrt(aa * bb)).toFixed(3) });
if (out) {
  const image = Buffer.alloc(width * 2 * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    for (const [d, offset] of [[da, 0], [db, width]]) {
      const v = Math.min(255, Math.max(0, d[i] * 6)), o = (y * width * 2 + x + offset) * 3;
      image[o] = v; image[o + 1] = v; image[o + 2] = Math.min(255, Math.max(0, -d[i] * 6));
    }
  }
  await sharp(image, { raw: { width: width * 2, height, channels: 3 } }).resize(width, Math.round(height / 2)).png().toFile(out);
}
