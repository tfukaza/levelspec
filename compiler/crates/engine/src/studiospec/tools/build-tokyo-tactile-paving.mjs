// Run with node crates/engine/src/studiospec/tools/build-tokyo-tactile-paving.mjs.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshStandardMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { Earcut } from 'three/src/extras/Earcut.js';

// MLIT illustrates the JIS T 9251 relief profiles and the 300 mm joint-to-joint module.
// https://www.mlit.go.jp/road/road/traffic/bf/kijun/pdf/02-7.pdf#page=17
const inset = 0.001;
const size = 0.3;
const depth = 0.018;
const paver = [
  [inset, inset], [size - inset, inset],
  [size - inset, size - inset], [inset, size - inset],
];

function outline({ x, y, halfRun }, radius, segments) {
  if (!halfRun) {
    return Array.from({ length: segments * 2 }, (_, i) => {
      const angle = Math.PI * i / segments;
      const [nx, ny] = [Math.cos(angle), Math.sin(angle)];
      return [x + radius * nx, y + radius * ny, nx, ny];
    });
  }
  return [-1, 1].flatMap(side => Array.from({ length: segments + 1 }, (_, i) => {
    const angle = Math.PI * (i / segments - Number(side < 0));
    const [nx, ny] = [Math.cos(angle), Math.sin(angle)];
    return [x + radius * nx, y + side * halfRun + radius * ny, nx, ny];
  }));
}

function geometry(directional, coarse) {
  const indicators = directional
    ? Array.from({ length: 4 }, (_, i) => ({ x: 0.0375 + 0.075 * i, y: 0.15, halfRun: 0.1265 }))
    : Array.from({ length: 25 }, (_, i) => ({ x: 0.03 + 0.06 * (i % 5), y: 0.03 + 0.06 * Math.floor(i / 5) }));
  const radius = directional ? 0.0135 : 0.011;
  const segments = coarse ? 4 : 6;
  const profiles = coarse
    ? [[radius, 0, 0], [radius - 0.0025, 0.0025, 1], [radius - 0.005, 0.005, 0]]
    : [[radius, 0, 0], [radius - 0.0007, 0.00065, 0.9], [radius - 0.0041, 0.0045, 0.9], [radius - 0.005, 0.005, 0]];
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  function vertex([x, y, z], [nx, ny, nz], uv = [x, y]) {
    const index = positions.length / 3;
    const length = Math.hypot(nx, ny, nz);
    positions.push(x, z, -y);
    normals.push(nx / length, nz / length, -ny / length);
    uvs.push(...uv);
    return index;
  }

  function plane(outer, holes, z, facing) {
    const points = [...outer];
    const holeStarts = [];
    for (const hole of holes) {
      holeStarts.push(points.length);
      points.push(...hole);
    }
    const corners = points.map(([x, y]) => vertex([x, y, z], [0, 0, facing]));
    const triangles = Earcut.triangulate(points.flatMap(([x, y]) => [x, y]), holeStarts);
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = triangles.slice(i, i + 3).map(index => corners[index]);
      indices.push(a, ...(facing > 0 ? [b, c] : [c, b]));
    }
  }

  plane(paver, indicators.map(mark => outline(mark, radius, segments)), 0, 1);
  plane(paver, [], -depth, -1);
  for (let edge = 0; edge < paver.length; edge++) {
    const [x, y] = paver[edge];
    const [nextX, nextY] = paver[(edge + 1) % paver.length];
    const normal = [nextY - y, x - nextX, 0];
    const start = positions.length / 3;
    const edgeOffset = size * edge;
    for (const [px, py, z, u, v] of [
      [x, y, 0, 0, 0], [x, y, -depth, 0, depth],
      [nextX, nextY, -depth, size - 2 * inset, depth], [nextX, nextY, 0, size - 2 * inset, 0],
    ]) vertex([px, py, z], normal, [edgeOffset + u, size + v]);
    indices.push(start, start + 1, start + 3, start + 1, start + 2, start + 3);
  }

  for (const mark of indicators) {
    const rings = profiles.map(([r, z, slope]) => outline(mark, r, segments).map(([x, y, nx, ny]) =>
      vertex([x, y, z], [nx * slope, ny * slope, 1])));
    for (let ring = 1; ring < rings.length; ring++) {
      const outer = rings[ring - 1];
      const inner = rings[ring];
      for (let i = 0; i < outer.length; i++) {
        const next = (i + 1) % outer.length;
        indices.push(outer[i], outer[next], inner[next], outer[i], inner[next], inner[i]);
      }
    }
    plane(outline(mark, profiles.at(-1)[0], segments), [], 0.005, 1);
  }

  // Attribute splits leave the same closed and consistently wound physical shell.
  const edges = new Map();
  const keys = Array.from({ length: positions.length / 3 }, (_, i) =>
    positions.slice(i * 3, i * 3 + 3).map(Math.fround).join(','));
  for (let triangle = 0; triangle < indices.length; triangle += 3) {
    for (let side = 0; side < 3; side++) {
      const a = keys[indices[triangle + side]];
      const b = keys[indices[triangle + (side + 1) % 3]];
      assert.notEqual(a, b, 'Zero-length triangle edge');
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const [count, direction] = edges.get(key) ?? [0, 0];
      edges.set(key, [count + 1, direction + (a < b ? 1 : -1)]);
    }
  }
  assert.ok([...edges.values()].every(([count, direction]) => count === 2 && direction === 0), 'Tile shell is open or misoriented');

  const result = new BufferGeometry();
  result.setAttribute('position', new Float32BufferAttribute(positions, 3));
  result.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  result.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  result.setIndex(indices);
  return result;
}

// GLTFExporter uses FileReader for binary Blob assembly. These meshes have no embedded images.
globalThis.FileReader = class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};
const material = new MeshStandardMaterial({ name: 'Unglazed tactile ceramic', color: 0xe9bc31, roughness: 0.74 });
const scenes = [false, true].flatMap(coarse => [false, true].map(directional => {
  const scene = new Scene();
  scene.name = `${directional ? 'Directional bars' : 'Warning dots'}${coarse ? ' at distance' : ''}`;
  scene.add(new Mesh(geometry(directional, coarse), material));
  return scene;
}));
const bytes = await new GLTFExporter().parseAsync(scenes, { binary: true });
const target = new URL('../assets/tokyo-office/frontage/tactile-paving.glb', import.meta.url);
writeFileSync(target, Buffer.from(bytes));
