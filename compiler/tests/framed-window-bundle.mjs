import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { nativeExecutable } from '../tools/native-executable.mjs';
import { buildFramedWindow } from '../plugins/buildings/framed-window.ts';

const cli = nativeExecutable('superspec', process.env.RUST_CLI);
const root = resolve('generated/framed-window-bundle');
await mkdir(root, { recursive: true });
const directory = await mkdtemp(join(root, 'run-'));
const run = promisify(execFile);
const prefab = buildFramedWindow({parameters:{width:14.4,depth:10.4,floors:2},context:{},seed:1,signal:new AbortController().signal});
await writeFile(join(directory, 'office.prefab.json'),JSON.stringify(prefab));

async function exportBuildings(count) {
  const entries = Array.from({ length: count }, (_, index) =>
    `<object id="office-${index}" src="office.prefab.json" position="${index * 25} 0 0" rotation="0 0 ${index * 90}"/>`,
  );
  const path = join(directory, `office-${count}.aml`);
  await writeFile(path, `<architecture version="1" id="framed-bundle">${entries.join('\n')}</architecture>`);
  const { stdout: bytes } = await run(cli, ['glb', path, '--no-uv', '--textures', 'png'], {
    encoding: 'buffer', maxBuffer: 128 * 1024 ** 2, timeout: 180_000, windowsHide: true,
  });
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  const jsonEnd = 20 + bytes.readUInt32LE(12);
  const gltf = JSON.parse(bytes.toString('utf8', 20, jsonEnd));
  const binary = bytes.subarray(jsonEnd + 8);
  const hashes = indexes => new Set(indexes.map(index => {
    const { byteOffset = 0, byteLength } = gltf.bufferViews[index];
    return createHash('sha256').update(binary.subarray(byteOffset, byteOffset + byteLength)).digest('hex');
  }));
  const primitives = gltf.meshes.flatMap(mesh => mesh.primitives);
  const geometry = hashes(primitives.flatMap(primitive => [primitive.indices, ...Object.values(primitive.attributes)])
    .filter(index => index !== undefined).map(index => gltf.accessors[index].bufferView));
  const images = hashes(gltf.images.map(image => image.bufferView));
  const owners = new Set(gltf.nodes.map(node => node.extras?.objectId).filter(id => id?.startsWith('office-')));
  return { bytes: bytes.length, geometry, images, owners, nodes: gltf.nodes.length };
}

const single = await exportBuildings(1);
const repeated = await exportBuildings(4);
assert.ok(single.geometry.size > 20 && single.images.size > 20, 'The scene must contain the full finished office kit.');
assert.equal(repeated.geometry.size, single.geometry.size, 'Rigid placements must reuse the delivered geometry streams.');
assert.ok([...single.geometry].every(hash => repeated.geometry.has(hash)), 'Repeated geometry must retain its bytes.');
assert.equal(repeated.images.size, single.images.size, 'Rigid placements must reuse the encoded material maps.');
assert.ok([...single.images].every(hash => repeated.images.has(hash)), 'Repeated material maps must retain their bytes.');
assert.ok(repeated.nodes > single.nodes && repeated.owners.size > single.owners.size, 'Placements retain distinct ownership.');
console.log(`Framed Window · ${single.geometry.size} geometry streams and ${single.images.size} images shared · ${single.bytes} → ${repeated.bytes} bytes`);
