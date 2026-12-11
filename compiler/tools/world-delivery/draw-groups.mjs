// Executes a published scene's draw plan (docs/plans/draw-plan.md) in place: each merged group
// becomes one node and one primitive, each instanced group one node per shared mesh, and the
// geometry they replace leaves the pack.
// Every graphics tier passes through this stage, so a tier never ships the source draws of a
// group the compiler planned.
//
//   node tools/world-delivery/draw-groups.mjs scene.glb
import { annotateBuildingGroups } from "../../../tools/asset-pack/building-groups.mjs";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { drawPlanOf } from "../delivery/draw-plan.mjs";
import { mergeDrawGroups } from "../delivery/draw-plan-merge.mjs";
import { textureTableKeys } from "./texture-table-keys.mjs";
import { renameForPublication, writeImmutable } from "../delivery/immutable-file.mjs";
import { cityCompanionUris, entryBytes, localPath, readCityEntry } from "./city-data-textures.mjs";
import { readDecodedGeometryView } from "./geometry-reader.mjs";

const STUB_BYTES = 64, BIN = 0x004e4942;

/** Cut byte ranges nothing references out of each buffer and shift what remains. A range stays
 * when any retained view or compressed payload overlaps it. Returns the embedded chunk. */
async function dropRanges(json, tail, directory, released, store) {
  const physical = view => view.extensions?.EXT_meshopt_compression ?? view;
  const byBuffer = new Map();
  for (const index of released) {
    const ref = physical(json.bufferViews[index]);
    if (!byBuffer.has(ref.buffer)) byBuffer.set(ref.buffer, []);
    byBuffer.get(ref.buffer).push([ref.byteOffset ?? 0, (ref.byteOffset ?? 0) + ref.byteLength]);
  }
  const retained = new Map();
  json.bufferViews.forEach((view, index) => {
    if (released.has(index)) return;
    for (const ref of [view, view.extensions?.EXT_meshopt_compression]) if (ref && byBuffer.has(ref.buffer)) {
      if (!retained.has(ref.buffer)) retained.set(ref.buffer, []);
      retained.get(ref.buffer).push(ref);
    }
  });
  for (const [bufferIndex, ranges] of byBuffer) {
    const buffer = json.buffers[bufferIndex], embedded = !buffer.uri;
    if (buffer.extensions || buffer.uri?.startsWith("data:")
      || embedded && (bufferIndex !== 0 || tail.length < 8 || tail.readUInt32LE(4) !== BIN)) continue;
    const kept = (retained.get(bufferIndex) ?? []).map(ref => [ref.byteOffset ?? 0, (ref.byteOffset ?? 0) + ref.byteLength])
      .sort(([a], [b]) => a - b);
    const reach = [];
    for (const [, high] of kept) reach.push(Math.max(high, reach.at(-1) ?? 0));
    const overlapsKept = (from, to) => {
      let low = 0, high = kept.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (kept[middle][0] < to) low = middle + 1; else high = middle;
      }
      return low > 0 && reach[low - 1] > from;
    };
    // Whole words only, so every retained offset keeps its alignment.
    const cuts = [];
    for (const [begin, end] of ranges.sort(([a], [b]) => a - b)) {
      const from = Math.max(Math.ceil(begin / 4) * 4, cuts.at(-1)?.[1] ?? 0), to = Math.floor(end / 4) * 4;
      if (to > from && !overlapsKept(from, to)) cuts.push([from, to]);
    }
    if (!cuts.length) continue;
    const source = embedded ? tail.subarray(8, 8 + buffer.byteLength) : await readFile(localPath(directory, buffer.uri));
    const chunks = [], removedBefore = [];
    let cursor = 0, removed = 0;
    for (const [from, to] of cuts) {
      chunks.push(source.subarray(cursor, from));
      removedBefore.push(removed);
      removed += to - from;
      cursor = to;
    }
    chunks.push(source.subarray(cursor));
    const bytes = Buffer.concat(chunks);
    for (const ref of retained.get(bufferIndex) ?? []) {
      const offset = ref.byteOffset ?? 0;
      let low = 0, high = cuts.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (cuts[middle][1] <= offset) low = middle + 1; else high = middle;
      }
      const shift = low === cuts.length ? removed : removedBefore[low];
      if (shift) ref.byteOffset = offset - shift;
    }
    buffer.byteLength = bytes.length;
    if (embedded) {
      const aligned = Math.ceil(bytes.length / 4) * 4;
      tail = Buffer.concat([Buffer.alloc(8), bytes, Buffer.alloc(aligned - bytes.length), tail.subarray(8 + tail.readUInt32LE(0))]);
      tail.writeUInt32LE(aligned, 0);
      tail.writeUInt32LE(BIN, 4);
    } else buffer.uri = await store(bytes);
  }
  return tail;
}

/**
 * Execute the plan of the published entry at `path`. Merged geometry is stored beside the entry
 * under `draw-groups/`, named by content. Running it again on its own output changes nothing.
 * Groups of one material structure join into material tables unless `materialTables` is false (a tier's opt-out).
 */
export async function publishDrawGroups(path, { materialTables = true } = {}) {
  const original = await readFile(path), { json, tail, compactProvenance } = readCityEntry(original);
  const scene = json.scenes[json.scene ?? 0], directory = dirname(path);
  if (scene.extras?.worldSpecDrawGroups) return { existing: true, additionalBytes: 0 };
  const plan = drawPlanOf(json);
  if (!plan) return { planned: false, additionalBytes: 0 };
  const beforeFiles = cityCompanionUris(json), files = new Map();
  const store = async bytes => {
    const uri = "draw-groups/" + createHash("sha256").update(bytes).digest("hex") + ".bin";
    await writeImmutable(join(directory, uri), bytes);
    files.set(uri, bytes.length);
    return uri;
  };
  // Merged streams share one new buffer. Its first bytes stand in for every released view, so
  // view and accessor indices that other records hold stay valid.
  const merged = json.buffers.push({ byteLength: 0 }) - 1, chunks = [Buffer.alloc(STUB_BYTES)], added = new Map();
  let length = STUB_BYTES;
  const add = (bytes, view) => {
    const index = json.bufferViews.push({ buffer: merged, byteOffset: length, byteLength: bytes.length, ...view }) - 1;
    const padding = (4 - bytes.length % 4) % 4;
    chunks.push(bytes, Buffer.alloc(padding));
    length += bytes.length + padding;
    added.set(index, bytes);
    return index;
  };
  const recent = new Map();
  const read = index => {
    if (added.has(index)) return added.get(index);
    if (!recent.has(index)) {
      if (recent.size >= 48) recent.delete(recent.keys().next().value);
      recent.set(index, readDecodedGeometryView(json, tail, directory, index));
    }
    return recent.get(index);
  };
  // This stage runs before GPU encoding, which keeps each image's resolution, so lanes key by source size.
  const tables = materialTables ? { textureKey: await textureTableKeys(json, async image => {
    const record = json.images?.[image];
    if (record?.uri !== undefined) return readFile(localPath(directory, record.uri)).catch(() => undefined);
    return record?.bufferView === undefined ? undefined : readDecodedGeometryView(json, tail, directory, record.bufferView);
  }, { decode: true }) } : undefined;
  const report = await mergeDrawGroups(json, read, add, { prune: true, materialTables: tables });
  let compact = tail;
  if (report.groups) {
    const released = new Set(report.releasedViews);
    compact = await dropRanges(json, tail, directory, released, store);
    for (const index of released) {
      const view = json.bufferViews[index];
      for (const key of ["byteStride", "extensions", "target"]) delete view[key];
      Object.assign(view, { buffer: merged, byteOffset: 0, byteLength: STUB_BYTES });
    }
    for (const accessor of json.accessors) if (released.has(accessor.bufferView)) {
      delete accessor.min;
      delete accessor.max;
      Object.assign(accessor, { byteOffset: 0, count: 1 });
    }
    Object.assign(json.buffers[merged], { uri: await store(Buffer.concat(chunks)), byteLength: length });
  } else json.buffers.pop();
  annotateBuildingGroups(json);
  const output = entryBytes(json, compact, { compactProvenance });
  const afterFiles = cityCompanionUris(json);
  let additionalBytes = output.length - original.length;
  for (const [uri, size] of files) if (!beforeFiles.has(uri) && afterFiles.has(uri)) additionalBytes += size;
  for (const uri of beforeFiles) if (!afterFiles.has(uri)) additionalBytes -= (await stat(localPath(directory, uri))).size;
  const staged = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(staged, output, { flag: "wx" });
    await renameForPublication(staged, path);
  } finally { await rm(staged, { force: true }); }
  const { summary } = plan;
  return { planned: true, sourceDraws: summary.sourceDraws, plannedDraws: summary.plannedDraws,
    materialClassDraws: summary.materialClassDraws, groups: report.groups, mergedNodes: report.mergedNodes,
    instancedNodes: report.instancedNodes, mergedDraws: report.sourceDraws, kept: report.kept, additionalBytes };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [path] = process.argv.slice(2);
  if (!path) throw new Error("Usage: node tools/world-delivery/draw-groups.mjs scene.glb");
  console.log(JSON.stringify(await publishDrawGroups(path)));
}
