import { PNG } from "pngjs";

/** A version 1 lawn companion for the ordinary Test Scene delivery. Its
 * three brush layers cover one unobstructed section of the slab. */
export function paintedLawnFixture(gltf) {
  const atlas = new PNG({ width: 512, height: 768 });
  for (let y = 0; y < atlas.height; y++) for (let x = 0; x < atlas.width; x++) {
    const u = (x % 128 + .5) / 128, v = (y % 128 + .5) / 128;
    const mask = Math.max(0, Math.min(1, 10 * (.42 - Math.abs(u - .5))));
    const fade = Math.sin(v * Math.PI) ** .7;
    atlas.data.set([120 + Math.round(85 * v), Math.round(255 * v), 0, Math.round(255 * mask * fade)],
      (y * atlas.width + x) * 4);
  }
  const png = PNG.sync.write(atlas);
  let byteOffset = Math.ceil(png.length / 4) * 4;
  const chunks = [png, Buffer.alloc(byteOffset - png.length)];
  const layers = Array.from({ length: 3 }, (_, layer) => {
    const values = [];
    for (let row = 0; row < 5; row++) for (let col = 0; col < 9; col++) {
      const rank = .03 + .6 * ((row * 31 + col * 11 + layer * 43) % 127) / 126;
      values.push(.65 + col * .125 + .04 * layer, 0, 1.12 + row * .14, 0, 1, 0,
        .27 + .07 * rank, .33 + .11 * rank, .09 + .02 * rank,
        .22 + .03 * layer, .16 + .012 * row, (col + row * 4 + layer) % 24, rank);
    }
    const data = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => data.writeFloatLE(value, 4 * index));
    const slice = { byteOffset, byteLength: data.length };
    byteOffset += data.length;
    chunks.push(data);
    return slice;
  });
  const bytes = Buffer.concat(chunks);
  const buffer = gltf.buffers.push({ uri: "painted-lawn.bin", byteLength: bytes.length }) - 1;
  const { extras } = gltf.scenes[gltf.scene ?? 0];
  extras.paintedLawn = { version: 1, buffer, atlas: { byteOffset: 0, byteLength: png.length },
    beds: [{ layers, placements: [{ position: [0, 0, .008], heading: 0, scale: 1 }] }] };
  return bytes;
}
