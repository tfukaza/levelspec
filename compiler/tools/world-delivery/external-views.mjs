import { readFile } from 'node:fs/promises';
import { localPath } from './city-data-textures.mjs';

// Rebase ordinary views and meshopt payloads together. Keep the original layout
// whenever an unknown extension or overlapping range could also own the bytes.
export async function externalizeBufferViews(json, tail, directory, moved, store, sizes = new Map()) {
  if (!moved.size) return tail;
  const views = json.bufferViews ?? [];
  if (views.some(view => Object.keys(view.extensions ?? {}).some(name => name !== "EXT_meshopt_compression"))) return tail;
  const groups = new Map();
  for (const [index, uri] of moved) {
    const view = views[index], buffer = json.buffers[view.buffer];
    if (!buffer || buffer.extensions || buffer.uri?.startsWith("data:")) continue;
    if (!buffer.uri && (view.buffer !== 0 || tail.length < 8 || tail.readUInt32LE(4) !== 0x004e4942)) continue;
    const group = groups.get(view.buffer) ?? new Map();
    group.set(view, uri);
    groups.set(view.buffer, group);
  }
  for (const [bufferIndex, images] of groups) {
    const buffer = json.buffers[bufferIndex];
    const refs = views.flatMap(view => [view, view.extensions?.EXT_meshopt_compression])
      .filter(ref => ref?.buffer === bufferIndex);
    const ranges = [...images.keys()].map(view => [view.byteOffset ?? 0, view.byteLength])
      .sort(([a], [b]) => a - b);
    const retained = refs.filter(ref => !images.has(ref));
    if (ranges.some(([begin, size], i) => begin + size > buffer.byteLength || i && ranges[i-1][0] + ranges[i-1][1] > begin)) continue;
    const removed = [0];
    for (const [, size] of ranges) removed.push(removed.at(-1) + size - size % 4);
    function before(offset) {
      let low = 0, high = ranges.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (ranges[mid][0] + ranges[mid][1] <= offset) low = mid + 1;
        else high = mid;
      }
      return low;
    }
    if (retained.some(ref => {
      const begin = ref.byteOffset ?? 0, next = ranges[before(begin)];
      return next && next[0] < begin + ref.byteLength;
    })) continue;
    const embedded = !buffer.uri;
    if (retained.length) {
      const source = embedded ? tail.subarray(8, 8 + buffer.byteLength) : await readFile(localPath(directory, buffer.uri));
      if (source.length !== buffer.byteLength) throw Error("Material page source buffer length changed: " + buffer.uri);
      const chunks = [];
      let cursor = 0;
      for (const [begin, size] of ranges) {
        chunks.push(source.subarray(cursor, begin));
        cursor = begin + size - size % 4;
      }
      chunks.push(source.subarray(cursor));
      const bytes = Buffer.concat(chunks);
      if (embedded) {
        const aligned = Math.ceil(bytes.length / 4) * 4;
        tail = Buffer.alloc(8 + aligned);
        tail.writeUInt32LE(aligned);
        tail.writeUInt32LE(0x004e4942, 4);
        bytes.copy(tail, 8);
      } else {
        buffer.uri = await store(bytes, "bin");
      }
      buffer.byteLength = bytes.length;
      for (const ref of retained) {
        const offset = ref.byteOffset ?? 0;
        ref.byteOffset = offset - removed[before(offset)];
      }
    } else {
      if (embedded) tail = Buffer.alloc(0);
      const [[view, target]] = images;
      if (typeof target === "string") {
        buffer.uri = target;
        buffer.byteLength = sizes.get(target) ?? view.byteLength;
      } else {
        const packed = json.buffers[views[target.bufferView].buffer];
        buffer.uri = packed.uri;
        buffer.byteLength = packed.byteLength;
      }
    }
    for (const [view, target] of images) {
      if (typeof target === "string") {
        view.byteLength = sizes.get(target) ?? view.byteLength;
        view.buffer = json.buffers.push({ uri: target, byteLength: view.byteLength }) - 1;
        view.byteOffset = 0;
      } else {
        const packed = views[target.bufferView];
        Object.assign(view, {buffer: packed.buffer, byteOffset: packed.byteOffset, byteLength: packed.byteLength});
      }
    }
  }
  return tail;
}

