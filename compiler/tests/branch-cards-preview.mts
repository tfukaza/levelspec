/**
 * Pictures of the native branch cards, written to OUT (default
 * generated/verification/branch-cards):
 *   cards.png  rows of dense, regular and sparse sprays, four seeds each, melted (MELT texels, default 2) and banded
 *              in the trees' six bands and highlight by a sun from the upper left (by each texel's angle to it, with
 *              the sky's floor, as leaf-normals.ts msLeafLight), on the concept's cream ground
 *   raw.png    the same cards unmelted
 * Build superspec-materials in release mode, then run: node tests/branch-cards-preview.mts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import type { BranchCardOptions } from "../browser/renderer/branch-cards.ts";
import { branchRelief } from "./studio/foliage-studies/branch-card-raster.mts";

const out = resolve(process.env.OUT ?? "generated/verification/branch-cards");
mkdirSync(out, { recursive: true });
function png(width: number, height: number, rgb: Uint8Array): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, "ascii");
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
// The trees' bands and highlight (leaf-normals.ts), linear, to sRGB bytes.
const linear = [[0.0232, 0.1022, 0.0844], [0.0331, 0.1441, 0.0823], [0.0452, 0.1779, 0.0782], [0.0844, 0.2384, 0.0802],
  [0.15, 0.3277, 0.0844], [0.2747, 0.4793, 0.1022], [0.40, 0.64, 0.12]];
const srgb = (v: number) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
const cream = [246, 236, 220];
// The sun from the upper left and toward the viewer (card space: +x right, +y up, +z out of the card).
const sun = [-0.5, 0.55, 0.67]; const sl = Math.hypot(...sun); sun.forEach((v, k) => { sun[k] = v / sl; });
// ROWS=variants: the dense spray (the defaults) and variations on it; otherwise dense, regular and sparse.
const rows: { name: string; options: BranchCardOptions }[] = process.env.ROWS === "variants" ? [
  { name: "dense", options: {} },
  { name: "fuller, rounder: more, shorter twigs, even", options: { twigs: [4, 1], reach: [0.45, 0.6], lopsided: 0.1 } },
  { name: "even, wider fan", options: { lopsided: 0.05, reach: [0.6, 0.8] } },
  { name: "bushier: bigger leaves closer", options: { leaf: 0.14, step: 0.045, twigs: [4, 1] } },
] : [
  { name: "dense", options: {} },
  { name: "regular", options: { twigs: [2, 2], missing: 0.12, step: 0.06 } },
  { name: "sparse", options: { twigs: [1, 1], missing: 0.3, step: 0.075 } },
];
const size = 256, gap = 12, columns = 4;
const w = columns * size + (columns + 1) * gap, h = rows.length * size + (rows.length + 1) * gap;
const melt = Number(process.env.MELT ?? 2);

const fields = [];
for (const [row, { options }] of rows.entries())
  for (let column = 0; column < columns; column++)
    fields.push(await branchRelief({ ...options, size, seed: column + 1 + 10 * row }, [melt, 0]));

function paint(variant: number, file: string): void {
  const rgb = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) rgb.set(cream, i * 3);
  rows.forEach((_, r) => {
    for (let column = 0; column < columns; column++) {
      const c = fields[r * columns + column][variant];
      const ox = gap + column * (size + gap), oy = gap + r * (size + gap);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (c.coverage[i] < 0.5) continue;
        const nx = c.nx[i], ny = c.ny[i], nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
        const direct = 1 - Math.acos(Math.max(-1, Math.min(1, nx * sun[0] + ny * sun[1] + nz * sun[2]))) / Math.PI - 0.05;
        const light = Math.max(direct, 0.42 * (0.5 + 0.5 * ny));
        const band = light > 0.92 ? 6 : Math.max(0, Math.min(5, Math.floor(light * 6)));
        const tone = 0.78 + 0.3 * c.tone[i];
        rgb.set(linear[band].map(v => srgb(Math.min(1, v * tone))), ((oy + size - 1 - y) * w + ox + x) * 3);
      }
    }
  });
  writeFileSync(resolve(out, file), png(w, h, rgb));
}
paint(0, "cards.png");
paint(1, "raw.png");
console.log(`Branch cards written to ${out}`);
