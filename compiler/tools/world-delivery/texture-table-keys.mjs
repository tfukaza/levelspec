// Table keys for material tables (docs/plans/draw-plan.md): materials of one class share a table only
// where each texture lane has one delivered size and format, so the runtime can stack the lane.
import sharp from "sharp";

/**
 * Each texture's table key. A KTX2 image is keyed by its header's size, format and level count. Another image
 * keeps its identity, unless `decode` is set: a stage that runs before GPU encoding, which keeps every image's
 * resolution, keys it by size and type instead. A key that later differs only makes the runtime draw that table's
 * members by group.
 * @param {object} document glTF JSON
 * @param {(image: number) => Promise<Uint8Array | undefined>} imageBytes
 */
export async function textureTableKeys(document, imageBytes, { decode = false } = {}) {
  const keys = new Map(), byImage = new Map();
  const imageKey = async image => {
    const record = document.images?.[image];
    let key = `image:${image}`;
    const bytes = record && await imageBytes(image);
    if (!bytes) return key;
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (record.mimeType === "image/ktx2" || view.subarray(1, 7).toString("latin1") === "KTX 20")
      return `${view.readUInt32LE(20)}x${view.readUInt32LE(24)}:ktx2/${view.readUInt32LE(12)}/${view.readUInt32LE(40)}`;
    if (!decode) return key;
    try {
      const { width, height, format } = await sharp(bytes).metadata();
      key = `${width}x${height}:${format}`;
    } catch { /* An image sharp cannot read keeps its identity. */ }
    return key;
  };
  for (const [index, texture] of (document.textures ?? []).entries()) {
    const image = texture.source ?? texture.extensions?.KHR_texture_basisu?.source ?? texture.extensions?.EXT_texture_webp?.source;
    if (!byImage.has(image)) byImage.set(image, await imageKey(image));
    keys.set(index, byImage.get(image));
  }
  return texture => keys.get(texture) ?? `texture:${texture}`;
}
