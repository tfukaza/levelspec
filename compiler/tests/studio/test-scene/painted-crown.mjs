import { PNG } from "pngjs";

export const crownSolidPoint = [1.45, -1.28, 1.55];
export const crownFringePoint = [1.45, -1.086, 1.55];

/** A double-sided leaf sheet placed above the Test Scene slab. Its
 * outward normal is independent of the sheet's facing. */
export function paintedCrownFixture(gltf) {
  const positions = [1.45, 1.2, .95, 1.45, 1.9, .95, 1.45, 1.9, 1.61, 1.45, 1.2, 1.61];
  const normals = Array.from({ length: 4 }, () => [.6, .8, 0]).flat();
  const uvs = [0, 0, 0, 1, 1, 1, 1, 0];
  const colors = Array.from({ length: 4 }, () => [.85, .93, .71]).flat();
  const chunks = [];
  const buffer = gltf.buffers.length;
  let byteOffset = 0;
  function attribute(values, type, size, bounds = {}) {
    const data = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => data.writeFloatLE(value, index * 4));
    const bufferView = gltf.bufferViews.push({ buffer, byteOffset, byteLength: data.length, target: 34962 }) - 1;
    byteOffset += data.length;
    chunks.push(data);
    return gltf.accessors.push({ bufferView, componentType: 5126, count: values.length / size, type, ...bounds }) - 1;
  }
  const attributes = { POSITION: attribute(positions, "VEC3", 3, { min: [1.45, 1.2, .95], max: [1.45, 1.9, 1.61] }),
    NORMAL: attribute(normals, "VEC3", 3), TEXCOORD_0: attribute(uvs, "VEC2", 2), COLOR_0: attribute(colors, "VEC3", 3) };
  const tangent = attribute(Array.from({ length: 4 }, () => [0, 0, 1, -1]).flat(), "VEC4", 4);
  const indexData = Buffer.alloc(12);
  [0, 1, 2, 0, 2, 3].forEach((index, i) => indexData.writeUInt16LE(index, 2 * i));
  const indexView = gltf.bufferViews.push({ buffer, byteOffset, byteLength: indexData.length, target: 34963 }) - 1;
  const indices = gltf.accessors.push({ bufferView: indexView, componentType: 5123, count: 6, type: "SCALAR" }) - 1;
  const geometry = Buffer.concat([...chunks, indexData]);
  gltf.buffers.push({ uri: "crown.bin", byteLength: geometry.length });

  const stamp = new PNG({ width: 128, height: 16 });
  for (let y = 0; y < stamp.height; y++) for (let x = 0; x < stamp.width; x++) {
    const u = (x + .5) / stamp.width;
    const alpha = u < .1 || u > .9 ? 0 : u > .4 && u < .6 ? 255 : 100;
    stamp.data.set([48, 155, 77, alpha], (y * stamp.width + x) * 4);
  }
  gltf.images = [{ uri: "crown.png" }];
  gltf.textures = [{ source: 0 }];
  const material = gltf.materials.push({ name: "Rustwater crown sample", doubleSided: true, alphaMode: "MASK", alphaCutoff: .5,
    extras: { materialSpec: { version: 2, faces: { normal: "shared" }, coverage: { alphaToCoverage: true } } },
    pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 1 } }) - 1;
  const mesh = gltf.meshes.push({ primitives: [{ attributes, indices, material }] }) - 1;
  const node = gltf.nodes.push({ name: "Rustwater crown sample", mesh }) - 1;
  gltf.scenes[gltf.scene ?? 0].nodes.push(node);
  return { geometry, stamp: PNG.sync.write(stamp), material, mesh, tangent };
}
