import { MeshoptDecoder, MeshoptEncoder } from "meshoptimizer";

function decodeStream(level, vertexCount) {
  const data = new (level.componentBytes === 2 ? Uint16Array : Uint32Array)(level.count);
  if (level.count) MeshoptDecoder.decodeIndexBuffer(new Uint8Array(data.buffer), data.length, level.componentBytes, level.stream);
  for (const index of data) if (index >= vertexCount) throw Error("City LOD index out of range.");
  return data;
}

/** Join the distance levels of primitives that become one. `members` are in vertex
 * order: `{ entry, indices, vertexCount }`, where a member without an entry draws its
 * full triangles at every level. Level i of the result is level i of every member (its
 * last one if it has fewer), and carries the largest of their errors. */
export function mergeLodEntries(members) {
  const lists = members.map(({ entry }) => entry && (entry.detailLevels ?? [...entry.levels ?? [], ...entry.distantLevels ?? []]));
  const length = Math.max(0, ...lists.map(list => list?.length ?? 0));
  const vertexCount = members.reduce((sum, member) => sum + member.vertexCount, 0);
  const nearCount = members.reduce((sum, member) => sum + member.indices.length, 0);
  if (length < 2) return;
  const width = vertexCount <= 65536 ? 2 : 4, decoded = new Map();
  let floor = 0;
  const merged = Array.from({ length }, (_, index) => {
    const picks = lists.map(list => list?.[Math.min(index, list.length - 1)]);
    const count = picks.reduce((sum, level, member) => sum + (level ? level.count : members[member].indices.length), 0);
    floor = Math.max(floor, ...picks.map(level => level?.errorMeters ?? 0));
    if (picks.every((level, member) => !level || !level.stream && level.count === members[member].indices.length))
      return { count: nearCount, componentBytes: width, errorMeters: floor };
    const data = new (width === 2 ? Uint16Array : Uint32Array)(count);
    let at = 0, base = 0;
    for (const [member, level] of picks.entries()) {
      const { indices, vertexCount: vertices } = members[member];
      let source = indices;
      if (level?.stream) {
        if (!decoded.has(level)) decoded.set(level, decodeStream(level, vertices));
        source = decoded.get(level);
      } else if (level && level.count !== indices.length) source = [];
      for (let i = 0; i < source.length; i++) data[at++] = source[i] + base;
      base += vertices;
    }
    if (at !== count) throw Error("City LOD level lost triangles in an atlas merge.");
    return { count, componentBytes: width, errorMeters: floor,
      stream: count ? MeshoptEncoder.encodeIndexBuffer(new Uint8Array(data.buffer), count, width) : undefined };
  });
  if (!merged.some(level => level.count < nearCount)) return;
  const entry = { vertexCount, nearCount, levels: merged.slice(0, 2) };
  if (lists.some((list, member) => list && members[member].entry.detailLevels)) entry.detailLevels = merged;
  else if (merged.length > 2) entry.distantLevels = merged.slice(2);
  return entry;
}

