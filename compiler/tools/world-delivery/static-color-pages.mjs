import sharp from "sharp";
import { packStaticColorPages as pack } from "superspec/tools/publication/color-sheets.mjs";

const raster = {
  info: bytes => sharp(bytes).metadata(),
  rgba: (bytes,width,height) => sharp(bytes).resize({width,height,fit:"fill"}).toColourspace("srgb").ensureAlpha().raw().toBuffer(),
  encode: async (pixels,width,height) => ({mimeType:"image/webp",bytes:await sharp(pixels,{raw:{width,height,channels:4}}).removeAlpha().webp({lossless:true,effort:1}).toBuffer()}),
};
export function packStaticColorPages(json,options) { return pack(json,{...options,raster}); }
