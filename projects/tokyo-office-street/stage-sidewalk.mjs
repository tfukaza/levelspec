import { buildSidewalk, prefix, tactile, cover, bollard } from "./sidewalk.ts";
import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, resolve } from 'node:path';
import { libraryAssets, withLibraryImports } from '../../compiler/tools/libraries.mjs';

const [source, output] = process.argv.slice(2).map(argument => resolve(argument));
assert(source && output && source !== output, 'Pass the existing Tokyo office Studio project directory and a separate output directory.');
const load = async file => JSON.parse(await readFile(file, 'utf8'));
const save = (file, data) => writeFile(file, JSON.stringify(data, null, 2) + '\n');
const project = await load(join(source, 'project.studio.json'));
const composition = await load(join(source, project.composition));
const {aml, items} = buildSidewalk(await readFile(join(source, project.entry), "utf8"));
composition.world.items.push(...items);

const catalog = new Map(libraryAssets().map(({ key, path }) => [key, path]));
const facadePanels = `${prefix}facade-panels.material.ts`;
assert(catalog.has(facadePanels), `Missing catalog entry ${facadePanels}`);
composition.modules[facadePanels] = await readFile(catalog.get(facadePanels), 'utf8');
const refreshed = new Set([tactile, cover, bollard,
  `${prefix}banded-corner.geometry.json`, `${prefix}frontage/banded-corner-forecourt.geometry.json`,
  `${prefix}frontage/silver-slab-frontage.geometry.json`, `${prefix}service-roof-block.geometry.json`]);
const companions = new Map();
const entryDirectory = posix.dirname(project.entry);
for (const key of refreshed) {
  assert(catalog.has(key), `Missing catalog entry ${key}`);
  let text = await readFile(catalog.get(key), 'utf8');
  const item = JSON.parse(text);
  for (const { generator } of item.parts) {
    if (generator.kind === 'item' && generator.entry.startsWith(prefix) && !composition.modules[generator.entry]) {
      refreshed.add(generator.entry);
    }
  }
  for (const binding of [...Object.values(item.slots ?? {}), ...Object.values(item.layers ?? {}).flat()]) {
    if (catalog.has(binding.entry) && !composition.modules[binding.entry]) {
      composition.modules[binding.entry] = await readFile(catalog.get(binding.entry), 'utf8');
    }
  }
  for (const [reference] of text.matchAll(/(?:@standard\/tokyo-office\/|\.\.?\/)[^"\n]+\.(?:png|jpg|glb)(?=")/g)) {
    const asset = reference.startsWith('.') ? posix.join(posix.dirname(key), reference) : reference;
    assert(catalog.has(asset), `Missing catalog companion ${asset}`);
    const name = basename(asset);
    assert(!companions.has(name) || companions.get(name) === catalog.get(asset), `Conflicting companion ${name}`);
    companions.set(name, catalog.get(asset));
    project.assets[name] ??= posix.join(entryDirectory, name);
    text = text.replaceAll(reference, name);
  }
  composition.modules[key] = text;
}
composition.modules = withLibraryImports(composition.modules);

await mkdir(join(output, entryDirectory), { recursive: true });
for (const [name, path] of Object.entries(project.assets)) {
  await mkdir(dirname(join(output, path)), { recursive: true });
  await copyFile(companions.get(name) ?? join(source, path), join(output, path));
}
const settingsPath = join(output, project.assets['.superspec-project-settings.json']);
const settings = await load(settingsPath);
const { views } = await load(new URL('./sidewalk.views.json', import.meta.url));
settings.views.unshift(...views);
await save(settingsPath, settings);
await writeFile(join(output, project.entry), aml);
await save(join(output, project.composition), composition);
await save(join(output, 'project.studio.json'), { ...project, lighting: null });
console.log(`Staged ${composition.world.items.length} placements in ${output}`);
