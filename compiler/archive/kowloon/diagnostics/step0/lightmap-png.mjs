// Write a lightmap-f32.bin (RGB irradiance + sun visibility per texel) as two PNGs:
// irradiance through a Reinhard curve with an exposure, and sun visibility in gray.
// Usage: node lightmap-png.mjs STAGE [exposure]
import sharp from "sharp";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const [stage, exposure = "1"] = process.argv.slice(2);
const data = await readFile(resolve(stage, "lightmap-f32.bin"));
const size = Math.round(Math.sqrt(data.length / 16));
const light = Buffer.alloc(size * size * 3), sun = Buffer.alloc(size * size);
const scale = Number(exposure);
for (let i = 0; i < size * size; i++) {
  for (let k = 0; k < 3; k++) {
    const value = data.readFloatLE(16 * i + 4 * k) * scale;
    light[3 * i + k] = Math.round(255 * Math.pow(value / (1 + value), 1 / 2.2));
  }
  sun[i] = Math.round(255 * data.readFloatLE(16 * i + 12));
}
await sharp(light, { raw: { width: size, height: size, channels: 3 } }).png().toFile(resolve(stage, "irradiance.png"));
await sharp(sun, { raw: { width: size, height: size, channels: 1 } }).png().toFile(resolve(stage, "sun.png"));
console.log(`${size}×${size} written to ${stage}`);
