import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { nativeExecutable } from '../tools/native-executable.mjs';

const cli = nativeExecutable('superspec', process.env.RUST_CLI);
const root = resolve('generated/teal-bundle');
await mkdir(root, { recursive: true });
const directory = await mkdtemp(join(root, 'run-'));
const run = promisify(execFile);

async function measure(count) {
  const source = join(directory, `tower-${count}.aml`);
  const buildings = Array.from({ length: count }, (_, n) =>
    `<object id="tower-${n}" src="@standard/teal-tower.prefab.json"
               position="${(n % 4) * 100} ${Math.floor(n / 4) * 100} 0" rotation="0 0 ${n * 90}"/>`);
  await writeFile(source, `<architecture version="1" id="teal-bundle">${buildings.join('\n')}</architecture>`);
  // Measure shared geometry and finished MaterialSpec maps without baking a
  // separate set of scene-specific lightmap charts for each placement.
  const { stdout: bytes } = await run(cli, ['glb', source, '--no-uv', '--textures', 'png'], {
    encoding: 'buffer', maxBuffer: 384 * 1024 ** 2, timeout: 240_000, windowsHide: true,
  });
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const glb = JSON.parse(bytes.toString('utf8', 20, jsonEnd));
  const bin = bytes.subarray(jsonEnd + 8);
  const streamInventory = ids => {
    const streams = ids.map(id => {
      const { byteOffset = 0, byteLength } = glb.bufferViews[id];
      const hash = createHash('sha256').update(bin.subarray(byteOffset, byteOffset + byteLength)).digest('hex');
      return [hash, byteLength];
    });
    return {
      bytes: streams.reduce((sum, [, length]) => sum + length, 0),
      hashes: [...new Set(streams.map(([hash]) => hash))].sort(),
    };
  };
  const primitives = glb.meshes.flatMap(mesh => mesh.primitives);
  const geometryViews = new Set(primitives.flatMap(primitive => [primitive.indices, ...Object.values(primitive.attributes)])
    .filter(index => index !== undefined).map(index => glb.accessors[index].bufferView));
  const geometry = streamInventory([...geometryViews]);
  const images = streamInventory(glb.images.map(image => image.bufferView));
  const batches = glb.nodes.map(node => node.extensions?.EXT_mesh_gpu_instancing?.attributes.TRANSLATION)
    .filter(accessor => accessor !== undefined).map(accessor => glb.accessors[accessor].count);
  const placementBytes = bytes.length - geometry.bytes - images.bytes;
  return { count, bytes: bytes.length, geometry, images, placementBytes, batches };
}

const reference = await measure(1);
assert.ok(reference.batches.some(count => count > 10), 'The reference curtain wall must use a real GPU instance batch.');
assert.ok(reference.geometry.hashes.length > 20 && reference.images.hashes.length > 5, 'Expected the finished facade and podium kit.');
const reports = [reference];
for (const size of [4, 16]) {
  const repeat = await measure(size);
  for (const [kind, message] of [
    ['geometry', 'Repeated tower geometry must share the same delivered streams.'],
    ['images', 'Repeated towers must share the same encoded material maps.'],
  ]) {
    assert.equal(repeat[kind].bytes, reference[kind].bytes, message);
    assert.equal(repeat[kind].hashes.length, reference[kind].hashes.length, message);
    assert.ok(repeat[kind].hashes.every((hash, index) => hash === reference[kind].hashes[index]), message);
  }
  assert.ok(repeat.placementBytes > reference.placementBytes, 'Repeated towers keep their own transforms and ownership.');
  reports.push(repeat);
}
console.table(reports.map(({ count, bytes, geometry, images, placementBytes, batches }) => ({
  count, bytes, geometryBytes: geometry.bytes, imageBytes: images.bytes, placementBytes, batches: batches.length,
})));
