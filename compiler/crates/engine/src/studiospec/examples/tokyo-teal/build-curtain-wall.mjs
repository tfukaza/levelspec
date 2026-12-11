import { readFile, writeFile } from 'node:fs/promises';

// Rebuild only the fixed Teal curtain-wall mesh. Its ground floor is authored as a geometry recipe.
const library = new URL('../../assets/tokyo-office/', import.meta.url);
const item = JSON.parse(await readFile(new URL('teal.geometry.json', library), 'utf8'));
const output = new URL('frontage/teal-curtain-wall.glb', library);
const bay = 1.53;
const floor = 3.72;
const shoulder = 10.98;
const mullion = 0.074;
const transom = 0.085;
const spandrel = 0.42;
const colors = [
  ['main vision glass', [0.071, 0.167, 0.204], 0.33, 0.25],
  ['crown vision glass', [0.048, 0.118, 0.138], 0.39, 0.24],
  ['glazed slab-edge spandrels', [0.048, 0.112, 0.136], 0.44, 0.23],
  ['pressure caps and gaskets', [0.034, 0.072, 0.088], 0.51, 0.40],
  ['office slab', [0.16, 0.21, 0.20], 0.84, 0],
  ['office backing', [0.131, 0.185, 0.177], 0.84, 0],
  ['office lit backing', [0.184, 0.218, 0.192], 0.82, 0],
  ['interior solar shades', [0.25, 0.275, 0.244], 0.88, 0],
];

const document = {
  asset: { version: '2.0', generator: 'SuperSpec Teal curtain wall authoring' },
  scene: 0,
  scenes: [{ nodes: [] }],
  nodes: [],
  meshes: [],
  materials: colors.map(([name, baseColorFactor, roughnessFactor, metallicFactor]) => ({
    name,
    pbrMetallicRoughness: { baseColorFactor: [...baseColorFactor, 1], roughnessFactor, metallicFactor },
  })),
  buffers: [],
  bufferViews: [],
  accessors: [],
};
const buffers = [];
let bytes = 0;
const addBuffer = (array, type, componentType, count, minMax) => {
  const buffer = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
  const padding = (4 - (bytes % 4)) % 4;
  if (padding) buffers.push(Buffer.alloc(padding));
  bytes += padding;
  const bufferView = document.bufferViews.length;
  document.bufferViews.push({ buffer: 0, byteOffset: bytes, byteLength: buffer.byteLength });
  buffers.push(buffer);
  bytes += buffer.byteLength;
  return document.accessors.push({ bufferView, componentType, type, count, ...minMax }) - 1;
};

const cross = ([ax, ay, az], [bx, by, bz]) => [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
const asGltf = ([x, y, z]) => [x, z, -y];
const subtract = (a, b) => a.map((component, axis) => component - b[axis]);
function quad(mesh, corners, width, height) {
  const normal = cross(subtract(corners[1], corners[0]), subtract(corners[3], corners[0]));
  const length = Math.hypot(...normal);
  if (length < 1e-7) return;
  const start = mesh.positions.length / 3;
  const unitNormal = asGltf(normal.map(component => component / length));
  for (const corner of corners) {
    mesh.positions.push(...asGltf(corner));
    mesh.normals.push(...unitNormal);
  }
  mesh.texcoords.push(0, 0, width, 0, width, height, 0, height);
  mesh.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
}

function part(name, material, fill) {
  const mesh = { positions: [], normals: [], texcoords: [], indices: [] };
  fill(mesh);
  if (!mesh.indices.length) return;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    const axis = i % 3;
    const value = Math.fround(mesh.positions[i]);
    min[axis] = Math.min(min[axis], value);
    max[axis] = Math.max(max[axis], value);
  }
  const count = mesh.positions.length / 3;
  const attributes = {
    POSITION: addBuffer(Float32Array.from(mesh.positions), 'VEC3', 5126, count, { min, max }),
    NORMAL: addBuffer(Float32Array.from(mesh.normals), 'VEC3', 5126, count),
    TEXCOORD_0: addBuffer(Float32Array.from(mesh.texcoords), 'VEC2', 5126, count),
  };
  const large = count > 65535;
  const indices = addBuffer(
    large ? Uint32Array.from(mesh.indices) : Uint16Array.from(mesh.indices),
    'SCALAR', large ? 5125 : 5123, mesh.indices.length,
  );
  const meshIndex = document.meshes.push({ name, primitives: [{ attributes, indices, material }] }) - 1;
  document.scenes[0].nodes.push(document.nodes.push({ name, mesh: meshIndex }) - 1);
}

function divisions(start, end, pitch, origin, margin) {
  const result = [start];
  for (let i = Math.ceil((start + margin - origin) / pitch); origin + i * pitch < end - margin; i++) {
    result.push(origin + i * pitch);
  }
  result.push(end);
  return result;
}

function edges(plan) {
  return plan.map(([x, y], index) => {
    const [endX, endY] = plan[(index + 1) % plan.length];
    const length = Math.hypot(endX - x, endY - y);
    return { x, y, dx: (endX - x) / length, dy: (endY - y) / length, length };
  });
}

function inset(face, previous) {
  const sine = previous.dx * face.dy - previous.dy * face.dx;
  const cosine = previous.dx * face.dx + previous.dy * face.dy;
  return sine / (1 + cosine);
}

function shell(label, plan, low, high, crown) {
  const outline = edges(plan);
  const levels = divisions(low, high, floor, shoulder, 0.47);
  for (const [index, edge] of outline.entries()) {
    const { x, y, dx, dy, length } = edge;
    const startMiter = inset(edge, outline[(index + outline.length - 1) % outline.length]);
    const endMiter = inset(outline[(index + 1) % outline.length], edge);
    const point = (u, z, depth) => [x + dx * u - dy * depth, y + dy * u + dx * depth, z];
    const edgePoint = (end, z, depth) => point(end ? length - endMiter * depth : startMiter * depth, z, depth);
    const face = (mesh, u0, u1, z0, z1, depth) => quad(mesh, [
      point(u0, z0, depth), point(u1, z0, depth), point(u1, z1, depth), point(u0, z1, depth),
    ], u1 - u0, z1 - z0);
    const bins = divisions(0, length, bay, -(x * dx + y * dy), 0.24);
    const cells = bins.slice(1).map((end, column) => [bins[column] + mullion / 2, end - mullion / 2]);
    const panes = levels.slice(1).map((next, row) => {
      const cursor = levels[row];
      return { cursor, next, bottom: cursor + spandrel * 0.5 + transom / 2, top: next - spandrel * 0.5 - transom / 2 };
    });
    const id = label + '-face-' + (index + 1);
    part(id + '-vision', crown ? 1 : 0, mesh => {
      for (const { bottom, top } of panes) {
        for (const [left, right] of cells) face(mesh, left, right, bottom, top, 0);
      }
    });
    part(id + '-spandrels', 2, mesh => {
      for (const z of levels) {
        for (const [left, right] of cells) {
          const halfHeight = (spandrel - transom) / 2;
          face(mesh, left, right, Math.max(low, z - halfHeight), Math.min(high, z + halfHeight), 0);
        }
      }
    });
    part(id + '-frames', 3, mesh => {
      for (const [mullionIndex, center] of bins.entries()) {
        const left = Math.max(0, center - mullion / 2);
        const right = Math.min(length, center + mullion / 2);
        const edgeLeft = (z, depth) => mullionIndex === 0 ? edgePoint(false, z, depth) : point(left, z, depth);
        const edgeRight = (z, depth) => mullionIndex === bins.length - 1 ? edgePoint(true, z, depth) : point(right, z, depth);
        quad(mesh, [edgeLeft(low, -0.028), edgeRight(low, -0.028), edgeRight(high, -0.028), edgeLeft(high, -0.028)], right - left, high - low);
        if (mullionIndex) quad(mesh, [edgeLeft(low, 0.052), edgeLeft(low, -0.028), edgeLeft(high, -0.028), edgeLeft(high, 0.052)], 0.08, high - low);
        if (mullionIndex !== bins.length - 1) quad(mesh, [edgeRight(low, -0.028), edgeRight(low, 0.052), edgeRight(high, 0.052), edgeRight(high, -0.028)], 0.08, high - low);
      }
      for (const { bottom, top } of panes) {
        const left = mullion / 2;
        const right = length - mullion / 2;
        for (const [sill, head] of [[bottom - transom, bottom], [top, top + transom]]) {
          face(mesh, left, right, sill, head, -0.026);
          quad(mesh, [point(left, head, -0.026), point(right, head, -0.026), point(right, head, 0.041), point(left, head, 0.041)], right - left, 0.067);
          quad(mesh, [point(right, sill, -0.026), point(left, sill, -0.026), point(left, sill, 0.041), point(right, sill, 0.041)], right - left, 0.067);
        }
      }
    });
    if (crown) continue;
    part(id + '-floor-edges', 4, mesh => {
      for (const z of levels) {
        const upper = Math.min(high, z + 0.09);
        const lower = Math.max(low, z - 0.17);
        quad(mesh, [edgePoint(false, lower, 0.095), edgePoint(true, lower, 0.095), edgePoint(true, upper, 0.095), edgePoint(false, upper, 0.095)], length, upper - lower);
        quad(mesh, [edgePoint(false, upper, 0.095), edgePoint(true, upper, 0.095), edgePoint(true, upper, 2.65), edgePoint(false, upper, 2.65)], length, 2.555);
        quad(mesh, [edgePoint(true, lower, 0.095), edgePoint(false, lower, 0.095), edgePoint(false, lower, 2.65), edgePoint(true, lower, 2.65)], length, 2.555);
      }
    });
    for (const lit of [false, true]) {
      part(id + (lit ? '-lit-backings' : '-quiet-backings'), lit ? 6 : 5, mesh => {
        for (const [row, { cursor, next }] of panes.entries()) {
          const depth = Math.min(2.64, length * 0.89 / Math.max(0.25, startMiter + endMiter));
          const left = startMiter * depth;
          const right = length - endMiter * depth;
          const width = right - left;
          for (let suite = 0, i = 0; i < cells.length; i += 2, suite++) {
            const warm = (row * 17 + suite * 23 + index * 13) % 19 < 4;
            if (warm === lit) face(mesh, left + width * i / cells.length, left + width * Math.min(i + 2, cells.length) / cells.length, cursor, next, depth);
          }
        }
      });
    }
    part(id + '-shades', 7, mesh => {
      for (const [row, { bottom, top }] of panes.entries()) {
        for (const [column, [left, right]] of cells.entries()) {
          const indexValue = (row * 19 + Math.floor(column / 2) * 13 + index * 31) % 37;
          if (indexValue >= 6) continue;
          const lower = top - (top - bottom) * (0.29 + indexValue * 0.053);
          face(mesh, left + 0.025, right - 0.025, lower, top + 0.012, 0.38);
        }
      }
    });
  }
}

for (const [wing, mainTop, crownBase, crownTop] of [
  ['west', 154.1, 155.4, 168.6], ['east', 147.5, 148.8, 161.3],
]) {
  const plan = item.parameters[wing + 'Plan'].default;
  shell(wing, plan, shoulder, mainTop, false);
  shell(wing + '-crown', plan, crownBase, crownTop, true);
}

const bin = Buffer.concat(buffers);
document.buffers.push({ byteLength: bin.length });
const json = Buffer.from(JSON.stringify(document));
const jsonLength = Math.ceil(json.length / 4) * 4;
const binLength = Math.ceil(bin.length / 4) * 4;
const header = Buffer.alloc(20);
header.write('glTF');
header.writeUInt32LE(2, 4);
header.writeUInt32LE(28 + jsonLength + binLength, 8);
header.writeUInt32LE(jsonLength, 12);
header.write('JSON', 16);
const padding = Buffer.alloc(jsonLength - json.length, 0x20);
const binHeader = Buffer.alloc(8);
binHeader.writeUInt32LE(binLength);
binHeader.write('BIN', 4);
await writeFile(output, Buffer.concat([header, json, padding, binHeader, bin, Buffer.alloc(binLength - bin.length)]));
