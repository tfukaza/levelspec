/** Exercises production WorldSpec project export and catalog admission in actual Chromium/Wasm. */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import { launchBrowser } from '../../tools/browser.mjs';
import { studioExecutable } from '../../tools/native-executable.mjs';

const output = resolve('generated/verification/authoring-world');
await mkdir(output, { recursive: true });
const studio = studioExecutable();
const grime = PNG.sync.write({ width: 2, height: 2, data: Buffer.from([
  30, 100, 170, 255, 220, 140, 60, 255,
  80, 190, 110, 255, 180, 50, 230, 255,
]) });
const recipe = (image, point = 'uv') => `import { defineMaterial, param, mix, mul, sampleColor, ${point}, vec3 } from "@superspec/material/v1";
import { grime } from "./shared.material";
const tint = param.vec3({ default: vec3(1, 1, 1) });
export default defineMaterial({ base: {
  baseColor: mul(mix(grime(${point}), sampleColor("superspec-material:${image}", ${point}), 0.25), tint),
  roughness: 0.65,
} });
`;
const item = {
  format: 'studiospec-geometry', version: 1, id: 'saved-pipe',
  parameters: { length: { type: 'number', role: 'geometry', default: 1, min: 0.1, max: 4 } },
  parts: [{ id: 'pipe', generator: { kind: 'pipe', length: { parameter: 'length' }, radius: 0.1, wallThickness: 0.02, segments: 8, capped: true } }],
  slots: { surface: { entry: 'saved.material.ts', parameters: { tint: [0.8, 1, 0.7] }, seed: 5 } },
  collision: 'mesh',
};
const placement = x => [[1, 0, 0], [0, 1, 0], [0, 0, 1], [x, 0, 0.2]];
const project = {
  schemaVersion: 1, kind: 'world', entry: 'scene.aml',
  modules: {
    'scene.aml': `<architecture version="1" id="browser-world" name="Authored world parity">
<box id="slab" width="4" depth="2" height="0.2" material="builtin:timber"/>
<box id="trim" position="0 1.5 0" width="4" depth="0.1" height="0.2" material="builtin:timber"/>
</architecture>`,
    'pipe.geometry.json': JSON.stringify(item, null, 2),
    'shared.material.ts': `import { sampleColor } from "@superspec/material/v1";
import type { Vec2, Vec3 } from "@superspec/material/v1";
export const grime = (p: Vec2): Vec3 => sampleColor("grime.png", p);
export const unused = (p: Vec2): Vec3 => sampleColor("superspec-material:rust.png", p);
`,
    'saved.material.ts': recipe('metal.png'),
    'override.material.ts': recipe('sheet.png'),
    'slab.material.ts': recipe('roofing.png', 'surface'),
    'unreferenced.material.ts': 'import { defineMaterial, sampleColor, uv } from "@superspec/material/v1"; export default defineMaterial({ base: { baseColor: sampleColor("superspec-material:rust.png", uv) } });',
  },
  parameters: {}, seed: 7, resolution: 544, profile: 'production', inspection: 'final', mapping: 'object', domain: [1, 1],
  base: { kind: 'swatch' }, target: { scope: 'mesh', enabled: false }, edges: [], gravity: [0, 0, -1],
  world: {
    themePresets: { 'pipe.geometry.json': { length: 1.2 } },
    projectPresets: { 'pipe.geometry.json': { length: 1.4 } },
    items: [
      { id: 'saved', entry: 'pipe.geometry.json', transform: placement(-0.8) },
      { id: 'override', entry: 'pipe.geometry.json', parameters: { length: 1.8 }, transform: placement(0.8),
        slots: { surface: { entry: 'override.material.ts', parameters: { tint: [1, 0.6, 0.9] }, seed: 11 } } },
    ],
    materials: [{ objects: ['slab'], entry: 'slab.material.ts', parameters: { tint: [0.7, 0.8, 1] }, seed: 13, mapping: 'metric' }],
  },
};
const projectPath = resolve(output, 'world.project.json');
await writeFile(projectPath, JSON.stringify({ ...project, assets: { 'grime.png': grime.toString('base64') } }, null, 2));
// PNG textures on both sides: the native exporter stores KTX2 unless asked, and the session's `export_project` stores PNG.
// Native production publication may bake maps in f32 on a GPU, which can move a channel by one;
// the CPU reference backend is the arithmetic the Wasm session shares (docs/EXPORTS.md).
const { stdout: native } = await promisify(execFile)(studio, ['glb', projectPath, '--textures', 'png'], {
  encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, SUPERSPEC_MATERIAL_BACKEND: 'cpu' },
});
await writeFile(resolve(output, 'native.glb'), native);

const expectedCatalog = ['metal.png', 'roofing.png', 'sheet.png', 'timber.png'].map(name => `superspec-material:${name}`).sort();
// Image materials also name their distance alternatives (`timber-lod128.png`); preflight admits a family as one source.
const family = names => [...new Set(names.map(name => name.replace(/-lod\d+\.png$/, '.png')))].sort();
const catalog = Object.fromEntries(await Promise.all(expectedCatalog.flatMap(name => [name, name.replace(/\.png$/, '-lod128.png')]).map(async name =>
  [name, Array.from(await readFile(resolve('crates/engine/src/materialspec/assets/images', name.slice('superspec-material:'.length))))])));
const root = resolve('generated/wasm');
const server = createServer(async (request, response) => {
  try {
    const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (name === '/') { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>World project parity</title>'); return; }
    const path = resolve(root, `.${name}`);
    if (!path.startsWith(root + sep)) { response.writeHead(403).end(); return; }
    response.setHeader('Content-Type', extname(path) === '.wasm' ? 'application/wasm' : 'text/javascript');
    response.end(await readFile(path));
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await launchBrowser();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/?starter=room`);
  const result = await page.evaluate(async ({ project, catalog, grime }) => {
    const engine = await import('/superspec_wasm.js');
    await engine.default({ module_or_path: '/superspec_wasm_bg.wasm' });
    const session = new engine.Authoring();
    try {
      const preview = JSON.parse(session.build(JSON.stringify({ kind: 'material', entry: 'preview.material.ts', source: 'import { defineMaterial, vec3 } from "@superspec/material/v1"; export default defineMaterial({ base: { baseColor: vec3(0.4) } });', resolution: 16 }), 0));
      if (!preview.success) throw new Error(JSON.stringify(preview));
      const before = Array.from(session.packet());
      const encoded = JSON.stringify(project);
      const discovered = JSON.parse(session.project_library_assets(encoded));
      const geometryOnly = JSON.parse(session.project_library_assets(encoded, true));
      const itemWithCompanions = JSON.parse(project.modules["pipe.geometry.json"]);
      itemWithCompanions.slots.surface.entry = "builtin:concrete";
      const composed = { ...project, schemaVersion: 1, kind: "material", entry: "saved.material.ts",
        modules: { ...project.modules, "pipe.geometry.json": JSON.stringify(itemWithCompanions) },
        models: [{ id: "pipe", kind: "geometry", entry: "pipe.geometry.json" }],
        materials: [{ id: "finish", entry: "saved.material.ts", seed: 7, parameters: {}, meshes: [] }],
      };
      const composedSource = JSON.stringify(composed);
      const composedGeometry = JSON.parse(session.project_library_assets(composedSource, true));
      const composedAll = JSON.parse(session.project_library_assets(composedSource));
      const overriddenOnly = structuredClone(project);
      overriddenOnly.world.items = overriddenOnly.world.items.filter(item => item.id === 'override');
      const overrideCatalog = JSON.parse(session.project_library_assets(JSON.stringify(overriddenOnly)));
      for (const name of discovered) {
        if (!catalog[name]) throw new Error(`Unexpected catalog dependency ${name}`);
        session.set_asset(name, Uint8Array.from(catalog[name]));
      }
      let failure;
      try { session.export_project(encoded, 0); }
      catch (error) { failure = JSON.parse(String(error)); }
      const afterFailure = Array.from(session.packet());
      session.set_asset('grime.png', Uint8Array.from(grime));
      const glb = Array.from(session.export_project(encoded, 0));
      const after = Array.from(session.packet());
      return { discovered, geometryOnly, composedGeometry, composedAll, overrideCatalog, failure, before, afterFailure, after, glb };
    } finally { session.free(); }
  }, { project, catalog, grime: Array.from(grime) });
  assert.deepEqual(errors, []);
  assert.deepEqual(family(result.geometryOnly), ["superspec-material:timber.png"], "AML geometry dependencies still reach shading.");
  assert.deepEqual(family(result.composedGeometry), ["superspec-material:concrete-shared-normal.png", "superspec-material:concrete-shared.png"],
    "ItemSpec geometry requires its baked companions and leaves recipe samples for renderer binding.");
  assert.deepEqual(family(result.composedAll), family([...result.composedGeometry, "superspec-material:metal.png"]));
  assert.deepEqual(family(result.discovered), expectedCatalog, 'World preflight finds each active catalog source without loading unrelated modules or uncalled helpers.');
  assert.deepEqual(family(result.overrideCatalog), expectedCatalog.filter(name => name !== 'superspec-material:metal.png'), 'Explicit placement slots replace saved finish dependencies; unused original finishes are not preloaded.');
  assert.ok(result.failure?.some(error => error.message.includes('grime.png') && typeof error.sourceName === 'string' && error.line >= 1), 'A missing shared image produces a source-linked project diagnostic.');
  assert.deepEqual(result.afterFailure, result.before, 'Failed world export retains the accepted preview.');
  assert.deepEqual(result.after, result.before, 'Successful world export retains the accepted preview.');
  const actual = Buffer.from(result.glb);
  await writeFile(resolve(output, 'wasm.glb'), actual);
  assert.equal(actual.length, native.length, 'World native/Wasm GLB lengths match.');
  const difference = actual.findIndex((value, index) => value !== native[index]);
  assert.equal(difference, -1, `World native/Wasm GLBs differ at byte ${difference}.`);
  assert.equal(actual.subarray(0, 4).toString(), 'glTF');
  assert.equal(actual.readUInt32LE(8), actual.length);
  const gltf = JSON.parse(actual.subarray(20, 20 + actual.readUInt32LE(12)).toString());
  for (const owner of ['item/saved', 'item/override']) {
    const nodes = gltf.nodes.filter(node => node.extras?.objectId === owner);
    assert.ok(nodes.length > 0 && nodes.every(node => node.extras.collidable === true));
    assert.ok(nodes.every(node => Number.isInteger(node.extras.source.offset) && node.extras.source.line >= 1));
  }
  const finish = owner => {
    const node = gltf.nodes.find(node => node.extras?.objectId === owner);
    const primitive = gltf.meshes[node.mesh].primitives[0];
    const material = gltf.materials[primitive.material];
    const image = gltf.images[gltf.textures[material.pbrMetallicRoughness.baseColorTexture.index].source];
    const view = gltf.bufferViews[image.bufferView];
    const start = 28 + actual.readUInt32LE(12) + (view.byteOffset ?? 0);
    return PNG.sync.read(actual.subarray(start, start + view.byteLength));
  };
  const savedFinish = finish('item/saved');
  const slabFinish = finish('slab');
  assert.ok(Math.max(savedFinish.width, savedFinish.height) > 512 && Math.max(slabFinish.width, slabFinish.height) > 512,
    'The saved Production profile sizes the item and surface atlases past the Preview ceiling.');
  assert.notDeepEqual(savedFinish.data, finish('item/override').data, 'Saved and explicit override finishes produce distinct baked color channels.');
  const slab = gltf.nodes.filter(node => node.extras?.objectId === 'slab');
  assert.ok(slab.length > 0 && slab.every(node => node.extras.collidable === false), 'Structural render meshes remain distinct from canonical collision meshes.');
  const metadata = gltf.extras.superspec;
  assert.equal(metadata.sourceAxes, 'right-handed-z-up');
  assert.equal(metadata.units, 'meters');
  assert.equal(metadata.geometryValidation, 'not-run');
  const owners = new Set(metadata.architecture.objects.map(object => object.id));
  for (const id of ['slab', 'trim', 'item/saved', 'item/override']) assert.ok(owners.has(id), `Source owner ${id} survives export.`);
  const evidence = { browser: 'Chromium', equal: true, bytes: actual.length,
    sha256: createHash('sha256').update(actual).digest('hex'), catalog: result.discovered, overriddenOnlyCatalog: result.overrideCatalog,
    collidableItemOwners: ['item/saved', 'item/override'], missingImageRecovery: true, acceptedPreviewPreserved: true };
  await writeFile(resolve(output, 'parity.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log(`World project native/Chromium-Wasm parity passed: ${evidence.bytes} identical GLB bytes, SHA-256 ${evidence.sha256}.`);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
