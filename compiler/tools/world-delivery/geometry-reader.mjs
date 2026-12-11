import { readBufferRange } from "./city-data-textures.mjs";
import { MeshoptDecoder } from "meshoptimizer";
import { readGeometryAccessor } from "../delivery/geometry-accessor.mjs";

export async function readDecodedGeometryView(json, tail, directory, index) {
  const view=json.bufferViews[index], extension=view.extensions?.EXT_meshopt_compression;
  const bytes=await readBufferRange(json,tail,directory,extension ?? view);
  if (!extension) return bytes;
  if (!Number.isSafeInteger(extension.count) || !Number.isSafeInteger(extension.byteStride)
      || extension.count < 1 || extension.byteStride < 1 || extension.byteStride > 256
      || view.byteLength !== extension.count*extension.byteStride) throw Error("Invalid decoded GLB view size.");
  await MeshoptDecoder.ready;
  const decoded=Buffer.alloc(view.byteLength);
  MeshoptDecoder.decodeGltfBuffer(decoded,extension.count,extension.byteStride,bytes,extension.mode,extension.filter);
  return decoded;
}

/** Read each referenced view once. Use physical accessor values for error measurements. */
export class GeometryReader {
  constructor(json, directory) {
    this.json=json; this.directory=directory; this.views=new Map();
  }
  async view(index) {
    if (!this.views.has(index)) {
      this.views.set(index,readDecodedGeometryView(this.json,Buffer.alloc(0),this.directory,index)
        .then(bytes=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength))
        .catch(error=>{ this.views.delete(index);throw error; }));
    }
    return this.views.get(index);
  }
  async read(index, Type = Float32Array) {
    const acc = this.json.accessors[index], view = this.json.bufferViews[acc.bufferView];
    return readGeometryAccessor(acc, view, await this.view(acc.bufferView), Type);
  }
}
