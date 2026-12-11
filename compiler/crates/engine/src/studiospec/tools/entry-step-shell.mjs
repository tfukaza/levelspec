import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { Earcut } from 'three/src/extras/Earcut.js';

// Write one closed cast stair or landing with metric face charts and blind pockets.
export function writeEntryStepShell({ width, depth, nose, steps, generator, shellName, materialName, jointMaterial, target }) {
  // Clockwise in the run/height plane. The one-piece cheek closes this entire section.
  const section = [[0, 0]];
  for (const [index, step] of steps.entries()) {
    if (index > 0) section.push([step.run, steps[index - 1].rise]);
    const stepNose = step.nose ?? nose;
    section.push([step.run, step.rise - stepNose], [step.run + stepNose, step.rise]);
  }
  section.push([depth, steps.at(-1).rise], [depth, 0]);

  const at = (index, offset = 0) => (index + offset + section.length) % section.length;
  const subtract = (a, b) => a.map((value, axis) => value - b[axis]);
  const dot = (a, b) => a.reduce((sum, value, axis) => sum + value * b[axis], 0);
  const cross = ([ax, ay, az], [bx, by, bz]) =>
    [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const unit = vector => {
    const length = Math.hypot(...vector);
    assert.ok(length > 1e-9, 'Face basis has zero length');
    return vector.map(value => value / length);
  };
  const normalOf = ([a, b, c]) => unit(cross(subtract(b, a), subtract(c, a)));
  const inGlb = ([x, y, z]) => [x, z, -y];
  const faceNormal = section.map((point, index) => {
    const [run, rise] = subtract(section[at(index, 1)], point);
    return unit([-rise, run]);
  });
  // Keep the rear bearing and the underside square. Round exposed edges of the cheek.
  const setback = section.map((_, index) => index < section.length - 2 ? nose : 0);
  const cheek = section.map(([y, z], index) => {
    const previous = at(index, -1);
    const [a, b] = faceNormal[previous];
    const [c, d] = faceNormal[index];
    const r = setback[previous];
    const s = setback[index];
    const determinant = a * d - b * c;
    assert.ok(Math.abs(determinant) > 1e-9, 'Consecutive section edges must turn');
    return [y + (-r * d + b * s) / determinant, z + (-a * s + r * c) / determinant];
  });

  const faces = [];
  function face(outer, outward, holes = [], material = 0) {
    const normal = unit(outward);
    const origin = outer[0];
    const u = unit(subtract(outer[1], origin));
    const v = cross(normal, u);
    const points = outer.concat(...holes);
    const uv = points.map(point => {
      const relative = subtract(point, origin);
      assert.ok(Math.abs(dot(relative, normal)) < 1e-8, 'Stair face is not planar');
      return [dot(relative, u), dot(relative, v)];
    });
    const holeStarts = [];
    let start = outer.length;
    for (const hole of holes) {
      holeStarts.push(start);
      start += hole.length;
    }
    const indices = Earcut.triangulate(uv.flat(), holeStarts);
    assert.ok(indices.length >= 3, 'Stair face has no triangles');
    for (let i = 0; i < indices.length; i += 3) {
      const n = normalOf(indices.slice(i, i + 3).map(index => points[index]));
      if (dot(n, normal) < 0) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
    }
    faces.push({ points, normal, uv, indices, material });
  }

  const rectangle = (x, y, z, w, d) => [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]];
  const pocketTops = new Map();
  for (const { rise, pocket, joints = [] } of steps) {
    const recesses = pocket ? [pocket, ...joints] : joints;
    const tops = [];
    for (const aperture of recesses) {
      const { x, y, width, depth, recess } = aperture;
      const top = rectangle(x, y, rise, width, depth);
      const bed = rectangle(x, y, rise - recess, width, depth);
      tops.push(top);
      face(bed, [0, 0, 1], [], aperture === pocket ? 0 : 1);
      const inward = [[0, 1, 0], [-1, 0, 0], [0, -1, 0], [1, 0, 0]];
      for (let i = 0; i < top.length; i++) {
        const next = (i + 1) % top.length;
        face([top[i], top[next], bed[next], bed[i]], inward[i]);
      }
    }
    if (tops.length) pocketTops.set(rise, tops);
  }

  for (const [index, a] of section.entries()) {
    const next = at(index, 1);
    const b = section[next];
    const outward = [0, ...faceNormal[index]];
    const footprint = [[nose, ...a], [width - nose, ...a], [width - nose, ...b], [nose, ...b]];
    const pockets = outward[2] === 1 ? pocketTops.get(a[1]) ?? [] : [];
    for (const pocket of pockets) {
      assert.ok(pocket.every(([x, y]) => x > nose && x < width - nose && y > a[0] && y < b[0]),
        'Recess must stay inside its tread');
    }
    face(footprint, outward, pockets);
    for (const [xOutside, xInside, direction] of [[0, nose, -1], [width, width - nose, 1]]) {
      const shoulder = [[xOutside, ...cheek[index]], [xInside, ...a], [xInside, ...b], [xOutside, ...cheek[next]]];
      let normal = normalOf(shoulder);
      if (dot(normal, [direction, ...faceNormal[index]]) < 0) normal = normal.map(value => -value);
      face(shoulder, normal);
    }
  }
  face(cheek.map(point => [0, ...point]), [-1, 0, 0]);
  face(cheek.map(point => [width, ...point]), [1, 0, 0]);

  // Preserve a common UV scale across the unbaked charts. Metric MaterialSpec can repack
  // these exact physical faces when it selects its delivery texel density.
  const gutter = 0.02;
  const atlasWidth = 2 * width + 4 * gutter;
  let atlasX = gutter;
  let atlasY = gutter;
  let rowHeight = 0;
  const points = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const jointIndices = [];
  for (const { normal, points: vertices, uv, indices: faceIndices, material } of faces) {
    const min = [0, 1].map(axis => Math.min(...uv.map(pair => pair[axis])));
    const max = [0, 1].map(axis => Math.max(...uv.map(pair => pair[axis])));
    const [chartWidth, chartHeight] = subtract(max, min);
    if (atlasX + chartWidth + gutter > atlasWidth) {
      atlasX = gutter;
      atlasY += rowHeight + gutter;
      rowHeight = 0;
    }
    const offset = points.length;
    points.push(...vertices.map(inGlb));
    normals.push(...vertices.map(() => inGlb(normal)));
    uvs.push(...uv.map(([x, y]) => [atlasX + x - min[0], atlasY + y - min[1]]));
    const primitiveIndices = material === 0 ? indices : jointIndices;
    primitiveIndices.push(...faceIndices.map(index => offset + index));
    atlasX += chartWidth + gutter;
    rowHeight = Math.max(rowHeight, chartHeight);
  }
  const atlasSize = Math.max(atlasWidth, atlasY + rowHeight + gutter);

  // glTF splits hard normals and UV seams into distinct attribute vertices. In
  // position space the whole stair must be one closed, consistently wound shell.
  const vertexKeys = points.map(position => position.map(Math.fround).join(','));
  const edges = new Map();
  const links = new Map();
  const shellIndices = [...indices, ...jointIndices];
  assert.ok(!jointIndices.length || jointMaterial, 'Recessed joints require a mortar finish');
  for (let i = 0; i < shellIndices.length; i += 3) {
    const triangle = shellIndices.slice(i, i + 3).map(index => vertexKeys[index]);
    for (let j = 0; j < 3; j++) {
      const a = triangle[j];
      const b = triangle[(j + 1) % 3];
      assert.notEqual(a, b, 'Zero-length triangle edge after export');
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const usage = edges.get(key) ?? [0, 0];
      usage[0]++;
      usage[1] += a < b ? 1 : -1;
      edges.set(key, usage);
      if (!links.has(a)) links.set(a, new Set());
      links.get(a).add(b);
    }
  }
  const unmatched = [...edges].filter(([, [count, direction]]) => count !== 2 || direction !== 0);
  assert.deepEqual(unmatched.slice(0, 4), [], 'Stair shell has an open, nonmanifold or misoriented edge');
  const reached = new Set();
  const pending = [vertexKeys[0]];
  while (pending.length) {
    const vertex = pending.pop();
    if (reached.has(vertex)) continue;
    reached.add(vertex);
    pending.push(...links.get(vertex));
  }
  assert.equal(reached.size, links.size, 'Stair shell has a disconnected component');

  const gltf = {
    asset: { version: '2.0', generator },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: shellName, mesh: 0 }],
    meshes: [],
    materials: [{ name: materialName, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.74 } }],
    bufferViews: [],
    accessors: [],
    buffers: [],
  };
  const chunks = [];
  let offset = 0;
  function accessor(values, componentType, type, count, target, bounds = {}) {
    const bytes = Buffer.from(values.buffer, values.byteOffset, values.byteLength);
    const padding = Buffer.alloc((4 - bytes.length % 4) % 4);
    const bufferView = gltf.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target }) - 1;
    chunks.push(bytes, padding);
    offset += bytes.length + padding.length;
    return gltf.accessors.push({ bufferView, componentType, type, count, ...bounds }) - 1;
  }
  const positionAccessor = accessor(new Float32Array(points.flat()), 5126, 'VEC3', points.length, 34962, {
    min: [0, 1, 2].map(axis => Math.min(...points.map(point => Math.fround(point[axis])))),
    max: [0, 1, 2].map(axis => Math.max(...points.map(point => Math.fround(point[axis])))),
  });
  const normalAccessor = accessor(new Float32Array(normals.flat()), 5126, 'VEC3', points.length, 34962);
  const uvAccessor = accessor(new Float32Array(uvs.flat().map(value => value / atlasSize)), 5126, 'VEC2', points.length, 34962);
  const indexAccessor = accessor(new Uint16Array(indices), 5123, 'SCALAR', indices.length, 34963);
  const attributes = { POSITION: positionAccessor, NORMAL: normalAccessor, TEXCOORD_0: uvAccessor };
  const primitives = [{ attributes, indices: indexAccessor, material: 0 }];
  if (jointIndices.length) {
    gltf.materials.push({ name: jointMaterial, pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.86 } });
    const jointAccessor = accessor(new Uint16Array(jointIndices), 5123, 'SCALAR', jointIndices.length, 34963);
    primitives.push({ attributes, indices: jointAccessor, material: 1 });
  }
  gltf.meshes.push({ primitives });
  gltf.buffers.push({ byteLength: offset });
  const metadata = Buffer.from(JSON.stringify(gltf));
  const paddedMetadata = Buffer.concat([metadata, Buffer.alloc((4 - metadata.length % 4) % 4, 0x20)]);
  const header = Buffer.alloc(12);
  header.write('glTF', 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + paddedMetadata.length + offset, 8);
  const chunkHeader = (size, type) => {
    const bytes = Buffer.alloc(8);
    bytes.writeUInt32LE(size, 0);
    bytes.writeUInt32LE(type, 4);
    return bytes;
  };
  writeFileSync(target, Buffer.concat([header, chunkHeader(paddedMetadata.length, 0x4e4f534a), paddedMetadata, chunkHeader(offset, 0x004e4942), ...chunks]));
  return { weldedVertices: links.size, triangles: shellIndices.length / 3 };
}
