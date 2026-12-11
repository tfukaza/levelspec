import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const output = resolve(process.argv[2] ?? fileURLToPath(new URL('./source/', import.meta.url)));
const authored = resolve('../levelspec/demos/tokyo-y2k-interiors');
const items = resolve('crates/engine/src/itemspec/assets/tokyo-y2k');
const assets = {};
const json = async file => JSON.parse(await readFile(file, 'utf8'));
await mkdir(output, { recursive: true });

async function save(name, contents) {
  await writeFile(resolve(output, name), typeof contents === 'string' ? contents : JSON.stringify(contents, null, 2) + '\n');
  assets[name] = name;
}
async function copy(source, name = basename(source)) {
  await copyFile(source, resolve(output, name));
  assets[name] = name;
}

const celGloss = '@standard/tokyo-y2k/graphic-pop/cel-gloss.material.ts';
const finish = (parameters) => ({ entry: celGloss, parameters });
const lounge = await json(resolve(items, 'furniture/sculpted-lounge-chair.geometry.json'));
const swivel = await json(resolve(items, 'furniture/opal-swivel-chair.geometry.json'));
const stair = await json(resolve(items, 'graphic-pop/stair.geometry.json'));
lounge.slots.shell = finish({
  tint: { parameter: 'shellTint' },
  roughness: 0.36,
  curvedShoulder: 0.92,
  gleam: 1.42,
  specularGain: 2.04,
  probeBrightness: 1.46,
  probeFilterStrength: 1.88,
  bands: 0.64,
  bandSoftness: 0.28,
});
swivel.slots.shell = finish({ tint: { parameter: 'shellTint' }, roughness: swivel.slots.shell.parameters.roughness, curvedShoulder: 0.72, gleam: 0.72, bands: 0.54 });
stair.slots.ruby = finish({ tint: { parameter: 'accentTint' }, roughness: 0.29, curvedShoulder: 0, gleam: 1.12 });
for (const [name, item] of [['sculpted-lounge-chair', lounge], ['opal-swivel-chair', swivel], ['stair', stair]]) {
  await save(name + '.geometry.json', item);
  for (const part of item.parts) {
    if (part.generator.kind === 'glb') await copy(resolve(items, 'furniture', part.generator.asset));
  }
}

let aml = await readFile(resolve(authored, 'graphic-pop.aml'), 'utf8');
const replace = (old, newer) => {
  assert(aml.includes(old), old);
  aml = aml.replaceAll(old, newer);
};
replace('Graphic Pop studio commons', 'Graphic Pop · anime finish study');
replace('roughness="0.18" recipe="@standard/tokyo-y2k/polished-resin-floor.material.ts"', 'roughness="0.094" recipe="@standard/tokyo-y2k/polished-resin-floor.material.ts"');
replace('"tint":[0.855,0.823,0.784],"roughness":0.18,"probeBrightness":0.82', '"tint":[0.78,0.745,0.73],"roughness":0.094,"probeBrightness":1.58,"probeFilterStrength":0.39,"relief":0.00012');
replace('@standard/tokyo-y2k/furniture/sculpted-lounge-chair.geometry.json', 'sculpted-lounge-chair.geometry.json');
replace('@standard/tokyo-y2k/furniture/opal-swivel-chair.geometry.json', 'opal-swivel-chair.geometry.json');
replace('@standard/tokyo-y2k/graphic-pop/stair.geometry.json', 'stair.geometry.json');
replace('"shellTint":"#222c48","cushionTint":"#263452"', '"shellTint":"#1a2b53","cushionTint":"#243b66"');
replace('rotation="0 0 180"/>\n  <path id="stair-path"', 'rotation="0 0 180" parameters=\'{"accentTint":"#b73550"}\'/>\n  <path id="stair-path"');
replace('color="#922137"', 'color="#a32c47"');
await save('graphic-pop.aml', aml);
for (const file of ['graphic-pop.lighting.ts', 'graphic-pop.contact.lighting.ts']) await copy(resolve(authored, file));
const lighting = await json(resolve(authored, 'graphic-pop.lighting.json'));
lighting.exposure = 1.055;
lighting.ambient.intensity = 0.71;
function highlight(id, position, target, color, intensity, innerAngle, outerAngle) {
  const ray = target.map((coordinate, index) => coordinate - position[index]);
  const length = Math.hypot(...ray);
  return { id, role: 'local', kind: 'spot', position, aim: ray.map(coordinate => coordinate / length),
    color, intensity, range: 4.2, innerAngle, outerAngle, runtime: true, castsShadow: false };
}
lighting.lights.push(
  highlight('commons-tray-shell-gleam', [4.9, 2.0, 2.65], [2.73, 3.1, 0.44], [0.88, 0.94, 1], 7.6, 0.52, 0.9),
  highlight('commons-tray-shell-rim-gleam', [1.43, 4.25, 2.65], [2.74, 3.17, 0.58], [1, 0.94, 0.87], 5.5, 0.39, 0.74),
  highlight('commons-stair-side-soft-wash', [3.94, 6.06, 2.70], [3.87, 7.22, 0.90], [1, 0.942, 0.892], 6.8, 0.62, 1.10),
);
await save('graphic-pop.lighting.json', lighting);
const views = await json(resolve(authored, 'graphic-pop.views.json'));
views.unshift({ id: 'concept-match', position: [5.55, 1.23, 1.4], target: [2.11, 5.10, 1.14], fov: 69, frameAspect: 1.5 });
await save('.superspec-project-settings.json', { views, planarReflectionFloor: 'ground' });
await save('.superspec-post-processing.json', { version: 1, antialiasing: 'smooth', smoothStrength: 0.54,
  colorAdjustment: { brightness: 1.025, contrast: 0.93, saturation: 0.99, shadowLift: 0.34 } });
delete assets['graphic-pop.aml'];
await save('project.studio.json', { schemaVersion: 1, kind: 'world', entry: 'graphic-pop.aml', assets, lighting: null });
