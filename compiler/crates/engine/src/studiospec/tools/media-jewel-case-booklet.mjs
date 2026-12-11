import { writeFileSync } from 'node:fs';

// glTF uses Y up and the viewing side of this XZ paper face is +Z in glTF.
// The V origin is the top edge so the print recipe reads like a booklet.
const attributes = {
  POSITION: [0, 0, 0, 0.125, 0, 0, 0.125, 0.113, 0, 0, 0.113, 0],
  NORMAL: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
  TEXCOORD_0: [0, 1, 1, 1, 1, 0, 0, 0],
};
const binary = Buffer.alloc(140);
const bufferViews = [];
const accessors = [];
let offset = 0;
for (const [semantic, values] of Object.entries(attributes)) {
  const size = semantic === 'TEXCOORD_0' ? 2 : 3;
  for (const value of values) {
    binary.writeFloatLE(value, offset);
    offset += 4;
  }
  bufferViews.push({ buffer: 0, byteOffset: offset - 4 * values.length, byteLength: 4 * values.length, target: 34962 });
  accessors.push({ bufferView: accessors.length, componentType: 5126, count: 4, type: `VEC${size}` });
}
accessors[0].min = [0, 0, 0];
accessors[0].max = [0.125, 0.113, 0];
const indices = [0, 1, 2, 0, 2, 3];
bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: 2 * indices.length, target: 34963 });
accessors.push({ bufferView: 3, componentType: 5123, count: indices.length, type: 'SCALAR', min: [0], max: [3] });
indices.forEach((index, i) => binary.writeUInt16LE(index, offset + 2 * i));

const gltf = {
  asset: { version: '2.0', generator: 'SuperSpec jewel case booklet' },
  scene: 0,
  scenes: [{ name: 'Booklet front', nodes: [0] }],
  nodes: [{ name: 'Printed front paper', mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
  materials: [{ name: 'Booklet paper' }],
  accessors,
  bufferViews,
  buffers: [{ byteLength: binary.length }],
};
const json = Buffer.from(JSON.stringify(gltf));
const jsonLength = Math.ceil(json.length / 4) * 4;
const glb = Buffer.alloc(28 + jsonLength + binary.length, 0x20);
glb.write('glTF');
glb.writeUInt32LE(2, 4);
glb.writeUInt32LE(glb.length, 8);
glb.writeUInt32LE(jsonLength, 12);
glb.write('JSON', 16);
json.copy(glb, 20);
glb.writeUInt32LE(binary.length, 20 + jsonLength);
glb.write('BIN\0', 24 + jsonLength);
binary.copy(glb, 28 + jsonLength);

writeFileSync(new URL('../assets/tokyo-y2k/furniture/media-jewel-case-booklet.glb', import.meta.url), glb);
