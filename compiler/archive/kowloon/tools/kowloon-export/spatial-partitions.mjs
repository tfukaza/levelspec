import { MeshoptDecoder } from "meshoptimizer";

/** The ordinary city visibility budget, applied to the final near and distance streams. */
export function partitionEligible(part, material, count) {
  return count > 36000 && !part.targets && (material?.alphaMode ?? "OPAQUE") !== "BLEND";
}

/** The viewer sees decoded triangle corner order, including Meshoptimizer's rotations. */
export async function partitionDraws(lane, positions, indices, levels) {
  await MeshoptDecoder.ready;
  const streams = levels.map(({ stream, count }) => {
    if (count === indices.length && !stream) return indices;
    const reduced = new Uint32Array(count);
    if (stream) MeshoptDecoder.decodeIndexBuffer(new Uint8Array(reduced.buffer), count, 4, stream);
    return reduced;
  });
  return lane.partition(positions, [indices, ...streams], { targetTriangles: 8000, maximumCells: 16 });
}

export function placePartition(record, offset) {
  return { ...record, streams: record.streams.map(stream => ({ ...stream, offset: stream.offset + offset })) };
}
