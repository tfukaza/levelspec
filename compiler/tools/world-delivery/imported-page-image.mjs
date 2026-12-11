import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";

export const border = 8;
const block = 256;

function wrapped(value, size, mode) {
  if (mode === 33071) return Math.min(size - 1, Math.max(0, value));
  const period = mode === 33648 ? size * 2 : size;
  const i = (value % period + period) % period;
  return i < size ? i : period - i - 1;
}

function runs(origin, count, size, mode) {
  const groups = [];
  for (let at = 0; at < count; at++) {
    const source = wrapped(origin + at, size, mode), last = groups.at(-1);
    const delta = last && source - (last.source + (last.length - 1) * last.step);
    if (last && Math.floor(last.source / block) === Math.floor(source / block)
        && Math.abs(delta) <= 1 && (last.length === 1 || delta === last.step)) {
      last.step = delta; last.length++;
    } else groups.push({ at, source, step: 1, length: 1 });
  }
  return groups;
}

/** Decode each source once into lossless disk-backed blocks. Cropping holds
 * only the blocks that contribute source texels to the current page. */
export async function openPageImage(bytes, metadata) {
  const directory = await mkdtemp(join(tmpdir(), "superspec-page-image-"));
  const close = () => rm(directory, { recursive: true, force: true });
  try {
    await sharp(bytes, { ignoreIcc: true, sequentialRead: true })
      .toColourspace("srgb").ensureAlpha().png({ compressionLevel: 1 })
      .tile({ size: block, depth: "one", overlap: 0 }).toFile(join(directory, "source.dz"));
    return {
      close,
      async crop(x, y, width, height, sampler, padX = border, padY = border) {
        const columns = width + 2 * padX, rows = height + 2 * padY;
        const pixels = Buffer.alloc(columns * rows * 4);
        const across = runs(x - padX, columns, metadata.width, sampler.wrapS ?? 10497);
        const down = runs(y - padY, rows, metadata.height, sampler.wrapT ?? 10497);
        const blocks = new Map();
        for (const v of down) for (const u of across) {
          const tileX = Math.floor(u.source / block), tileY = Math.floor(v.source / block);
          const key = tileX + "_" + tileY, left = tileX * block, top = tileY * block;
          if (!blocks.has(key)) {
            const bytes = await readFile(join(directory, "source_files", "0", key + ".png"));
            blocks.set(key, await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true }));
          }
          const { data: region, info } = blocks.get(key), width = info.width;
          for (let row = 0; row < v.length; row++) {
            const sy = v.source - top + row * v.step, out = 4 * ((row + v.at) * columns + u.at);
            if (u.step === 1) {
              const first = 4 * (width * sy + u.source - left);
              region.copy(pixels, out, first, first + 4 * u.length);
            } else {
              for (let col = 0; col < u.length; col++) {
                const i = 4 * (sy * width + u.source - left + u.step * col);
                region.copy(pixels, out + 4 * col, i, i + 4);
              }
            }
          }
        }
        const result = sharp(pixels, { raw: { width: columns, height: rows, channels: 4 } });
        if (!metadata.hasAlpha) result.removeAlpha();
        return result.png().toBuffer();
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
