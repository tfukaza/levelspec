import sharp from "sharp";
const [dir, x, y, w, h, scale, out, ...names] = process.argv.slice(2);
const tiles = await Promise.all(names.map(name => sharp(`${dir}/${name}.png`).extract({ left: +x, top: +y, width: +w, height: +h })
  .resize(+w * +scale, +h * +scale, { kernel: "nearest" }).png().toBuffer()));
const W = +w * +scale, H = +h * +scale;
await sharp({ create: { width: W * tiles.length + 8 * (tiles.length - 1), height: H, channels: 3, background: "#fff" } })
  .composite(tiles.map((input, i) => ({ input, left: i * (W + 8), top: 0 }))).png().toFile(out);
