// Run from the checkout with `node crates/engine/src/studiospec/tools/build-tokyo-y2k-display-surround.mjs`.
// Add `--showcase` to regenerate the facade with five shallow, molded display cubbies.
// The companion holds three renditions of the connected facade for each cabinet width.
// The geometry recipe owns the body, internal partitions, ledges, and fixtures.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Earcut } from 'three/src/extras/Earcut.js';

const root = fileURLToPath(new URL('../assets/tokyo-y2k/furniture/', import.meta.url));
const showcase = process.argv.includes('--showcase');
const finishNames = ['Planar front', 'Rounded lips and returns', 'Planar rear'];
if (showcase) finishNames.push('Molded cubby liner', 'Pinhole insert');
const gltf = {
  asset: { version: '2.0', generator: 'Tokyo Y2K display surround construction study' },
  scene: 2,
  scenes: [], nodes: [], meshes: [], accessors: [], bufferViews: [], buffers: [],
  materials: finishNames.map(name => ({
    name, pbrMetallicRoughness: { roughnessFactor: .37, metallicFactor: 0 },
  })),
};
const buffers = [];
let byteLength = 0;

function accessor(values, count, componentType, type, target, extra = {}) {
  const data = Buffer.from(values.buffer, values.byteOffset, values.byteLength);
  const bufferView = gltf.bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: data.length, target }) - 1;
  const padding = Buffer.alloc((4 - data.length % 4) % 4);
  buffers.push(data, padding);
  byteLength += data.length + padding.length;
  return gltf.accessors.push({ bufferView, count, componentType, type, ...extra }) - 1;
}

function roundedOutline(cx, cz, width, height, radius, segments) {
  const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  const outline = [];
  for (const [corner, [right, up]] of corners.entries()) {
    const originX = cx + right * (width / 2 - radius);
    const originZ = cz + up * (height / 2 - radius);
    for (let step = 0; step <= segments; step++) {
      const angle = Math.PI / 2 * (corner + step / segments);
      const nx = Math.cos(angle);
      const nz = Math.sin(angle);
      outline.push([originX + radius * nx, originZ + radius * nz, nx, nz]);
    }
  }
  return outline;
}

function front(columns, segments, rollSegments) {
  const width = columns * .74 + .14;
  const height = 1.87;
  const rear = .049;
  const positions = [];
  const normals = [];
  const uvs = [];
  const faceIndices = [];
  const rollIndices = [];
  const rearIndices = [];
  const linerIndices = [];
  const pinholeIndices = [];
  const frontRings = [];
  const rearRings = [];
  // Canonical shape is in XZ with +Y into the cabinet. Store it in glTF Y-up.
  const gltfAxes = ([x, y, z]) => [x, z, -y];
  const vertex = (point, normal, uv) => {
    const index = positions.length / 3;
    positions.push(...gltfAxes(point));
    normals.push(...gltfAxes(normal));
    uvs.push(...uv);
    return index;
  };
  const makeFlatRing = (outline, y, facing) => outline.map(([x, z]) =>
    vertex([x, y, z], [0, facing, 0], [x + width / 2, z]));
  function makeWallRing(outline, y, alongSection, radial, facing) {
    const loop = [...outline, outline[0]];
    let along = 0;
    return loop.map(([x, z, normalX, normalZ], index) => {
      if (index) along += Math.hypot(x - loop[index - 1][0], z - loop[index - 1][1]);
      return vertex([x, y, z], [normalX * radial, facing, normalZ * radial], [along, alongSection]);
    });
  }

  function triangle(indices, a, b, c) {
    const ab = [0, 1, 2].map(axis => positions[b * 3 + axis] - positions[a * 3 + axis]);
    const ac = [0, 1, 2].map(axis => positions[c * 3 + axis] - positions[a * 3 + axis]);
    const cross = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const target = [0, 1, 2].map(axis => normals[a * 3 + axis] + normals[b * 3 + axis] + normals[c * 3 + axis]);
    const dot = cross.reduce((sum, component, axis) => sum + component * target[axis], 0);
    assert.ok(Math.abs(dot) > 1e-10, `degenerate ${[a, b, c].map(index => positions.slice(index * 3, index * 3 + 3).join(',')).join(' / ')}`);
    indices.push(a, ...(dot > 0 ? [b, c] : [c, b]));
  }

  function join(outer, inner, indices = rollIndices) {
    for (let index = 0; index < outer.length - 1; index++) {
      const next = index + 1;
      triangle(indices, outer[index], outer[next], inner[next]);
      triangle(indices, outer[index], inner[next], inner[index]);
    }
  }

  function surface(cx, cz, w, h, radius, roll, isOuter) {
    let current = null;
    let result = null;
    for (let step = 0; step <= rollSegments; step++) {
      const angle = Math.PI / 2 * step / rollSegments;
      const direction = isOuter ? 1 : -1;
      const retreat = -direction * roll * (1 - Math.sin(angle));
      const outline = roundedOutline(cx, cz, w + 2 * retreat, h + 2 * retreat, radius + retreat, segments);
      result = makeWallRing(outline, roll * (1 - Math.cos(angle)), roll * angle, direction * Math.sin(angle), -Math.cos(angle));
      if (current) join(current, result);
      else frontRings.push(makeFlatRing(outline, 0, -1));
      current = result;
    }
    const finalOutline = roundedOutline(cx, cz, w, h, radius, segments);
    const end = makeWallRing(finalOutline, rear, roll * (Math.PI / 2 - 1) + rear, isOuter ? 1 : -1, 0);
    join(current, end);
    const cap = makeFlatRing(finalOutline, rear, 1);
    rearRings.push(cap);
  }

  function cap(rings, indices) {
    const holes = [];
    const vertices = [];
    for (const [index, ring] of rings.entries()) {
      if (index > 0) holes.push(vertices.length);
      vertices.push(...ring);
    }
    const flat = vertices.flatMap(id => positions.slice(id * 3, id * 3 + 2));
    // Align the case's shared vertical datums in Earcut's predicates across independent pockets.
    if (showcase) for (let index = 0; index < flat.length; index++) flat[index] = Math.round(flat[index] * 1e6);
    const triangles = Earcut.triangulate(flat, holes);
    for (let point = 0; point < triangles.length; point += 3) {
      triangle(indices, ...triangles.slice(point, point + 3).map(index => vertices[index]));
    }
  }

  function moldedLiner(x, z, w, h, radius) {
    const lip = rear - .002;
    const back = .145;
    const fillet = .008;
    const wall = .005;
    const outline = inset => roundedOutline(x, z, w - 2 * inset, h - 2 * inset, radius - inset, segments);
    const inner = outline(0);
    const outer = outline(-wall);

    const innerLip = makeWallRing(inner, lip, 0, -1, 0);
    let current = innerLip;
    for (let step = 0; step <= rollSegments; step++) {
      const angle = Math.PI / 2 * step / rollSegments;
      const inset = fillet * (1 - Math.cos(angle));
      const y = back - fillet + fillet * Math.sin(angle);
      const arc = makeWallRing(outline(inset), y, back - fillet - lip + angle * fillet, -Math.cos(angle), -Math.sin(angle));
      join(current, arc, linerIndices);
      current = arc;
    }
    cap([makeFlatRing(outline(fillet), back, -1)], linerIndices);
    join(makeWallRing(inner, lip, 0, 0, -1), makeWallRing(outer, lip, wall, 0, -1), linerIndices);
    join(makeWallRing(outer, lip, 0, 1, 0), makeWallRing(outer, back + wall, back + wall - lip, 1, 0), linerIndices);
    cap([makeFlatRing(outer, back + wall, 1)], linerIndices);
  }

  function pinhole(x, z) {
    const y = .069;
    const radius = .008;
    const samples = 16;
    function ring(level, radial, facing) {
      return Array.from({ length: samples + 1 }, (_, point) => {
        const angle = point % samples / samples * Math.PI * 2;
        const dx = Math.cos(angle);
        const dy = Math.sin(angle);
        return vertex([x + radius * dx, y + radius * dy, level], [radial * dx, radial * dy, facing],
          [radius * (dx + 1), radius * (dy + 1)]);
      });
    }
    const lower = z - .0015;
    const upper = z + .0005;
    join(ring(lower, 1, 0), ring(upper, 1, 0), pinholeIndices);
    for (const [level, facing] of [[lower, -1], [upper, 1]]) {
      const outer = ring(level, 0, facing);
      const center = vertex([x, y, level], [0, 0, facing], [radius, radius]);
      for (let point = 0; point < samples; point++) triangle(pinholeIndices, center, outer[point], outer[point + 1]);
    }
  }

  function showcaseCubbies() {
    const span = width - 1.76;
    const height = .45;
    const web = .12;
    const addCubby = (left, right, z, spots) => {
      const w = right - left;
      const x = (left + right) / 2;
      const radius = Math.min(.096, w * .39);
      surface(x, z, w, height, radius, .024, false);
      moldedLiner(x, z, w, height, radius);
      for (const fraction of spots) pinhole(left + w * fraction, z + height / 2);
    };
    addCubby(-span / 2, span / 2, 1.44, [.57 / 2.08, .5, 1.52 / 2.08]);
    const split = (z, portion, leftSpots, rightSpot) => {
      const left = -span / 2;
      const divide = left + (span - web) * portion;
      addCubby(left, divide, z, leftSpots);
      addCubby(divide + web, span / 2, z, [rightSpot]);
    };
    split(.90, .69, [.43 / 1.3524, .85 / 1.3524], .3026 / .6076);
    split(.37, .58, [.43 / 1.1368, .71 / 1.1368], .4132 / .8232);
  }

  surface(0, height / 2, width, height, .112, .018, true);
  if (showcase) showcaseCubbies();
  for (let row = 0; row < 3; row++) {
    const shifted = row % 2;
    const count = showcase ? 2 : columns - shifted;
    for (let column = 0; column < count; column++) {
      const x = showcase
        ? (column * 2 - 1) * (width / 2 - .44 - .05 * shifted)
        : (column + .5 + shifted / 2 - columns / 2) * .74;
      const z = .3265 + row * .59;
      surface(x, z, showcase && shifted ? .54 : .608, .428, .084, .024, false);
    }
  }
  cap(frontRings, faceIndices);
  cap(rearRings, rearIndices);

  // Keep the liner and pinhole materials independent of the enamel frame.
  const groups = [faceIndices, rollIndices, rearIndices];
  if (showcase) groups.push(linerIndices, pinholeIndices);
  const name = `${columns} column ${showcase ? "showcase " : ""}surround · ${segments} profile samples`;
  const count = positions.length / 3;
  for (const [plane, normal, indices] of [[0, 1, faceIndices], [-rear, -1, rearIndices]]) {
    for (const index of indices) {
      assert.equal(positions[index * 3 + 2] + 0, plane);
      assert.equal(normals[index * 3] + 0, 0);
      assert.equal(normals[index * 3 + 1] + 0, 0);
      assert.equal(normals[index * 3 + 2], normal);
    }
  }
  const keys = Array.from({ length: count }, (_, index) =>
    positions.slice(index * 3, index * 3 + 3).map(value => Math.round(value * 1e6)).join(','));
  const use = new Map();
  for (const indices of groups) {
    for (let index = 0; index < indices.length; index += 3) {
      for (let edge = 0; edge < 3; edge++) {
        const key = [keys[indices[index + edge]], keys[indices[index + (edge + 1) % 3]]].sort().join(';');
        use.set(key, (use.get(key) || 0) + 1);
      }
    }
  }
  assert.ok([...use.values()].every(count => count === 2), `${name} produced a nonmanifold seam`);

  function primitive(indices, material) {
    const vertices = [...new Set(indices)];
    const remap = new Map(vertices.map((vertex, index) => [vertex, index]));
    const pack = (values, stride) => Float32Array.from(vertices.flatMap(index => values.slice(index * stride, (index + 1) * stride)));
    const count = vertices.length;
    const position = pack(positions, 3);
    const bounds = [0, 1, 2].map(axis => position.filter((_, index) => index % 3 === axis));
    const attributes = {
      POSITION: accessor(position, count, 5126, 'VEC3', 34962, { min: bounds.map(v => Math.min(...v)), max: bounds.map(v => Math.max(...v)) }),
      NORMAL: accessor(pack(normals, 3), count, 5126, 'VEC3', 34962),
      TEXCOORD_0: accessor(pack(uvs, 2), count, 5126, 'VEC2', 34962),
    };
    const triangles = Uint16Array.from(indices, index => remap.get(index));
    return { attributes, indices: accessor(triangles, triangles.length, 5123, 'SCALAR', 34963), material };
  }

  // These shading groups meet at matching positions and tangent normals. Separate primitives
  // prevent the lightmap and material paths from charting the panel land as a curved receiver.
  const mesh = gltf.meshes.push({ name, primitives: groups.map(primitive) }) - 1;
  const node = gltf.nodes.push({ name, mesh }) - 1;
  gltf.scenes.push({ name, nodes: [node] });
  return { name, count, triangles: groups.reduce((total, indices) => total + indices.length / 3, 0) };
}

const receipts = [];
// Each row of quality settings reuses the same four cabinet widths, in the same order.
for (const [profile, roll] of [[7, 4], [4, 3], [2, 2]]) {
  for (let columns = 3; columns <= 6; columns++) receipts.push(front(columns, profile, roll));
}
gltf.buffers.push({ byteLength });

function chunk(kind, data) {
  const header = Buffer.alloc(8);
  header.writeUInt32LE(data.length, 0);
  header.writeUInt32LE(kind, 4);
  return Buffer.concat([header, data]);
}
const manifest = Buffer.from(JSON.stringify(gltf));
const json = chunk(0x4e4f534a, Buffer.concat([manifest, Buffer.alloc((4 - manifest.length % 4) % 4, 0x20)]));
const binary = chunk(0x004e4942, Buffer.concat(buffers));
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(header.length + json.length + binary.length, 8);
const file = Buffer.concat([header, json, binary]);
const output = showcase ? 'illuminated-display-showcase-surround.glb' : 'illuminated-display-surround.glb';
writeFileSync(resolve(root, output), file);
console.log(JSON.stringify({ bytes: file.length, scenes: receipts }, null, 2));
