// The diffuse albedo a staged triangle carries into `superspec bake --stage`, as the engine
// reads it from a compiled scene: base color × vertex color × texture × (1 − metalness), a
// metal reflecting no diffuse light. Textures are sampled from a square sRGB donor image.

/** sRGB to linear. */
export const linear = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;

/** The centroids of a triangle's four equal-area subtriangles, as barycentric weights. */
const FACE = [[2 / 3, 1 / 6, 1 / 6], [1 / 6, 2 / 3, 1 / 6], [1 / 6, 1 / 6, 2 / 3], [1 / 3, 1 / 3, 1 / 3]];

/**
 * A donor texel's sRGB channels (0 to 1) at `uv`, through `KHR_texture_transform`, wrapping;
 * undefined without an image or coordinates.
 */
export function texel(pixels, size, uv, transform) {
  if (!pixels || !uv) return undefined;
  const { offset = [0, 0], scale = [1, 1], rotation = 0 } = transform ?? {};
  const [u, v] = uv.map((value, i) => value * scale[i]);
  const c = Math.cos(rotation), s = Math.sin(rotation);
  const [x, y] = [offset[0] + c * u - s * v, offset[1] + s * u + c * v]
    .map(value => Math.min(size - 1, Math.floor((value - Math.floor(value)) * size)));
  const at = (y * size + x) * 3;
  return [pixels[at] / 255, pixels[at + 1] / 255, pixels[at + 2] / 255];
}

/**
 * The mean albedo of triangle `corners` over its four sample points, clamped to [0, 1].
 * `factor` is the material's linear base color and `metalness` its metallic factor. Each
 * attribute is `{ data, width }`, read per corner: `color` (vertex colors), `uv` and `metalUv`
 * with `pigment` and `metal` (`{ pixels, size, transform }`, the metal's blue channel).
 */
export function faceAlbedo(corners, { factor, metalness = 0, color, uv, pigment, metalUv, metal }) {
  const result = [0, 0, 0];
  for (const weights of FACE) {
    const at = ({ data, width }, channel) => corners.reduce((sum, corner, i) => sum + weights[i] * data[corner * width + channel], 0);
    const coords = attribute => attribute?.data.length ? [at(attribute, 0), at(attribute, 1)] : undefined;
    const base = texel(pigment?.pixels, pigment?.size, coords(uv), pigment?.transform);
    const metallic = (texel(metal?.pixels, metal?.size, coords(metalUv), metal?.transform)?.[2] ?? 1) * metalness;
    for (let k = 0; k < 3; k++) {
      const vertex = color?.data.length ? at(color, k) : 1;
      result[k] += 0.25 * factor[k] * vertex * (base ? linear(base[k]) : 1) * (1 - metallic);
    }
  }
  return result.map(value => Math.min(1, Math.max(0, value)));
}

const unit = value => Math.min(1, Math.max(0, value));

/** Split a staged triangle's diffuse response using the resolved MaterialSpec arguments. */
export function faceTransmission(corners, uv, transform, diffuse, args) {
  const { offset = [0, 0], scale = [1, 1], rotation = 0 } = transform ?? {};
  const c = Math.cos(rotation), s = Math.sin(rotation);
  const reflection = [0, 0, 0], transmission = [0, 0, 0];
  for (const weights of FACE) {
    const [u, v] = uv ? [0, 1].map(axis => scale[axis] * corners.reduce((sum, index, i) => sum + weights[i] * uv.value(index, axis), 0)) : [0, 0];
    const x = offset[0] + c * u - s * v, y = offset[1] + s * u + c * v;
    const argument = name => {
      const input = args[name];
      if (!input || "value" in input) return unit(input?.value ?? 1);
      const { width, height, rgba } = input.image;
      const coord = (index, size, wrap) => {
        if (wrap === 33071) return Math.min(size - 1, Math.max(0, index));
        const span = wrap === 33648 ? size * 2 : size;
        const wrapped = ((index % span) + span) % span;
        return wrapped < size ? wrapped : span - 1 - wrapped;
      };
      const px = x * width - 0.5, py = y * height - 0.5;
      const ix = Math.floor(px), iy = Math.floor(py);
      const dx = px - ix, dy = py - iy;
      const sample = (i, j) => rgba[4 * (coord(j, height, input.wrapT) * width + coord(i, width, input.wrapS)) + input.channel] / 255;
      const a = sample(ix, iy) * (1 - dx) + sample(ix + 1, iy) * dx;
      const b = sample(ix, iy + 1) * (1 - dx) + sample(ix + 1, iy + 1) * dx;
      return unit((a * (1 - dy) + b * dy) * input.scale + input.offset);
    };
    const share = argument("strength") * argument("mask");
    for (const [channel, name] of ["color.x", "color.y", "color.z"].entries()) {
      reflection[channel] += 0.25 * diffuse[channel] * (1 - share);
      transmission[channel] += 0.25 * diffuse[channel] * share * argument(name);
    }
  }
  return { reflection, transmission };
}
