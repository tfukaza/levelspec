import { MeshoptEncoder } from "meshoptimizer";
import { readGeometryAccessor } from "../delivery/geometry-accessor.mjs";

const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const componentSize = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const align = n => Math.ceil(n / 4) * 4;

/** A startup-only shaded silhouette. The portable scene keeps ordinary mesh
 * bindings. This compact index/vertex block lets Super Render show an unseen
 * region immediately while its exact coarse draw is fetched. */
export async function makeGeometryOverview(json, mesh, read) {
  const primitive = json.meshes[mesh].primitives[0], fields = [], attributes = {};
  let stride = 0, total = 0;
  for (const [name, id] of Object.entries(primitive.attributes)) {
    const a = json.accessors[id], v = json.bufferViews[a.bufferView], bytes = await read(a.bufferView);
    const width = components[a.type], size = componentSize[a.componentType] * width;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const values = readGeometryAccessor(a, v, view, Float32Array);
    const shading = name === "COLOR_0" || name === "NORMAL" || name === "TANGENT";
    const signed = name !== "COLOR_0";
    const pack = shading && values.every(x => Number.isFinite(x) && x >= (signed ? -1 : 0) && x <= 1);
    const packedUV = id !== primitive.attributes._SUPERSPEC_LIGHT_UV && name.startsWith("TEXCOORD_")
      && a.componentType === 5126 && values.every(x => Number.isFinite(x) && x >= 0 && x <= 1);
    attributes[name] = {
      componentType: pack ? (signed ? 5120 : 5121) : packedUV ? 5123 : a.componentType,
      type: a.type,
      ...(pack || packedUV || a.normalized ? { normalized: true } : {}),
      byteOffset: stride,
      ...(name === "POSITION" && { min: a.min, max: a.max })
    };
    fields.push({ a, v, bytes, values, width, size, pack, packedUV, signed, offset: stride });
    stride += align(pack ? width : packedUV ? width * 2 : size);
    total += size * a.count;
  }
  const idx = json.accessors[primitive.indices], source = await read(idx.bufferView);
  const indices = readGeometryAccessor(idx, json.bufferViews[idx.bufferView],
    new DataView(source.buffer, source.byteOffset, source.length), Uint32Array);
  const count = fields[0].a.count, data = Buffer.alloc(stride * count), keys = new Map(), remap = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const base = keys.size * stride;
    for (const f of fields) {
      if (f.pack) for (let c = 0; c < f.width; c++) {
        const value = f.values[i * f.width + c], steps = f.signed ? 31 : 63;
        data[base + f.offset + c] = Math.round(Math.round(value * steps) / steps * (f.signed ? 127 : 255)) & 255;
      } else if (f.packedUV) for (let c = 0; c < f.width; c++) {
        data.writeUInt16LE(Math.round(f.values[i * f.width + c] * 65535), base + f.offset + c * 2);
      } else {
        const start = (f.a.byteOffset ?? 0) + i * (f.v.byteStride ?? f.size);
        f.bytes.copy(data, base + f.offset, start, start + f.size);
      }
    }
    const key = data.toString("latin1", base, base + stride), old = keys.get(key);
    remap[i] = old ?? keys.size;
    if (old === undefined) keys.set(key, keys.size);
  }
  const indexStride = keys.size <= 65535 ? 2 : 4;
  const mapped = indexStride === 2 ? Uint16Array.from(indices, i => remap[i]) : Uint32Array.from(indices, i => remap[i]);
  await MeshoptEncoder.ready;
  function encode(bytes, count, stride, mode) {
    const encoded = MeshoptEncoder.encodeGltfBuffer(bytes, count, stride, mode);
    return { count, stride, bytes: Buffer.from(encoded).toString("base64") };
  }
  const vertices = encode(data.subarray(0, keys.size * stride), keys.size, stride, "ATTRIBUTES");
  const triangles = encode(new Uint8Array(mapped.buffer), indices.length, indexStride, "TRIANGLES");
  if ((vertices.bytes.length + triangles.bytes.length) >= (total + idx.count * componentSize[idx.componentType]) * .8) return;
  return { vertices, triangles, attributes };
}
