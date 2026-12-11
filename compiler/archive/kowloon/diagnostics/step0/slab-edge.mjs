// node slab-edge.mjs DIR: the edge light's peak along the courtyard's upper-right slab edge, per renderer.
import sharp from "sharp";
const dir = process.argv[2];
const load = async name => { const { data, info } = await sharp(`${dir}/${name}`).removeAlpha().raw().toBuffer({ resolveWithObject: true }); return { data, w: info.width }; };
const lum = (im, x, y) => { const k = (y * im.w + x) * 3; return .2126 * im.data[k] + .7152 * im.data[k + 1] + .0722 * im.data[k + 2]; };
for (const [name, onFile, offFile] of [["webgl", "edgeon-webgl.png", "edgezero-webgl.png"], ["webgpu", "edgeon-webgpu.png", "edgeoff-webgpu.png"]]) {
  const [on, off] = await Promise.all([load(onFile), load(offFile)]);
  let sum = 0, count = 0, hits = 0;
  for (let x = 800; x < 1200; x += 4) {
    const center = Math.round(290 - (x - 780) * 90 / 420);
    let peak = 0;
    for (let y = center - 14; y <= center + 14; y++) peak = Math.max(peak, lum(on, x, y) - lum(off, x, y));
    sum += peak; count++; if (peak > 3) hits++;
  }
  console.log(name, "slab edge: mean peak", (sum / count).toFixed(1), "columns lit", `${hits}/${count}`);
}
