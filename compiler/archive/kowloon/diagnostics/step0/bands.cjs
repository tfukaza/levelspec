const sharp = require("sharp");
(async () => {
  const dir = process.argv[2];
  for (const n of process.argv.slice(3)) {
    const { data, info } = await sharp(`${dir}/${n}.png`).raw().toBuffer({ resolveWithObject: true });
    // Mean luma of the shaded floor band (rows 1000-1150) and the soffit band (rows 0-180).
    const band = (y0, y1) => { let s = 0, c = 0; for (let y = y0; y < y1; y++) for (let x = 0; x < info.width; x++) { const i = (y * info.width + x) * info.channels; s += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; c++; } return (s / c).toFixed(1); };
    console.log(n.padEnd(52), "floor", band(1000, 1150), "soffit", band(0, 180));
  }
})();
