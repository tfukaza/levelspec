/** Generate the two authored undergrowth maps. Pass an output directory for review. */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { findMaterialsCli, runMaterials } from "../../../../../../../tools/delivery/materials-cli.mjs";

const [output] = process.argv.slice(2);
if (!output || process.argv.length !== 3) throw Error("Supply the undergrowth map output directory.");
const materials = await findMaterialsCli(process.env.SUPERSPEC_MATERIALS, ["leaf-card"]);
if (!materials) throw Error("Build superspec-materials in release mode or set SUPERSPEC_MATERIALS to the installed executable.");

const cell = 128,
  width = cell * 2,
  height = cell * 2;
const pigment = new PNG({ width, height }),
  normals = new PNG({ width, height });
for (let tile = 0; tile < 4; tile++) {
  if (tile >= 2) {
    // A broad crevice weed leaf, tapered into an attached petiole. Opposite
    // scalloped lobes and a softer rounder sister leaf break up the rosette.
    for (let y = 0; y < cell; y++)
      for (let x = 0; x < cell; x++) {
        const v = (y + 0.5) / cell,
          u = (x + 0.5) / cell;
        const t = Math.max(0, Math.min(1, (v - 0.025) / 0.95));
        const centre = 0.49 + 0.045 * Math.sin(Math.PI * t) * (tile === 2 ? 1 : -1);
        const side = u < centre ? -1 : 1;
        const skew = 0.14 * side + 0.46;
        const lobe = 0.5 - 0.5 * Math.cos(2 * Math.PI * (4.7 * t + skew));
        const tooth = (tile === 2 ? 0.52 : 0.26) * Math.pow(lobe, 2.2) * Math.sin(Math.PI * t);
        const leafWidth =
          (0.034 * (1 - t) + 0.39 * Math.pow(Math.sin(Math.PI * Math.pow(t, 1.05)), 0.84)) * (1 - tooth);
        const lateral = (u - centre) / Math.max(0.013, leafWidth);
        const distance = Math.min(leafWidth - Math.abs(u - centre), v - 0.018, 0.988 - v);
        const ramp = Math.max(0, Math.min(1, 0.5 + (distance * cell) / 2.9));
        const alpha = ramp * ramp * (3 - 2 * ramp);
        const ink =
          0.84 +
          0.13 * t +
          0.07 * Math.sin(2 * Math.PI * (0.75 * t + 0.14 * lateral)) -
          0.07 * lobe * Math.min(1, Math.abs(lateral));
        const o = 4 * ((Math.floor(tile / 2) * cell + cell - 1 - y) * width + (tile % 2) * cell + x);
        pigment.data.set(
          [Math.round(142 * ink), Math.round(151 * ink), Math.round(112 * ink), Math.round(255 * alpha)],
          o,
        );
        const nx = Math.max(-0.7, Math.min(0.7, 0.7 * lateral + 0.08 * Math.sin(22 * t + tile)));
        const ny = 0.19 * Math.sin(Math.PI * (t - 0.2)) + 0.08 * lobe;
        normals.data.set(
          [nx, -ny, Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny))]
            .map((n) => Math.round(127.5 * (1 + n)))
            .concat(255),
          o,
        );
      }
    continue;
  }
  const card = {
    size: cell,
    seed: [27, 103][tile],
    shape: tile ? "lopsided" : "round",
    leaf: 0.095,
    density: 1.45,
    round: 0.48,
    width: 0.68,
    offshoots: 0,
  };
  const fields = await runMaterials(materials, ["leaf-card", "relief"], Buffer.from(JSON.stringify({ card, radii: [1, 2] })));
  const stride = 5 * 4, planeBytes = cell * cell * stride;
  if (fields.byteLength !== planeBytes * 2) throw Error("Native weed relief dimensions do not match the requested card.");
  for (let y = 0; y < cell; y++)
    for (let x = 0; x < cell; x++) {
      const i = y * cell + x;
      const o = 4 * (((tile >> 1) * cell + cell - 1 - y) * width + (tile % 2) * cell + x);
      // Feather alpha across nearby leaf tips; retain the relief and pigment inside.
      let coverage = 0,
        weights = 0;
      for (let k = -3; k <= 3; k++)
        for (let j = -3; j <= 3; j++) {
          const weight = Math.exp(-(k * k + j * j) / 5.5);
          const xx = x + k,
            yy = y + j;
          if (xx >= 0 && yy >= 0 && xx < cell && yy < cell)
            coverage += fields.readFloatLE(planeBytes + (yy * cell + xx) * stride) * weight;
          weights += weight;
        }
      // A wash behind the smaller leaf strokes keeps the core continuous.
      // The last few leaf tips alone define the feathered perimeter.
      const px = (x + 0.5) / cell - 0.5,
        py = (y + 0.5) / cell - 0.48;
      const angle = Math.atan2(py, px);
      const radius = Math.hypot(px / 0.36, py / 0.38) * (1 + 0.05 * Math.sin(3 * angle + tile));
      const t = Math.min(1, Math.max(0, (1.1 - radius) / 0.42));
      const wash = 0.88 * t * t * (3 - 2 * t);
      const stroke = Math.min(1, coverage / weights);
      const alpha = wash + (1 - wash) * stroke;
      const point = i * stride;
      const leaf = fields.readFloatLE(point) ? Math.min(1, fields.readFloatLE(point + 4)) : 0.77;
      const hue = fields.readFloatLE(point + 8) || 0.5;
      const ink = 0.76 + 0.3 * leaf;
      pigment.data.set(
        [
          Math.round((128 + 24 * hue) * ink),
          Math.round((142 + 13 * hue) * ink),
          Math.round((117 - 13 * hue) * ink),
          Math.round(255 * alpha),
        ],
        o,
      );
      // +Y in the brush is up the card. glTF's authored V and bitangent run down.
      const nx = fields.readFloatLE(point + 12) * 0.88,
        ny = -fields.readFloatLE(point + 16) * 0.88;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
      normals.data.set([nx, ny, nz].map((v) => Math.round(127.5 * (1 + v))).concat(255), o);
    }
}

await mkdir(output, { recursive: true });
await writeFile(join(output, "foliage-undergrowth.pigment.png"), PNG.sync.write(pigment));
await writeFile(join(output, "foliage-undergrowth.normal.png"), PNG.sync.write(normals));
