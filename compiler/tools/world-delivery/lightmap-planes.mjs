// Lossless compression of published lightmap planes. The baker stores its raw planes compressed; this
// brings a tier from an older compiler or bake cache to the same form before it is delivered.
import { createHash } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const JSON_CHUNK = 0x4e4f534a, MAGIC = 0x46546c67;
const lightmapPages = json => (json.scenes ?? []).flatMap(scene => scene.extras?.superspec?.lighting?.lightmapPages ?? []);
// Block-compressed HDR luminance already has its GPU encoding.
const rawPlanes = page => [page.transportFormat === "uastc-hdr-luma-chroma" ? undefined : page.transport, page.chroma, page.sky, page.shadow]
  .filter(view => view !== undefined);

/**
 * Compresses every unencoded lightmap page of the tier at `directory`, whose pages each own one external
 * buffer. Rewrites `scene.glb` and replaces the page buffers; files that are hard links are replaced, not
 * written through. Returns the pages changed and the bytes saved.
 */
export async function compressLightmapPlanes(directory) {
  const entry = join(directory, "scene.glb"), file = await readFile(entry);
  if (file.readUInt32LE(0) !== MAGIC || file.readUInt32LE(16) !== JSON_CHUNK) throw Error("Expected a binary glTF scene.");
  const length = file.readUInt32LE(12), json = JSON.parse(file.subarray(20, 20 + length).toString("utf8"));
  const pages = lightmapPages(json).filter(page => !page.encoding);
  if (!pages.length) return { pages: 0, savedBytes: 0 };
  const users = new Map();
  json.bufferViews.forEach((view, id) => users.set(view.buffer ?? 0, [...users.get(view.buffer ?? 0) ?? [], id]));
  const replaced = new Set(), written = new Set();
  let savedBytes = 0;
  for (const page of pages) {
    const planes = new Set(rawPlanes(page));
    const [index, ...others] = new Set([...planes].map(view => json.bufferViews[view].buffer ?? 0));
    const buffer = json.buffers[index];
    if (others.length || !buffer?.uri || replaced.has(buffer.uri) || /[\/:]/.test(buffer.uri))
      throw Error(`Lightmap page ${page.id} does not own one companion buffer.`);
    const source = await readFile(join(directory, buffer.uri)), parts = [];
    let offset = 0;
    for (const id of users.get(index).toSorted((a, b) => (json.bufferViews[a].byteOffset ?? 0) - (json.bufferViews[b].byteOffset ?? 0))) {
      const view = json.bufferViews[id], start = view.byteOffset ?? 0;
      if (view.byteStride !== undefined) throw Error("A lightmap buffer holds strided data.");
      const original = source.subarray(start, start + view.byteLength);
      const bytes = planes.has(id) ? gzipSync(original, { level: 9 }) : original;
      const aligned = (offset + 3) & ~3;
      if (aligned > offset) parts.push(Buffer.alloc(aligned - offset));
      parts.push(bytes);
      view.byteOffset = aligned;
      view.byteLength = bytes.length;
      offset = aligned + bytes.length;
    }
    const packed = Buffer.concat(parts);
    replaced.add(buffer.uri);
    savedBytes += source.length - packed.length;
    buffer.uri = `lightmap-${createHash("sha256").update(packed).digest("hex")}.bin`;
    buffer.byteLength = packed.length;
    if (!written.has(buffer.uri)) await writeFile(join(directory, buffer.uri), packed, { flag: "wx" }).catch(error => { if (error.code !== "EEXIST") throw error; });
    written.add(buffer.uri);
    page.encoding = "gzip";
  }
  let text = Buffer.from(JSON.stringify(json), "utf8");
  if (text.length % 4) text = Buffer.concat([text, Buffer.alloc(4 - text.length % 4, 0x20)]);
  const header = Buffer.alloc(20), rest = file.subarray(20 + length);
  header.writeUInt32LE(MAGIC, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(20 + text.length + rest.length, 8);
  header.writeUInt32LE(text.length, 12); header.writeUInt32LE(JSON_CHUNK, 16);
  savedBytes += length - text.length;
  // Unlink first: the staged files may be hard links to the bake cache.
  await rm(entry);
  await writeFile(entry, Buffer.concat([header, text, rest]));
  for (const uri of replaced) if (!written.has(uri)) await rm(join(directory, uri));
  return { pages: pages.length, savedBytes };
}

/** Warnings for a baked tier whose lightmap stopped at its sample cap before reaching its error target. */
export function lightmapConvergenceWarning(report) {
  const pages = report?.lightmapPages;
  if (!Array.isArray(pages)) return;
  let valid = 0, capped = 0;
  for (const page of pages) { valid += page.validTexels ?? 0; capped += page.cappedTexels ?? 0; }
  if (!valid || !capped || !pages.some(page => page.status === "preview")) return;
  const { maxSamples, targetError } = report.settings ?? {};
  return `lightmap is a preview: ${(100 * capped / valid).toFixed(0)}% of lit texels stopped at the sample cap`
    + (maxSamples ? ` of ${maxSamples}` : "") + (targetError ? ` before reaching the ${targetError} error target` : "") + ". Raise maxSamples for a clean bake.";
}
