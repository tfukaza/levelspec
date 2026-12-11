// Luminance percentiles of a static lighting atlas (RGB) and of its alpha, over texels with any
// light. Optional PNG of RGB (Reinhard, Ã—SCALE) for inspection: node atlas-stats.mjs GLB [PNG] [SCALE]
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { dirname, resolve } from "node:path";

const file = resolve(process.argv[2]);
const glb = readFileSync(file);
const jsonLength = glb.readUInt32LE(12);
const json = JSON.parse(glb.toString("utf8", 20, 20 + jsonLength));
const bake = json.scenes[json.scene ?? 0].extras.worldSpecStaticLighting;
function view(index) {
  const v = json.bufferViews[index], buffer = json.buffers[v.buffer];
  let source;
  if (buffer.uri) source = readFileSync(resolve(dirname(file), buffer.uri));
  else { const at = 20 + jsonLength; source = glb.subarray(at + 8, at + 8 + glb.readUInt32LE(at)); }
  const bytes = source.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
  return bake.encoding === "gzip" ? gunzipSync(bytes) : bytes;
}
const bytes = view(bake.transport), sun = view(bake.shadow);
const half = bits => { const e = (bits >> 10) & 31, f = (bits & 1023) / 1024; return e === 0 ? f * 2 ** -14 : (1 + f) * 2 ** (e - 15); };
const n = bake.width * bake.height, lum = [], alpha = [], shaded = [];
const png = process.argv[3] ? Buffer.alloc(n * 3) : undefined, scale = Number(process.argv[4] ?? 1);
for (let i = 0; i < n; i++) {
  const [r, g, b, a] = [0, 1, 2, 3].map(k => half(bytes.readUInt16LE(8 * i + 2 * k)));
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (png) [r, g, b].forEach((c, k) => { const x = c * scale; png[3 * i + k] = Math.round(255 * Math.sqrt(x / (1 + x))); });
  if (!(l > 0)) continue;
  lum.push(l); alpha.push(a);
  if (sun[i] < 128) shaded.push(l);
}
const pct = (list, ps) => { const s = Float64Array.from(list).sort(); return Object.fromEntries(ps.map(p => [`p${p}`, +s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))].toFixed(4)])); };
const ps = [1, 10, 25, 50, 75, 90, 99];
console.log({ version: bake.version, texels: lum.length, rgb: pct(lum, ps), alpha: pct(alpha, ps), rgbOutOfSun: pct(shaded, ps) });
if (png) {
  const { default: sharp } = await import("sharp");
  await sharp(png, { raw: { width: bake.width, height: bake.height, channels: 3 } }).flip().resize(1024).png().toFile(process.argv[3]);
}

