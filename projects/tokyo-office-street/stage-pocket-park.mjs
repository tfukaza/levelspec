import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { libraryAssets, withLibraryImports } from '../../../superspec/tools/libraries.mjs';

const destination = process.argv[2];
assert(destination, 'Pass a generated directory for the pocket park Studio project.');
const output = resolve(destination);
const authored = name => new URL(name, import.meta.url);
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const save = (name, record) => writeFile(join(output, name), JSON.stringify(record, null, 2) + '\n');
const placements = await readJson(authored('pocket-park.items.json'));
const views = await readJson(authored('pocket-park.views.json'));
const catalog = new Map(libraryAssets().map(({key, path}) => [key, path]));
const modules = {};
const files = new Map();

function companion(name, source) {
  assert(!files.has(name) || files.get(name) === source, `Conflicting companion ${name}`);
  files.set(name, source);
}

function libraryFile(key) {
  const file = catalog.get(key);
  assert(file, `Missing catalog entry ${key}`);
  return file;
}

const requiredItems = new Set(placements.map(item => item.entry));
for (const entry of requiredItems) {
  let source = await readFile(libraryFile(entry), 'utf8');
  const item = JSON.parse(source);
  for (const {generator} of item.parts) {
    if (generator.kind === 'item') {
      requiredItems.add(generator.entry.startsWith('.')
        ? posix.join(posix.dirname(entry), generator.entry) : generator.entry);
    }
  }
  const bindings = [...Object.values(item.slots ?? {}), ...Object.values(item.layers ?? {}).flat()];
  for (const {entry: material} of bindings) {
    if (material?.startsWith('@') && !modules[material]) modules[material] = await readFile(libraryFile(material), 'utf8');
  }
  for (const [, reference] of source.matchAll(/"((?:@|\.\.\/|\.\/)[^"\n]+\.(?:png|jpe?g|webp|glb))"/g)) {
    const key = reference.startsWith('.') ? posix.join(posix.dirname(entry), reference) : reference;
    const name = basename(key);
    companion(name, libraryFile(key));
    source = source.replaceAll(reference, name);
  }
  modules[entry] = source;
}

const azaleaFolder = '@standard/trees/painterly';
const azaleaEntry = 'plants/kurume-azalea.tree.json';
const azaleaTexture = 'kurume-azalea-sprig.png';
const azaleaSource = await readFile(libraryFile(`${azaleaFolder}/kurume-azalea.tree.json`), 'utf8');
companion(`plants/${azaleaTexture}`, libraryFile(`${azaleaFolder}/${azaleaTexture}`));
companion('pocket-park.lighting.ts', authored('pocket-park.lighting.ts'));
await mkdir(output, {recursive:true});
for (const [name, source] of files) {
  const target = join(output, name);
  await mkdir(dirname(target), {recursive:true});
  await copyFile(source, target);
}
// The saved scene carries the same leaf image beside its editable plant source.
await writeFile(join(output, azaleaEntry), azaleaSource.replaceAll(`${azaleaFolder}/${azaleaTexture}`, `./${azaleaTexture}`));

const items = placements.map(({id, entry, position, yaw = 0}) => {
  const angle = yaw * Math.PI / 180;
  const x = Math.cos(angle), y = Math.sin(angle);
  return {id, entry, transform:[[x, y, 0], [-y, x, 0], [0, 0, 1], position]};
});
const entry = 'pocket-park.aml';
const composition = '.superspec-composition.json';
const settings = '.superspec-project-settings.json';
await copyFile(authored(entry), join(output, entry));
await save(settings, {views});
await save(composition, {
  schemaVersion:1, kind:'world', entry, seed:7, parameters:{}, resolution:256, profile:'production',
  mapping:'metric', inspection:'final', domain:[1,1], base:{kind:'swatch'}, target:{scope:'mesh',enabled:false},
  modules:withLibraryImports(modules), world:{items},
});
const assets = Object.fromEntries([...files.keys(), azaleaEntry, settings].map(name => [name, name]));
await save('project.studio.json', {schemaVersion:1, kind:'world', entry, composition, assets, lighting:null});
console.log(`Staged ${items.length} placements in ${output}`);
