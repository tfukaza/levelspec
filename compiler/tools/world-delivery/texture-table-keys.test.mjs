import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { textureTableKeys } from "./texture-table-keys.mjs";

const ktx2 = (width, height, format, levels) => {
  const bytes = Buffer.alloc(80);
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  bytes.writeUInt32LE(format, 12);
  bytes.writeUInt32LE(width, 20);
  bytes.writeUInt32LE(height, 24);
  bytes.writeUInt32LE(levels, 40);
  return bytes;
};
const png = (width, height) => sharp({ create: { width, height, channels: 4, background: "#808080" } }).png().toBuffer();

test("textures share a table key only where their delivered size and format agree", async () => {
  const images = [ktx2(256, 256, 145, 9), ktx2(256, 256, 145, 9), ktx2(128, 128, 145, 8), await png(64, 64), await png(64, 64)];
  const document = { images: images.map((_, i) => ({ mimeType: i < 3 ? "image/ktx2" : "image/png" })),
    textures: images.map((_, i) => i < 3 ? { extensions: { KHR_texture_basisu: { source: i } } } : { source: i }) };
  const bytes = async image => images[image];
  const delivered = await textureTableKeys(document, bytes);
  assert.equal(delivered(0), delivered(1), "two KTX2 tiles of one size and format");
  assert.notEqual(delivered(0), delivered(2), "another size");
  assert.notEqual(delivered(3), delivered(4), "other images keep their identity");
  const beforeEncoding = await textureTableKeys(document, bytes, { decode: true });
  assert.equal(beforeEncoding(3), beforeEncoding(4), "before GPU encoding, equal source sizes share a key");
  const unread = await textureTableKeys(document, async () => undefined, { decode: true });
  assert.notEqual(unread(0), unread(1), "an image without bytes keeps its identity");
});
