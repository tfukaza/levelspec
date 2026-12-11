/** The existing staggered stone paving on walkable faces, repeated every 3.2 metres. */
import { fileURLToPath } from "node:url";

const N = 2048;
export const pavingRepeat = 3.2;
export const pavingCourses = 8;
const clamp = (x) => Math.max(0, Math.min(1, x));
function noise(x, y) {
  const u = ((x % 1024) + 1024) % 1024,
    v = ((y % 1024) + 1024) % 1024;
  const n = Math.sin(u * 127.1 + v * 311.7 + 19.3) * 43758.5453;
  return n - Math.floor(n);
}
function field(u, v, n, m) {
  const x = u * n,
    y = v * m,
    i = Math.floor(x),
    j = Math.floor(y);
  let a = x - i,
    b = y - j;
  a = a * a * (3 - 2 * a);
  b = b * b * (3 - 2 * b);
  const h = (dx, dy) => noise((i + dx + n) % n, (j + dy + m) % m);
  return (1 - b) * ((1 - a) * h(0, 0) + a * h(1, 0)) + b * ((1 - a) * h(0, 1) + a * h(1, 1));
}
export async function pavingTexture(doc, sharp) {
  const stone = await sharp(
    fileURLToPath(new URL("../../../../materialspec/assets/images/concrete-shared.png", import.meta.url)),
  )
    .resize(N, N)
    .removeAlpha()
    .raw()
    .toBuffer();
  const rgb = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const u = x / N,
        v = y / N,
        i = (y * N + x) * 3;
      const n = field(u, v, 22, 16),
        patch = field(u, v, 5, 6),
        grain = (stone[i] / 255 - 0.5) * 0.4 + (n - 0.5) * 0.08;
      const row = Math.floor(v * pavingCourses),
        xx = u * 4 + (row % 2) * 0.5,
        yy = v * pavingCourses;
      const d = Math.min(Math.abs(xx - Math.round(xx)), Math.abs(yy - Math.round(yy)) * 0.5);
      const seam = clamp(1 - d * 115 + (0.5 - n) * 0.9),
        shoulder = clamp(1 - d * 33);
      const slab = noise(Math.floor(xx) % 4, row % pavingCourses);
      // Dry cast slabs vary chiefly at the scale of sand and chips. Keep course
      // joints legible without a second, broad dark shape competing with them.
      const chips = field(u, v, 105, 91);
      const shade =
        0.565 +
        grain +
        // Keep the original aggregate spacing. Finer grit fills the additional texels.
        0.085 * (field(u, v, 768, 768) - 0.5) +
        0.025 * (noise(x, y) - 0.5) +
        0.09 * (chips - 0.5) +
        0.035 * (patch - 0.5) +
        0.065 * (slab - 0.5) -
        0.21 * seam -
        0.045 * shoulder;
      const colors = [1, 0.965, 0.92];
      for (let c = 0; c < 3; c++) rgb[i + c] = Math.round(255 * clamp(shade * colors[c]));
    }
  return doc
    .createTexture("Laid stone paving")
    .setMimeType("image/jpeg")
    .setImage(
      await sharp(rgb, { raw: { width: N, height: N, channels: 3 } })
        .jpeg({ quality: 95 })
        .toBuffer(),
    );
}

/** Shared arcade flagstone, with finer grain in color and shallow relief at the joints. */
export async function arcadePavingTexture(doc, sharp) {
  const size = 1024, reliefSize = 512;
  const stone = await sharp(
    fileURLToPath(new URL("../../../../materialspec/assets/images/concrete-shared.png", import.meta.url)),
  ).resize(size, size).removeAlpha().raw().toBuffer();
  const color = Buffer.alloc(size * size * 3);
  const properties = Buffer.alloc(reliefSize * reliefSize * 3);
  const normals = Buffer.alloc(properties.length);

  function flags(u, v) {
    const course = v * pavingCourses, row = Math.floor(course);
    const along = u * 4 + (row % 2) * 0.5;
    const stone = noise(Math.floor(along) % 4, row % pavingCourses);
    const edge = Math.min(Math.abs(along - Math.round(along)) * 0.8, Math.abs(course - Math.round(course)) * 0.4);
    const grit = field(u, v, 120, 110);
    // A few widened joints have an irregular exposed shoulder. The whole
    // flag's value and polish stay close to their neighbors.
    const wear = clamp((field(u, v, 51, 48) - 0.73) * 6);
    const seam = clamp(1 - edge / (0.008 + 0.004 * grit + 0.003 * wear));
    const chipped = clamp(1 - edge / 0.027) * (1 - seam) * wear;
    return { stone, grit, seam, chipped };
  }

  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = x / size, v = y / size, i = (y * size + x) * 3;
      const flag = flags(u, v);
      const grain = (stone[i] / 255 - 0.5) * 0.088 + (flag.grit - 0.5) * 0.026;
      const speckle = 0.021 * (field(u, v, 413, 411) - 0.5);
      const shade = 0.635 + grain + speckle + 0.039 * (flag.stone - 0.5) - 0.143 * flag.seam
        + flag.chipped * (0.037 - 0.010 * flag.grit);
      const warmth = flag.stone - 0.5;
      color[i] = Math.round(255 * clamp(shade * (1.014 + 0.015 * warmth)));
      color[i + 1] = Math.round(255 * clamp(shade * 0.992));
      color[i + 2] = Math.round(255 * clamp(shade * (0.955 - 0.022 * warmth)));
    }

  const step = 1 / reliefSize;
  const height = (u, v) => {
    const f = flags((u + 1) % 1, (v + 1) % 1);
    return 0.00013 * f.grit - 0.00125 * f.seam - 0.00049 * f.chipped;
  };
  for (let y = 0; y < reliefSize; y++)
    for (let x = 0; x < reliefSize; x++) {
      const u = x * step, v = y * step, i = (y * reliefSize + x) * 3;
      const f = flags(u, v);
      properties[i] = 255;
      properties[i + 1] = Math.round(255 * clamp(0.84 + 0.045 * (f.stone - 0.5) + 0.09 * f.seam + 0.073 * f.chipped));
      properties[i + 2] = 0;

      const spacing = 2 * step * pavingRepeat;
      const nx = (height(u - step, v) - height(u + step, v)) / spacing;
      const ny = (height(u, v - step) - height(u, v + step)) / spacing;
      const length = Math.hypot(nx, ny, 1);
      normals[i] = Math.round(127.5 * (1 + nx / length));
      normals[i + 1] = Math.round(127.5 * (1 + ny / length));
      normals[i + 2] = Math.round(127.5 * (1 + 1 / length));
    }
  async function texture(name, data, dimension, quality) {
    const image = await sharp(data, { raw: { width: dimension, height: dimension, channels: 3 } })
      .jpeg({ quality, chromaSubsampling: "4:4:4" }).toBuffer();
    return doc.createTexture(name).setMimeType("image/jpeg").setImage(image);
  }
  return {
    color: await texture("Arcade flagstone color", color, size, 93),
    normal: await texture("Arcade flagstone joints", normals, reliefSize, 92),
    properties: await texture("Arcade flagstone roughness", properties, reliefSize, 92),
  };
}
