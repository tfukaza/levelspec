import assert from 'node:assert/strict';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { libraryAssets, withLibraryImports } from '../../../../../tools/libraries.mjs';
import { framedEnvelope } from './framed-window-envelope.mjs';
import { framedFrontage } from './framed-window-frontage.mjs';

const catalogPrefix = '@standard/tokyo-office/framed-kit/';
const originalEntry = '@standard/tokyo-office/framed-window-block.geometry.json';
const originalId = 'framed-window-block';
const pavingEntry = `${catalogPrefix}forecourt-paving.geometry.json`;
const transformAt = position => [[1, 0, 0], [0, 1, 0], [0, 0, 1], position];
const load = async file => JSON.parse(await readFile(file, 'utf8'));
const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');

function mounted(item, origin) {
  const [x, y, z, translation] = item.transform;
  return { ...item, transform: [x, y, z, translation.map((metres, axis) => metres + origin[axis])] };
}

function assembly(origin, remix) {
  const envelope = framedEnvelope(remix ? { bayCount: 8, officeFloors: 5 } : {});
  const { collision, items, width, depth, height } = envelope;
  const foundation = items.find(item => item.entry.endsWith('/stone-foundation.geometry.json'));
  assert.ok(foundation, 'Missing foundation');
  const { transform, entry, parameters } = foundation;
  assert.deepEqual(transform.slice(0, 3), transformAt([0, 0, 0]).slice(0, 3), 'The foundation datum must use the building axes.');
  const proxy = {
    format: 'studiospec-geometry', version: 1, id: 'tokyo-framed-window-block', bakedLighting: 'surface',
    parts: [{ id: 'foundation', generator: { kind: 'item', entry, parameters },
      placement: { position: transform[3] } }],
    collision,
  };
  const frontage = framedFrontage({ drain: remix ? 'recessed' : 'original' });
  const kit = [
    { id: originalId, entry: originalEntry, transform: transformAt(origin) },
    ...[...items.filter(item => item !== foundation), ...frontage].map(item => mounted(item, origin)),
  ];
  const paving = remix ? [
    { id: 'forecourt-paving-west', entry: pavingEntry, parameters: { width: 6.24 }, transform: transformAt([35.2, 3, 0]) },
    { id: 'forecourt-paving-east', entry: pavingEntry, parameters: { width: 9.36 }, transform: transformAt([41.44, 3, 0]) },
  ] : [];
  return { proxy, kit: [...kit, ...paving], width, depth, height };
}

async function stageModules(project, composition, target, roots) {
  const catalog = new Map(libraryAssets().map(({ key, path }) => [key, path]));
  const assetDirectory = posix.dirname(project.entry);
  const newCompanions = new Map();
  const localKey = (owner, path) => path.startsWith('.') ? posix.join(posix.dirname(owner), path) : path;
  const install = async (key, source) => {
    assert.ok(source || catalog.has(key), `Missing item source ${key}`);
    const item = JSON.parse(source ?? await readFile(catalog.get(key), 'utf8'));
    const companion = (reference) => {
      const assetKey = localKey(key, reference);
      // Existing composition items already use these flat names.
      if (!reference.startsWith('.') && !reference.startsWith('@')) return reference;
      const name = basename(assetKey);
      assert.ok(catalog.has(assetKey), `Missing ${assetKey} for ${key}`);
      assert.ok(!newCompanions.has(name) || newCompanions.get(name) === assetKey, `Companion name collision: ${name}`);
      newCompanions.set(name, assetKey);
      return name;
    };
    for (const { generator } of item.parts) {
      if (generator.kind === 'glb') generator.asset = companion(generator.asset);
      if (generator.kind !== 'item') continue;
      const dependencies = Array.isArray(generator.entry) ? generator.entry : [generator.entry];
      for (const dependency of dependencies) {
        const child = localKey(key, dependency);
        if (!Object.hasOwn(composition.modules, child)) await install(child);
      }
    }
    for (const decal of item.decals ?? []) decal.image = companion(decal.image);
    const requests = [...Object.values(item.slots ?? {}), ...Object.values(item.layers ?? {}).flat()];
    for (const request of requests) {
      for (const binding of Object.values(request.cases ?? { default: request })) {
        if (typeof binding !== 'object' || !binding?.entry?.endsWith('.material.ts')) continue;
        const material = localKey(key, binding.entry);
        if (catalog.has(material) && !Object.hasOwn(composition.modules, material)) {
          composition.modules[material] = await readFile(catalog.get(material), 'utf8');
        }
      }
    }
    composition.modules[key] = JSON.stringify(item);
  };
  for (const [key, source] of roots) {
    if (source || !Object.hasOwn(composition.modules, key)) await install(key, source);
  }
  for (const [name, key] of newCompanions) {
    const destination = project.assets[name] ?? `${assetDirectory}/${name}`;
    await copyFile(catalog.get(key), join(target, destination));
    project.assets[name] = destination;
  }
  composition.modules = withLibraryImports(composition.modules);
}

async function isolateRemix(target, project) {
  const frames = [
    ['interior-1', [38.4, 11.52, 3.384]], ['interior-2', [44.75, 11.52, 3.384]],
    ['lobby-light-1', [37.94, 9.22, 3.43]], ['lobby-light-2', [40.32, 9.22, 3.43]],
  ].map(([name, xyz]) => [`${originalId}-${name}`, xyz.join(' ')]);
  const source = `<architecture version="1" id="framed-window-remix" name="Framed Window Block remix" units="meters" validation="premap" theme="standard-painterly" lighting-profile="./office-day.lighting.ts" lighting-fixtures="${frames.map(([id]) => id).join(' ')}">
${frames.map(([id, xyz]) => `  <coordinate-frame id="${id}" position="${xyz}"/>`).join('\n')}
  <material id="court-stone" color="#fff8f0" repeat="0.3205128205128205" texture="office-paving-base.png" normal-texture="office-paving-normal.png" normal-scale="0.76" metallic-roughness-texture="office-paving-properties.png" roughness="1" metalness="0"/>
  <profile id="remix-court-plan" points="20 -8; 70 -8; 70 33; 20 33">
    <hole points="35.2 3; 35.2 6.12; 50.8 6.12; 50.8 3"/>
  </profile>
  <slab id="remix-court" profile="remix-court-plan" elevation="0" thickness="0.18" material="court-stone" collidable="false"/>
  <box id="remix-grade" position="20 -8 -0.18" width="50" depth="41" height="0.18" material="court-stone" visible="false"/>
</architecture>\n`;
  await writeFile(join(target, project.entry), source);
  const lightingPath = join(target, project.assets['office-day.lighting.ts']);
  const lightingSource = await readFile(lightingPath, 'utf8');
  const lighting = JSON.parse(lightingSource.slice(lightingSource.indexOf('defineLighting({') + 'defineLighting('.length, lightingSource.lastIndexOf(');')));
  const bounds = { min: [30, -2, 0], max: [57, 23, 22] };
  lighting.volumes = [
    { id: 'framed-remix-reflection', kind: 'reflection', bounds, capture: [39, 4, 2.8], blend: 2, resolution: 96 },
    ...lighting.volumes.filter(volume => volume.kind === 'density' && volume.bounds.min[0] <= 43 && volume.bounds.max[0] >= 43)
      .map(volume => ({ ...volume, bounds: {
        min: volume.bounds.min.map((value, axis) => Math.max(value, [20, -8, -1][axis])),
        max: volume.bounds.max.map((value, axis) => Math.min(value, [70, 33, 30][axis])),
      } })),
  ];
  await writeFile(lightingPath, `import { defineLighting } from "@superspec/lighting/v1";\nexport default defineLighting(${JSON.stringify(lighting, null, 2)});\n`);
}

export async function stageFramedWindow(base, target, variant) {
  assert.ok(['reconstruction', 'remix'].includes(variant), `Unknown variant ${variant}`);
  const remix = variant === 'remix';
  const project = await load(join(base, 'project.studio.json'));
  const composition = await load(join(base, project.composition));
  const items = composition.world.items;
  const index = items.findIndex(item => item.id === originalId && item.entry === originalEntry);
  assert.ok(index >= 0, 'The source project must contain the original Framed Window Block.');
  const { proxy, kit, width, depth, height } = assembly(items[index].transform[3], remix);
  assert.equal(new Set(kit.map(item => item.id)).size, kit.length, 'Duplicate kit placement ID');
  if (remix) {
    composition.world.items = kit;
  } else {
    items.splice(index, 1, kit[0]);
    items.push(...kit.slice(1));
  }

  project.lighting = null;
  await mkdir(target, { recursive: true });
  await cp(join(base, 'sources'), join(target, 'sources'), { recursive: true });
  const roots = new Map(kit.map(item => [item.entry, undefined]));
  roots.set(originalEntry, JSON.stringify(proxy));
  await stageModules(project, composition, target, roots);
  if (remix) await isolateRemix(target, project);
  await save(join(target, project.composition), composition);
  await save(join(target, 'project.studio.json'), project);
  const receipt = { variant, width, depth, height, items: kit };
  await save(join(target, 'kit-placements.json'), receipt);
  return receipt;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [base, target, variant] = process.argv.slice(2);
  assert.ok(base && target && resolve(base) !== resolve(target), 'Use BASE_PROJECT NEW_PROJECT reconstruction|remix');
  const result = await stageFramedWindow(base, target, variant);
  console.log(`${result.variant}: ${result.items.length} placed items in ${target}`);
}
