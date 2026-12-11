import { endianness } from "node:os";
import { nativeDeliveryLane } from "./native-delivery-lane.mjs";

const bytes = view => Buffer.from(view.buffer, view.byteOffset, view.byteLength);
const absoluteFlags = flags => flags.filter(flag => flag !== "ErrorAbsolute");
export const PAINTED_LAWN_RECORD_BYTES = 13 * Float32Array.BYTES_PER_ELEMENT;

/** One native process accepts a sequence of prepared primitives. */
export function nativeGeometryLane(cli, command = "simplify-delivery") {
  if (endianness() !== "LE") throw Error("Geometry pipe requires little-endian typed arrays.");
  const { exchange, close } = nativeDeliveryLane(cli, command, "geometry");

  function reduce({ indices, positions, fields, weights, protect, protectError = Infinity }, settings, limit) {
    if (Number.isNaN(protectError) || protectError < 0) protect = undefined;
    const description = { vertices: positions.length / 3, indexCount: indices.length, weights,
      protected: Boolean(protect), protectThroughMeters: Number.isFinite(protectError) ? protectError : null, ...settings };
    return exchange(description, [bytes(indices), bytes(positions), bytes(fields), ...(protect ? [bytes(protect)] : [])], limit);
  }

  return {
    async simplify(inputs, plans) {
      const settings = { plans: plans.map(({ levels, flags, preserveReduction }) =>
        ({ levels, preserveReduction, flags: absoluteFlags(flags) })) };
      // Upstream writes at most 17 bytes per triangle and a 17-byte envelope.
      const levels = plans.reduce((n, plan) => n + plan.levels.length, 0);
      const { response: { chains }, payload } = await reduce(inputs, settings, (inputs.indices.length / 3 * 17 + 17) * levels);
      if (!Array.isArray(chains) || chains.length !== plans.length
          || chains.some((chain, plan) => !Array.isArray(chain) || chain.length !== plans[plan].levels.length)) {
        throw Error("Invalid native geometry reply.");
      }
      return { chains, payload };
    },
    async decimate(inputs, { target, errorMeters, flags }) {
      const { response, payload } = await reduce(inputs, { direct: { target, errorMeters, flags: absoluteFlags(flags) } }, inputs.indices.length * 4);
      if (response.count !== payload.length / 4 || response.count % 3 || !Number.isFinite(response.errorMeters)) {
        throw Error("Invalid native triangle index stream.");
      }
      return new Uint32Array(Uint8Array.from(payload).buffer);
    },
    async paintLawn(size, cells, fields) {
      if (!size.every(value => Number.isFinite(value) && value > 0)
          || !cells.every(value => Number.isSafeInteger(value) && value > 0)
          || fields.length !== 3 || fields.some(field => !(field instanceof Float32Array)
          || field.length !== (cells[0] + 1) * (cells[1] + 1) * 3)) {
        throw Error("Painted lawn fields must match the authored relief grid.");
      }
      const maxBytes = 1_000_000 * PAINTED_LAWN_RECORD_BYTES;
      const { response: { layers }, payload } = await exchange({ size, cells }, fields.map(bytes), maxBytes);
      if (!Array.isArray(layers) || layers.length !== 3 || layers.some(count => !Number.isSafeInteger(count) || count < 0)
          || payload.length !== layers.reduce((total, count) => total + count * PAINTED_LAWN_RECORD_BYTES, 0)) {
        throw Error("Invalid native painted lawn reply.");
      }
      return { layers, payload };
    },
    async paintLawnAtlas(seed = 11, blur = 9) {
      const { response: { width, height }, payload } = await exchange({ seed, blur }, [], 8 * 1024 * 1024);
      if (width !== 512 || height !== 768 || payload.length < 24
          || payload.readUInt32BE(0) !== 0x89504e47 || payload.readUInt32BE(4) !== 0x0d0a1a0a
          || payload.readUInt32BE(16) !== width || payload.readUInt32BE(20) !== height) {
        throw Error("Invalid native grass stamp reply.");
      }
      return payload;
    },
    async ductPanels({ faces, openings, metalPoints, trim, columns, repeat }) {
      const facesData = new Float64Array(faces.length * 21);
      for (const [i, face] of faces.entries()) {
        facesData.set([
          ...face.corners.flatMap(point => point.toArray()), ...face.n.toArray(), face.width, face.length,
          face.uv[0][1], face.uv[3][1], Number(face.straight), Number(face.lock),
        ], i * 21);
      }
      const openingsData = Float64Array.from(openings.flatMap(({ normal, min, max }) => [...normal, ...min, ...max]));
      const description = {
        kind: "panels", faces: faces.length, openings: openings.length, contactPoints: metalPoints.length / 3,
        trim: { start: trim.start, count: trim.count }, columns, repeat,
      };
      const maxVertices = 1_000_000;
      const { response: { vertices, indices }, payload } = await exchange(description,
        [bytes(facesData), bytes(openingsData), bytes(metalPoints)], maxVertices * 38);
      if (!Number.isSafeInteger(vertices) || vertices < 0 || vertices > maxVertices || vertices % 4
          || indices !== vertices * 1.5 || payload.length !== (vertices * 8 + indices) * 4) {
        throw Error("Invalid native duct panel geometry.");
      }
      const data = Uint8Array.from(payload).buffer;
      return {
        positions: new Float32Array(data, 0, vertices * 3),
        normals: new Float32Array(data, vertices * 12, vertices * 3),
        uv: new Float32Array(data, vertices * 24, vertices * 2),
        indices: new Uint32Array(data, vertices * 32, indices),
      };
    },
    async ductRegister(width, height, frame) {
      const { response: { openingHalf, slots }, payload } = await exchange({ kind: "register", width, height, frame }, [], 192 * 1024);
      const names = ["border", "throat", "rear-vanes", "blades"];
      if (!Array.isArray(openingHalf) || openingHalf.length !== 2
          || !openingHalf.every(value => Number.isFinite(value) && value > 0)
          || !Array.isArray(slots) || slots.length !== names.length
          || slots.some(({ slot, count }, index) => slot !== names[index] || !Number.isSafeInteger(count) || count <= 0 || count % 6)
          || payload.length !== slots.reduce((total, { count }) => total + count, 0) * 24) {
        throw Error("Invalid native duct register geometry.");
      }
      const components = new Float32Array(Uint8Array.from(payload).buffer);
      let offset = 0;
      const parts = slots.map(({ slot, count }) => {
        const start = offset;
        offset += count * 6;
        return {
          slot,
          positions: components.subarray(start, start + count * 3),
          normals: components.subarray(start + count * 3, offset),
        };
      });
      return { openingHalf, parts };
    },
    async ductBranch(request) {
      const { response: { outlet, terminalSize, count }, payload } = await exchange({ ...request, kind: "branch" }, [], 128 * 1024);
      const finite = (row, size) => Array.isArray(row) && row.length === size && row.every(Number.isFinite);
      if (!Number.isSafeInteger(count) || count <= 0 || count % 6 || payload.length !== count * 32
          || !finite(terminalSize, 2) || terminalSize.some(value => value <= 0)
          || !["origin", "across", "up", "outward"].every(key => finite(outlet?.[key], 3))) {
        throw Error("Invalid native ventilation branch geometry.");
      }
      const components = new Float32Array(Uint8Array.from(payload).buffer);
      return {
        outlet, terminalSize,
        positions: components.subarray(0, count * 3),
        normals: components.subarray(count * 3, count * 6),
        uv: components.subarray(count * 6),
      };
    },
    async compact(source, stride, streams) {
      const description = { geometryBytes: source.length, stride, streams: streams.map(({ indices, compress }) =>
        ({ count: indices.length, compress, componentBytes: indices.BYTES_PER_ELEMENT })) };
      const limit = streams.reduce((n, { indices, compress }) => n + (compress ? indices.length / 3 * 17 + 17 : indices.length * 4), source.length);
      const { response, payload } = await exchange(description, [source, ...streams.map(({ indices }) => bytes(indices))], limit);
      const { geometryBytes, vertexCount } = response;
      if (!Number.isSafeInteger(vertexCount) || vertexCount < 0 || geometryBytes !== vertexCount * stride
          || geometryBytes > source.length || !Array.isArray(response.streams) || response.streams.length !== streams.length) {
        throw Error("Invalid compacted geometry reply.");
      }
      let end = geometryBytes;
      const indices = response.streams.map(({ offset, bytes, count, componentBytes }, index) => {
        if (offset !== end || !Number.isSafeInteger(bytes) || bytes < 0 || offset + bytes > payload.length
            || ![2, 4].includes(componentBytes) || count !== streams[index].indices.length
            || !streams[index].compress && bytes !== componentBytes * count) throw Error("Invalid compacted index stream.");
        end += bytes;
        return { componentBytes, bytes: payload.subarray(offset, end) };
      });
      if (end !== payload.length) throw Error("Invalid compacted geometry length.");
      return { vertices: payload.subarray(0, geometryBytes), indices };
    },
    async partition(positions, indices, { targetTriangles, maximumCells }) {
      const streams = indices.map(stream => stream.length);
      const { response, payload } = await exchange({ vertices: positions.length / 3, streams, targetTriangles, maximumCells },
        [bytes(positions), ...indices.map(bytes)], streams.reduce((sum, count) => sum + count / 3, 0) + streams.length);
      if (response.version !== 1 || !Array.isArray(response.streams) || response.streams.length !== indices.length
          || response.streams.some((stream, index) => stream.triangles * 3 !== indices[index].length)) {
        throw Error("Invalid native draw partition.");
      }
      return { record: response, payload };
    },
    close,
  };
}
